'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const Module = require('module');

const MARKER = '\x1E__ANY__\t';

function readLine() {
  const byte = Buffer.alloc(1);
  const bytes = [];
  while (true) {
    let n;
    try { n = fs.readSync(0, byte, 0, 1, null); }
    catch (e) { if (e.code === 'EAGAIN') continue; return null; }
    if (n === 0) return bytes.length ? Buffer.from(bytes).toString('utf8') : null;
    if (byte[0] === 0x0A) return Buffer.from(bytes).toString('utf8');
    bytes.push(byte[0]);
  }
}

function send(obj) {
  process.stdout.write(MARKER + JSON.stringify(obj) + '\n');
}

function recvProtocol() {
  const line = readLine();
  if (line === null) process.exit(0);
  if (!line.startsWith(MARKER)) {
    send({ op: 'error', msg: `js client: expected protocol, got ${JSON.stringify(line)}` });
    process.exit(1);
  }
  return JSON.parse(line.slice(MARKER.length));
}

function assertShareable(v, pathStr = '$') {
  if (v === null) return;
  const t = typeof v;
  if (t === 'string' || t === 'number' || t === 'boolean') return;
  if (t === 'undefined') throw new Error(`cannot share undefined at ${pathStr} — JSON has no undefined`);
  if (t === 'function') throw new Error(`cannot share function at ${pathStr} — cross-language calls not supported in v1`);
  if (t === 'symbol') throw new Error(`cannot share symbol at ${pathStr}`);
  if (t === 'bigint') throw new Error(`cannot share bigint at ${pathStr}`);
  if (Array.isArray(v)) { v.forEach((x, i) => assertShareable(x, `${pathStr}[${i}]`)); return; }
  if (t === 'object') {
    const proto = Object.getPrototypeOf(v);
    // Object literals from other realms (vm contexts) have a different
    // Object.prototype — accept any prototype whose constructor is named "Object", or null-proto.
    const ctorName = proto && proto.constructor ? proto.constructor.name : (proto === null ? 'Object' : '');
    if (proto !== null && ctorName !== 'Object') {
      throw new Error(`cannot share instance of ${ctorName || 'non-plain object'} at ${pathStr} — use a plain object`);
    }
    for (const [k, val] of Object.entries(v)) assertShareable(val, `${pathStr}.${k}`);
    return;
  }
  throw new Error(`cannot share ${t} at ${pathStr}`);
}

function share(k, v) {
  assertShareable(v, k);
  send({ op: 'set', k, v });
}

function shared(k) {
  send({ op: 'get', k });
  const resp = recvProtocol();
  if (resp.op !== 'value') throw new Error(`unexpected op ${resp.op}`);
  if (resp.error) throw new Error(resp.error);
  return resp.v;
}

const ctxRequire = Module.createRequire(path.join(process.cwd(), '_anycode_.js'));

const RESERVED = new Set([
  'share', 'shared', 'console', 'process', 'Buffer',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
  'require', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder',
  'global', 'globalThis',
]);

const rawSandbox = {
  share, shared,
  console, process, Buffer,
  setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
  require: ctxRequire,
  URL, URLSearchParams, TextEncoder, TextDecoder,
};

// Proxy over the sandbox: bare names fall through to the shared store on
// read, and top-level `var` / bare assignments auto-publish on write.
// Limitations:
//   - `let x = 5` / `const x = 5` create lexical bindings that never touch
//     globalThis — they stay block-local. Use `var x = 5` or `x = 5` to
//     cross-language-share a value.
//   - Unshareable values (functions, class instances, Symbols, ...) stay
//     local — the write trap swallows the shareability error.
const sandbox = new Proxy(rawSandbox, {
  get(target, key) {
    if (Reflect.has(target, key)) return Reflect.get(target, key);
    if (typeof key !== 'string' || key.startsWith('_')) return undefined;
    try {
      return shared(key);
    } catch (e) {
      if (e && e.message && e.message.includes('is not set')) {
        throw new ReferenceError(`${key} is not defined`);
      }
      throw e;
    }
  },
  set(target, key, value) {
    target[key] = value;
    if (typeof key !== 'string' || key.startsWith('_') || RESERVED.has(key)) return true;
    try { assertShareable(value, key); share(key, value); }
    catch (_) { /* keep local if unshareable */ }
    return true;
  },
  has(target, key) {
    return Reflect.has(target, key);
  },
});
rawSandbox.global = sandbox;
rawSandbox.globalThis = sandbox;

const ctx = vm.createContext(sandbox, { name: 'anycode:js' });

function runBlock(code) {
  // Run user code directly (no async IIFE wrap) so `var x = 5` at top level
  // becomes a globalThis property and flows through the Proxy's set trap.
  // Top-level await is not supported; users who need async should wrap:
  //     ; (async () => { ... })()
  vm.runInContext(code, ctx, { filename: 'anycode:js' });
}

while (true) {
  const msg = recvProtocol();
  if (msg.op === 'exec') {
    try { runBlock(msg.code); send({ op: 'done' }); }
    catch (e) { send({ op: 'error', msg: e && e.stack ? e.stack : String(e) }); }
  } else if (msg.op === 'bye') {
    process.exit(0);
  } else {
    send({ op: 'error', msg: `unknown op ${msg.op}` });
  }
}
