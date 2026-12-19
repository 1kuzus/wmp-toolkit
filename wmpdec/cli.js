#!/usr/bin/env node
'use strict';
const { unpack } = require('./index');
const path = require('node:path');
function main(args) {
  const help =
    'Usage: wmpdec input.wxapkg [-o output] [--no-views] [--no-format | --format-all]\n  --no-format Keep exact script bodies in the project tree\n  --format-all Also format vendor scripts\n  --no-views  Skip reconstruction of WXML, WXS and WXSS';
  let input,
    output,
    views = true,
    format = true;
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
        format = false;
        break;
      case '--format-all':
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
