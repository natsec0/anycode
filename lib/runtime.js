'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const portable = require('./portable');
const { transformJs } = require('./transform');

const MARKER = '\x1E__ANY__\t';

const CLIENT_DIR = path.join(__dirname, '..', 'clients');
const CS_TEMPLATE_PATH = path.join(CLIENT_DIR, 'cs-template.csx');
const CS_TEMPLATE_MARKER = '// @@ANYCODE_USER_CODE@@';
const CS_USINGS_MARKER = '// @@ANYCODE_EXTRA_USINGS@@';
const CS_TOP_USINGS_RE = /^(?:\s*using\s+[\w.]+\s*;\s*\n)+/;

const SPECS = {
  js: {
    oneshot: false,
    installer: portable.installNode,
    cmd: () => {
      const bin = portable.resolve('js');
      return { cmd: bin, args: [path.join(CLIENT_DIR, 'js-client.js')], env: {} };
    },
  },
  py: {
    oneshot: false,
    installer: portable.installPython,
    cmd: () => {
      const bin = portable.resolve('py');
      return { cmd: bin, args: ['-X', 'utf8', '-u', path.join(CLIENT_DIR, 'py-client.py')], env: {} };
    },
  },
  cs: {
    oneshot: true,
    installer: portable.installDotnet,
    cmdForCode: (code) => {
      const p = portable.resolve('cs');
      const template = fs.readFileSync(CS_TEMPLATE_PATH, 'utf8');
      if (!template.includes(CS_TEMPLATE_MARKER)) {
        throw new Error(`cs template is missing the ${CS_TEMPLATE_MARKER} placeholder`);
      }
      // Hoist any `using X;` lines at the top of the user block out of the
      // try body (where `using` would parse as a disposable resource) into the
      // file-level usings slot.
      const usingsMatch = code.match(CS_TOP_USINGS_RE);
      const hoistedUsings = usingsMatch ? usingsMatch[0].trim() : '';
      const userBody = usingsMatch ? code.slice(usingsMatch[0].length) : code;
      const filled = template
        .replace(CS_USINGS_MARKER, hoistedUsings)
        .replace(CS_TEMPLATE_MARKER, userBody);
      const tmp = path.join(os.tmpdir(), `anycode-cs-${crypto.randomBytes(6).toString('hex')}.csx`);
      fs.writeFileSync(tmp, filled, 'utf8');
      return {
        cmd: p.dotnetScript,
        args: [tmp],
        env: { DOTNET_ROOT: p.root, DOTNET_CLI_TELEMETRY_OPTOUT: '1', PATH: `${p.root}:${process.env.PATH || ''}` },
        tempFile: tmp,
      };
    },
  },
};

class Runtime {
  constructor(lang, store) {
    this.lang = lang;
    this.store = store;
    this.child = null;
    this.pending = null;
    this.partial = '';
    this.currentTempFile = null;
  }

  async ensureInstalled() {
    const spec = SPECS[this.lang];
    if (!spec) throw new Error(`No runtime registered for "${this.lang}"`);
    if (portable.resolve(this.lang)) return;
    await spec.installer();
    if (!portable.resolve(this.lang)) {
      throw new Error(`portable ${this.lang} runtime not usable after install`);
    }
  }

