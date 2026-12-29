'use strict';

const { tokenizer } = require('acorn');
const { js_beautify } = require('./vendor/beautify');

const vendor =
  /(?:^|\/)(?:__plugin__|__extended__|(?:miniprogram_|we|common[-_])?npm|node_modules|@babel|@swc|@antv|(?:sub[-_])?vendors?[a-z0-9]?(?:[-_.~][^/]*)?|third_party|cocos(?:-js)?|minigame-canvas-engine|fairygui|taro|wx-echarts|echarts|ucharts|towxml)(?:\/|\.js$)|(?:^|\/)(?:weapp|engine)[-_]adapter[^/]*\.js$|(?:^|\/)(?:laya\.|dotnet\.(?:native|runtime)\.|three(?:\.|$)|jszip|protobuf-)[^/]*\.js$|\.unityweb\.js$|[.-]min(?:[-_.][a-z0-9]+)?\.js$/i;

// The beautifier can turn an inner template's ${expr} into literal text.
function nestedTemplate(code) {
  if (!code.includes('${') || !code.includes('`')) return false;
  let depth = 0;
  for (const { type } of tokenizer(code, { ecmaVersion: 'latest' })) {
    const label = type.label;
    if (label === '${' || (depth && label === '{')) depth++;
    else if (depth && label === '}') depth--;
    else if (depth && label === '`') return true;
  }
  return false;
}

function format(name, value, mode, cache) {
  if (mode === false || !/\.(js|wxs)$/i.test(name) || /\.(wxml|wxs)\.js$/i.test(name)) return value;
  if (mode !== 'all' && vendor.test(name)) return value;
  if (Buffer.byteLength(value) > 2 * 1024 * 1024) return value;

  const code = value.toString().trimStart();
  if (!code || code.includes('\uFFFD') || code.includes('\0')) return value;
  if (cache?.has(code)) return cache.get(code);
  try {
    if (nestedTemplate(code)) return value;
    const out =
      js_beautify(code, {
        indent_size: 2,
        max_preserve_newlines: 2,
        end_with_newline: true,
        unescape_strings: false,
      }) || value;
    if (cache && code.length >= 2048 && cache.size < 128) cache.set(code, out);
    return out;
  } catch {
    return value;
  }
}

module.exports = { format };
