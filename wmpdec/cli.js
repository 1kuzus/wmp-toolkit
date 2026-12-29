#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { unpack } = require('./index');

function main(args) {
  const help = [
    'Usage: wmpdec <input.wxapkg> [-o output] [--no-views] [--no-format | --format-all]',
    '  -o, --output  Output directory (default: <input>.decoded)',
    '  --no-format   Keep exact script bodies in the project tree',
    '  --format-all  Also format vendor scripts',
    '  --no-views    Skip reconstruction of WXML, WXS and WXSS',
    '  --version     Print version number',
    '  -h, --help    Show this help message',
  ].join('\n');
  let input;
  let output;
  let views = true;
  let format = true;
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--help':
      case '-h':
        console.log(help);
        return;
      case '--version':
        console.log(require('./package.json').version);
        return;
      case '-o':
      case '--output':
        output = args[++i];
        if (!output) throw Error(help);
        break;
      case '--no-format':
        if (format === 'all') throw Error(help);
        format = false;
        break;
      case '--format-all':
        if (format === false) throw Error(help);
        format = 'all';
        break;
      case '--no-views':
        views = false;
        break;
      default:
        if (input || args[i].startsWith('-')) throw Error(help);
        input = args[i];
    }
  }
  if (!input) throw Error(help);
  output = output || path.join(path.dirname(input), path.parse(input).name + '.decoded');
  const result = unpack(input, output, { views, format });
  console.log(JSON.stringify({ output, ...result }));
}
try {
  main(process.argv.slice(2));
} catch (e) {
  console.error('wmpdec: ' + e.message);
  process.exitCode = 1;
}
