'use strict';

const acorn = require('acorn');

// transformJs: rewrite top-level `let` / `const` declarations to `var` so they
// land on globalThis and flow through the Proxy sandbox (which is what the
// implicit-sharing layer hooks). Declarations inside any nested scope
// (functions, blocks, arrow bodies) are left alone — users keep proper
// lexical scoping where they want it.
//
// The rewrite is a pure string splice using node .start offsets from acorn,
// so user line numbers are preserved 1:1 in stack traces. `const` (5 chars)
// becomes `var  ` (var + 2 spaces) to keep column offsets aligned.
function transformJs(code) {
  let ast;
  try {
    ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowAwaitOutsideFunction: false,
      ranges: false,
    });
  } catch (_) {
    // If parsing fails, let the real runtime surface the real error.
    return code;
  }
  const edits = [];
  for (const node of ast.body) {
    if (node.type === 'VariableDeclaration' && (node.kind === 'let' || node.kind === 'const')) {
      const kwLen = node.kind.length; // 3 or 5
      const pad = ' '.repeat(kwLen - 3);
      edits.push({ start: node.start, end: node.start + kwLen, replacement: 'var' + pad });
    }
  }
  if (edits.length === 0) return code;
  edits.sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const e of edits) {
    out += code.slice(cursor, e.start) + e.replacement;
    cursor = e.end;
  }
  out += code.slice(cursor);
  return out;
}

module.exports = { transformJs };
