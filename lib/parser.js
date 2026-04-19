'use strict';

const ALIASES = {
  js: 'js', javascript: 'js', node: 'js',
  py: 'py', python: 'py',
  cs: 'cs', csharp: 'cs', 'c#': 'cs',
};

const OPEN = /<\s*([a-zA-Z#]+)\s*>/g;

function parse(source) {
  const blocks = [];
  let m;
  OPEN.lastIndex = 0;
  while ((m = OPEN.exec(source)) !== null) {
    const rawLang = m[1].toLowerCase();
    const lang = ALIASES[rawLang];
    if (!lang) {
      throw new Error(`Unknown language tag <${m[1]}> at offset ${m.index}`);
    }
    const closeTag = `</${m[1]}>`;
    const startBody = m.index + m[0].length;
    const endBody = source.indexOf(closeTag, startBody);
    if (endBody === -1) {
      throw new Error(`Unclosed <${m[1]}> block starting at offset ${m.index}`);
    }
    const code = source.slice(startBody, endBody).replace(/^\r?\n/, '');
    blocks.push({ lang, code, line: lineOf(source, m.index) });
    OPEN.lastIndex = endBody + closeTag.length;
  }
  return blocks;
}

function lineOf(source, offset) {
  let line = 1;
  for (let i = 0; i < offset; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}

module.exports = { parse };