  _spawnChild(cmdSpec) {
    const { cmd, args, env: extraEnv } = cmdSpec;
    const child = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        LANG: process.env.LANG || 'C.UTF-8',
        ...extraEnv,
      },
    });
    child.stdout.setEncoding('utf8');
    child.stdin.setDefaultEncoding('utf8');
    return child;
  }

  _wireChild(child) {
    child.on('error', (err) => {
      const msg = `${this.lang} runtime failed: ${err.message}`;
      if (this.pending) { this.pending.reject(new Error(msg)); this.pending = null; }
      else console.error(msg);
    });
    child.on('exit', (code, signal) => {
      if (this.pending) {
        const spec = SPECS[this.lang];
        if (spec.oneshot) {
          // oneshot: exit is expected; resolve only if we haven't already
          if (code === 0) this.pending.resolve();
          else this.pending.reject(new Error(`${this.lang} block exited with code=${code} signal=${signal}`));
          this.pending = null;
        } else {
          this.pending.reject(new Error(`${this.lang} runtime exited (code=${code} signal=${signal}) mid-block`));
          this.pending = null;
        }
      }
      if (this.currentTempFile) {
        try { fs.unlinkSync(this.currentTempFile); } catch (_) {}
        this.currentTempFile = null;
      }
    });
    child.stdout.on('data', (chunk) => this._onData(chunk));
  }

  start() {
    if (this.child) return;
    const spec = SPECS[this.lang];
    if (spec.oneshot) return; // oneshot: spawn per exec
    if (!portable.resolve(this.lang)) {
      throw new Error(`portable ${this.lang} runtime missing — run \`anycode install ${this.lang}\` first`);
    }
    this.child = this._spawnChild(spec.cmd());
    this._wireChild(this.child);
  }

  _onData(chunk) {
    this.partial += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let idx;
    while ((idx = this.partial.indexOf('\n')) !== -1) {
      const line = this.partial.slice(0, idx);
      this.partial = this.partial.slice(idx + 1);
      this._onLine(line);
    }
  }

  _onLine(line) {
    if (line.startsWith(MARKER)) {
      let msg;
      try { msg = JSON.parse(line.slice(MARKER.length)); }
      catch (e) { console.error(`[${this.lang}] bad protocol line: ${line}`); return; }
      this._onMessage(msg);
    } else {
      process.stdout.write(line + '\n');
    }
  }

  _onMessage(msg) {
    switch (msg.op) {
      case 'set':
        try { this.store.set(msg.k, msg.v); }
        catch (e) { this._send({ op: 'value', k: msg.k, error: e.message }); }
        break;
      case 'get':
        if (this.store.has(msg.k)) {
          this._send({ op: 'value', k: msg.k, v: this.store.get(msg.k) });
        } else {
          this._send({ op: 'value', k: msg.k, error: `shared key "${msg.k}" is not set` });
        }
        break;
      case 'done':
        if (this.pending) { this.pending.resolve(); this.pending = null; }
        break;
      case 'error':
        if (this.pending) { this.pending.reject(new Error(msg.msg || 'unknown error')); this.pending = null; }
        break;
      default:
        console.error(`[${this.lang}] unknown op: ${msg.op}`);
    }
  }

  _send(obj) {
    this.child.stdin.write(MARKER + JSON.stringify(obj) + '\n');
  }

  exec(code) {
    const spec = SPECS[this.lang];
    // Source-level transforms for languages that need them. JS gets the
    // let/const → var rewrite so top-level declarations reach globalThis and
    // flow through the implicit-sharing Proxy. C# transforms happen inside
    // cmdForCode (different path — needs code before templating).
    if (this.lang === 'js') code = transformJs(code);
    if (spec.oneshot) return this._execOneshot(code);
    return this._execPersistent(code);
  }

  _execPersistent(code) {
    return new Promise((resolve, reject) => {
      if (!this.child) { try { this.start(); } catch (e) { reject(e); return; } }
      if (this.pending) { reject(new Error('runtime busy')); return; }
      this.pending = { resolve, reject };
      this._send({ op: 'exec', code });
    });
  }

  _execOneshot(code) {
    return new Promise((resolve, reject) => {
      if (this.pending) { reject(new Error('runtime busy')); return; }
      if (!portable.resolve(this.lang)) {
        reject(new Error(`portable ${this.lang} runtime missing`));
        return;
      }
      this.pending = { resolve, reject };
      let cmdSpec;
      try { cmdSpec = SPECS[this.lang].cmdForCode(code); }
      catch (e) { this.pending = null; reject(e); return; }
      this.currentTempFile = cmdSpec.tempFile || null;
      try {
        this.child = this._spawnChild(cmdSpec);
        this._wireChild(this.child);
        // Leave stdin open — the child needs it for `get`/`value` round-trips.
        // It closes naturally when the child exits.
      } catch (e) {
        this.pending = null;
        reject(e);
      }
    });
  }

  stop() {
    if (this.child) {
      try { this.child.stdin.end(); } catch (_) {}
      this.child = null;
    }
    if (this.currentTempFile) {
      try { fs.unlinkSync(this.currentTempFile); } catch (_) {}
      this.currentTempFile = null;
    }
  }
}

class RuntimePool {
  constructor(store) { this.store = store; this.runtimes = new Map(); }
  get(lang) {
    if (!this.runtimes.has(lang)) {
      this.runtimes.set(lang, new Runtime(lang, this.store));
    }
    return this.runtimes.get(lang);
  }
  stopAll() { for (const r of this.runtimes.values()) r.stop(); }
}

module.exports = { Runtime, RuntimePool, MARKER };
