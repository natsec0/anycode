'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const { spawnSync } = require('child_process');

const HOME = os.homedir();
const PORTABLE_DIR = path.join(HOME, '.anycode', 'runtimes');

// Pinned runtime versions.
const VERSIONS = {
  node: '22.14.0',
  python: { version: '3.12.8', tag: '20241206' },
  dotnet: '9.0',
};

function platformTriple() {
  const p = process.platform;
  const a = process.arch;
  const map = {
    'linux-x64': { node: 'linux-x64', python: 'x86_64-unknown-linux-gnu' },
    'linux-arm64': { node: 'linux-arm64', python: 'aarch64-unknown-linux-gnu' },
    'darwin-arm64': { node: 'darwin-arm64', python: 'aarch64-apple-darwin' },
    'darwin-x64': { node: 'darwin-x64', python: 'x86_64-apple-darwin' },
  };
  const key = `${p}-${a}`;
  if (!map[key]) {
    throw new Error(`portable runtimes: unsupported platform ${key}. Supported: ${Object.keys(map).join(', ')}`);
  }
  return map[key];
}

function paths() {
  return {
    node: path.join(PORTABLE_DIR, 'node', 'bin', 'node'),
    python: path.join(PORTABLE_DIR, 'python', 'bin', 'python3'),
    dotnet: path.join(PORTABLE_DIR, 'dotnet', 'dotnet'),
    dotnetScript: path.join(PORTABLE_DIR, 'dotnet', 'tools', 'dotnet-script'),
  };
}

function resolve(lang) {
  const p = paths();
  if (lang === 'js') return fs.existsSync(p.node) ? p.node : null;
  if (lang === 'py') return fs.existsSync(p.python) ? p.python : null;
  if (lang === 'cs') {
    if (fs.existsSync(p.dotnet) && fs.existsSync(p.dotnetScript)) {
      return { dotnet: p.dotnet, dotnetScript: p.dotnetScript, root: path.join(PORTABLE_DIR, 'dotnet') };
    }
    return null;
  }
  throw new Error(`portable.resolve: unknown lang ${lang}`);
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const file = fs.createWriteStream(dest);
    file.on('error', (err) => { try { fs.unlinkSync(dest); } catch (_) {} reject(err); });

    const req = (u, redirects) => {
      https.get(u, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects > 10) { reject(new Error(`too many redirects fetching ${url}`)); return; }
          req(new URL(res.headers.location, u).toString(), redirects + 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GET ${u} -> HTTP ${res.statusCode}`));
          return;
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let received = 0;
        const name = path.basename(dest);
        res.on('data', (chunk) => {
          received += chunk.length;
          if (total > 0 && process.stderr.isTTY) {
            const pct = Math.floor((received / total) * 100);
            const mb = (received / 1024 / 1024).toFixed(1);
            const totalMb = (total / 1024 / 1024).toFixed(1);
            process.stderr.write(`\r  ${name}: ${mb}/${totalMb} MB (${pct}%)    `);
          }
        });
        res.on('end', () => { if (process.stderr.isTTY) process.stderr.write('\n'); });
        res.pipe(file);
        file.on('finish', () => file.close(() => resolve()));
      }).on('error', reject);
    };
    req(url, 0);
  });
}

function extractTar(archive, destDir, strip = 1) {
  fs.mkdirSync(destDir, { recursive: true });
  const r = spawnSync('tar', ['-xf', archive, '-C', destDir, `--strip-components=${strip}`], { stdio: 'inherit' });
  if (r.error) throw new Error(`tar not found: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`tar extraction failed (exit ${r.status}) for ${archive}`);
}

async function installNode() {
  const triple = platformTriple().node;
  const version = VERSIONS.node;
  const url = `https://nodejs.org/dist/v${version}/node-v${version}-${triple}.tar.xz`;
  const dir = path.join(PORTABLE_DIR, 'node');
  const archive = path.join(PORTABLE_DIR, `node-v${version}.tar.xz`);
  process.stderr.write(`[anycode] installing portable node v${version} (${triple})\n`);
  await download(url, archive);
  extractTar(archive, dir, 1);
  try { fs.unlinkSync(archive); } catch (_) {}
  const bin = paths().node;
  if (!fs.existsSync(bin)) throw new Error(`expected node binary at ${bin} after extract`);
  process.stderr.write(`[anycode] installed: ${bin}\n`);
  return bin;
}

async function installPython() {
  const triple = platformTriple().python;
  const { version, tag } = VERSIONS.python;
  const url = `https://github.com/astral-sh/python-build-standalone/releases/download/${tag}/cpython-${version}+${tag}-${triple}-install_only.tar.gz`;
  const dir = path.join(PORTABLE_DIR, 'python');
  const archive = path.join(PORTABLE_DIR, `python-${version}.tar.gz`);
  process.stderr.write(`[anycode] installing portable python ${version} (tag ${tag})\n`);
  await download(url, archive);
  // The install_only tarball has a top-level "python/" dir
  extractTar(archive, dir, 1);
  try { fs.unlinkSync(archive); } catch (_) {}
  const bin = paths().python;
  if (!fs.existsSync(bin)) throw new Error(`expected python3 binary at ${bin} after extract`);
  process.stderr.write(`[anycode] installed: ${bin}\n`);
  return bin;
}

async function installDotnet() {
  if (process.platform === 'win32') {
    throw new Error('Windows portable dotnet install not implemented — use dotnet-install.ps1 manually');
  }
  const dir = path.join(PORTABLE_DIR, 'dotnet');
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(PORTABLE_DIR, 'dotnet-install.sh');
  process.stderr.write(`[anycode] downloading dotnet-install.sh\n`);
  await download('https://dot.net/v1/dotnet-install.sh', script);
  fs.chmodSync(script, 0o755);

  process.stderr.write(`[anycode] installing portable .NET SDK channel ${VERSIONS.dotnet} (~220 MB)\n`);
  const r1 = spawnSync('bash', [script, '--channel', VERSIONS.dotnet, '--install-dir', dir], {
    stdio: 'inherit',
    env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
  });
  if (r1.status !== 0) throw new Error(`dotnet-install.sh failed (exit ${r1.status})`);

  const toolsDir = path.join(dir, 'tools');
  process.stderr.write(`[anycode] installing dotnet-script tool to ${toolsDir}\n`);
  const r2 = spawnSync(path.join(dir, 'dotnet'),
    ['tool', 'install', '--tool-path', toolsDir, 'dotnet-script'],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        DOTNET_ROOT: dir,
        DOTNET_CLI_HOME: dir,
        DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        PATH: `${dir}:${process.env.PATH || ''}`,
      },
    });
  if (r2.status !== 0) throw new Error(`dotnet tool install dotnet-script failed (exit ${r2.status})`);

  try { fs.unlinkSync(script); } catch (_) {}
  const p = paths();
  if (!fs.existsSync(p.dotnet)) throw new Error(`expected dotnet at ${p.dotnet}`);
  if (!fs.existsSync(p.dotnetScript)) throw new Error(`expected dotnet-script at ${p.dotnetScript}`);
  process.stderr.write(`[anycode] installed: ${p.dotnet}\n`);
  return { dotnet: p.dotnet, dotnetScript: p.dotnetScript };
}

module.exports = {
  PORTABLE_DIR,
  VERSIONS,
  paths,
  resolve,
  installNode,
  installPython,
  installDotnet,
};
