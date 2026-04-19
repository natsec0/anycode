#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { parse } = require('../lib/parser');
const { Store } = require('../lib/store');
const { RuntimePool } = require('../lib/runtime');

function usage() {
  process.stderr.write(
    'usage: anycode <file.any>\n' +
    '\n' +
    'Run a single source file with tagged language blocks that share values via\n' +
    'a common store. Supported blocks: <js>, <py>, <cs>.\n' +
    '\n' +
    'Each block may call share(key, value) to publish a value and shared(key) to\n' +
    'read one back. Only JSON-safe values cross block boundaries.\n' +
    '\n' +
    'Runtimes are pinned portable versions installed under ~/.anycode/runtimes/.\n' +
    'Missing runtimes are auto-installed on first use of a block. System installs\n' +
    'of node/python/dotnet are never used.\n'
  );
}

async function runFile(file) {
  let source;
  try { source = fs.readFileSync(file, 'utf8'); }
  catch (e) { process.stderr.write(`anycode: cannot read ${file}: ${e.message}\n`); process.exit(1); }

  let blocks;
  try { blocks = parse(source); }
  catch (e) { process.stderr.write(`anycode: ${e.message}\n`); process.exit(1); }

  if (blocks.length === 0) {
    process.stderr.write('anycode: no language blocks found\n');
    process.exit(1);
  }

  const store = new Store();
  const pool = new RuntimePool(store);

  // Pre-install every runtime the file uses, before running any block, so a
  // mid-script download doesn't break up output.
  const langsUsed = [...new Set(blocks.map((b) => b.lang))];
  for (const lang of langsUsed) {
    const rt = pool.get(lang);
    try { await rt.ensureInstalled(); }
    catch (e) {
      process.stderr.write(`\nanycode: could not provision <${lang}> runtime: ${e.message}\n`);
      process.exit(1);
    }
  }

  let exitCode = 0;
  try {
    for (const b of blocks) {
      const rt = pool.get(b.lang);
      try {
        await rt.exec(b.code);
      } catch (e) {
        process.stderr.write(`\nanycode: error in <${b.lang}> block at line ${b.line}:\n${e.message}\n`);
        exitCode = 1;
        break;
      }
    }
  } finally {
    pool.stopAll();
  }
  process.exit(exitCode);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
    usage();
    process.exit(args.length === 0 ? 2 : 0);
  }
  if (args.length !== 1) { usage(); process.exit(2); }
  return runFile(path.resolve(args[0]));
}

main();
