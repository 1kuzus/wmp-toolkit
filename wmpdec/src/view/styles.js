// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const path = require('node:path').posix;
const { literal, expression, clean } = require('../static');

function styleParts(list, warn, at) {
  const parts = [];
  let failed = 0;
  for (const part of list.elements) {
    try {
      const ops = part?.elements;
      if (ops?.[0]?.value === 0 && ops[1]?.operator === '+' && typeof ops[1].argument.value === 'number') {
        parts.push([0, ' + ' + ops[1].argument.value]); // calc(100% + 40rpx)
      } else {
        parts.push(literal(part));
      }
    } catch (e) {
      failed++;
      warn('WXSS @' + at + ' ' + e.message);
    }
  }
  return { parts, failed };
}

function decodeStyle(parts, name, warn, at) {
  const prefix = name.match(/^__plugin__\/[^/]+\//)?.[0] || '';
  const out = [];
  let failed = 0;
  for (const item of parts) {
    try {
      if (typeof item === 'string') {
        out.push(item);
        continue;
      }
      if (!Array.isArray(item)) throw Error('Invalid stylesheet entry');
      if (item[0] === 0) {
        out.push(String(item[1]) + 'rpx');
        continue;
      }
      if (item[0] === 1) continue; // runtime isolation suffix
      if (item[0] === 2) {
        const key = typeof item[1] === 'number' ? '_styles/' + item[1] + '.wxss' : clean(item[1]);
        const target = key.startsWith('__plugin__/') ? key : prefix + key;
        // A one-op registration can alias its own common sheet. Do not let
        // that wrapper displace the actual CSS, even when the latter is tiny.
        if (parts.length === 1 && target === name) continue;
        out.push('@import ' + JSON.stringify(path.relative(path.dirname(name), target)) + ';\n');
        continue;
      }
      throw Error('Unknown stylesheet operation ' + item[0]);
    } catch (e) {
      failed++;
      warn('WXSS @' + at + ' ' + e.message);
    }
  }
  return {
    css: out.join('').replace(/(^|[}\s,])body(?=\s*\{)/g, '$1page'),
    failed,
  };
}

// Each plugin frame owns a separate common stylesheet table. Older WCC
// bundles identify the owner by their $gwx function and index sheets in _C.
const markers = [
  /__pluginFrame(?<frame>Start|End)Time_(?<provider>wx[0-9a-f]{16})__/,
  /(?<legacy>\$gwx(?:_(?<owner>wx[0-9a-f]{16}))?\s*=\s*function\b)/,
  /(?<numbered>\bvar\s+_C\s*=\s*)(?=\[\s*\[)/,
  /__COMMON_STYLESHEETS(?:_wx[0-9a-f]{16})?__\s*\[\s*["'](?<common>[^"'\r\n]+)["']\s*\]\s*=\s*(?=\[)/,
  /(?:__wxAppCode__\s*\[\s*["'](?<page>[^"'\r\n]+\.wxss)["']\s*\]\s*=\s*)?\bsetCssToHead(?:_wx[0-9a-f]{16})?\s*\(\s*(?=\[)/,
].map((r) => r.source).join('|');

function styles(code, put, warn) {
  const mark = new RegExp(markers, 'g');
  let hit, frame, legacy;
  while ((hit = mark.exec(code))) {
    const m = hit.groups;
    if (m.frame) {
      frame = m.frame === 'Start' ? m.provider : null;
      legacy = null;
      continue;
    }
    if (m.legacy) {
      legacy = m.owner;
      continue;
    }
    try {
      const pos = mark.lastIndex;
      const expr = expression(code, pos);
      const list = expr.type === 'SequenceExpression' ? expr.expressions[0] : expr;
      if (list.type !== 'ArrayExpression') continue;
      mark.lastIndex = pos + list.end;
      const owner = frame || legacy;
      const scope = owner ? '__plugin__/' + owner + '/' : '';
      if (m.numbered) {
        list.elements.forEach((row, i) => {
          if (row?.type !== 'ArrayExpression') {
            warn('WXSS @' + hit.index + ' Invalid stylesheet entry');
            return;
          }
          const name = scope + '_styles/' + i + '.wxss';
          const { parts, failed: f1 } = styleParts(row, warn, hit.index);
          const { css, failed: f2 } = decodeStyle(parts, name, warn, hit.index);
          if (css || !(f1 + f2)) put(name, css);
        });
        continue;
      }
      let name = m.page || m.common;
      if (!name) {
        const opts = expr.expressions?.[2];
        const key = opts?.properties?.find((p) => (p.key?.name || p.key?.value) === 'path');
        name = key?.value?.value;
      }
      if (!name && !list.elements.length) continue;
      const isGlobalDefault = !name && /^\s*\)\s*\(\s*\)/.test(code.slice(mark.lastIndex, mark.lastIndex + 40));
      if (!isGlobalDefault) {
        if (!name) throw Error('Missing style destination');
        name = clean(
          name.replace(/\\x([0-9a-f]{2})|\\u([0-9a-f]{4})/gi, (_, byte, unit) =>
            String.fromCharCode(parseInt(byte || unit, 16))
          )
        );
        if (!name.endsWith('.wxss')) continue;
        if (!name.startsWith('__plugin__/')) name = scope + name;
      }
      const targetName = isGlobalDefault ? scope + 'app.wxss' : name;
      const { parts, failed: f1 } = styleParts(list, warn, hit.index);
      const { css, failed: f2 } = decodeStyle(parts, targetName, warn, hit.index);
      if (!css && f1 + f2 > 0) continue;
      put(isGlobalDefault ? (scope ? targetName : null) : targetName, css, isGlobalDefault || undefined);
    } catch (e) {
      warn('WXSS @' + hit.index + ' ' + e.message);
    }
  }
}
module.exports = styles;
