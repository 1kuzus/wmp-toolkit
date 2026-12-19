// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { clean, expression } = require('../static');
const { register } = require('./modern');
const { moduleBody } = require('./wxs');

// The newer runtime carries render closures in a registry instead of the
// traditional x/z tables. Preserve their original bodies and callback ABI.
// Filenames deliberately end in .js: these are not reconstructed WXML files.
module.exports = function compiled(code, put, warn, template, script, isPlugin = () => true) {
  const markers =
    /__pluginFrame(?<frame>Start|End)Time_(?<provider>wx[0-9a-f]{16})__|\b__wxCodeSpace__\s*\.\s*batchAddCompiled(?<kind>Template|Scripts)\s*\(/g;
  let hit, frame;
  while ((hit = markers.exec(code))) {
    const m = hit.groups;
    if (m.frame) {
      frame = m.frame === 'Start' && isPlugin(m.provider) ? m.provider : null;
      continue;
    }
    const kind = m.kind;
    const prefix = frame ? '__plugin__/' + frame + '/' : '';
    const qualify = (name) => (prefix && !name.startsWith('__plugin__/') ? prefix + name : name);
    try {
      const pos = markers.lastIndex;
      const callback = expression(code, pos);
      const statements = callback.body?.body;
      if (!Array.isArray(statements)) throw Error('Missing registration callback');
      const source = (ast) => code.slice(pos + ast.start, pos + ast.end);
      const begin = code.slice(pos + callback.start, pos + callback.body.start + 1);
      const close = '\n});\n';
      const open = '__wxCodeSpace__.batchAddCompiled' + kind + '(' + begin + '\n';
      markers.lastIndex = pos + callback.end;
      if (kind === 'Template') {
        const returned = statements.find((n) => n.type === 'ReturnStatement');
        const props = returned?.argument?.properties;
        if (!props) throw Error('Missing template map');
        const init = code.slice(pos + callback.body.start + 1, pos + returned.start);
        if (init.length * props.length > 64 * 1024 * 1024) throw Error('Template prefix too large');
        const env = register(callback);
        const chunk = code.slice(pos, pos + callback.end);
        for (const p of props) {
          try {
            const name = qualify(clean(p.key?.value || p.key?.name));
            put(
              name.replace(/\.wxml$/, '') + '.wxml.js',
              open + init + 'return {' + source(p) + '};' + close
            );
            template(name.replace(/\.wxml$/, '') + '.wxml', p.value, env, chunk);
          } catch (e) {
            warn('Template @' + (pos + p.start) + ': ' + e.message);
          }
        }
      } else {
        for (const statement of statements) {
          const item = statement.expression;
          if (!item || item.type !== 'AssignmentExpression') continue;
          try {
            const name = qualify(clean(item.left.property?.value));
            put(name.replace(/\.wxs$/, '') + '.wxs.js', open + source(statement) + close);
            const inner = item.right.arguments?.[1]?.body?.body?.find(
              (n) =>
                n.type === 'FunctionDeclaration' && n.params.length === 3 && n.params[2].name === 'nv_module'
            );
            if (inner)
              script(
                name.replace(/\.wxs$/, '') + '.wxs',
                moduleBody(inner, code.slice(pos, pos + callback.end), name)
              );
          } catch (e) {
            warn('Script @' + (pos + statement.start) + ': ' + e.message);
          }
        }
      }
    } catch (e) {
      warn('Compiled ' + kind + ' @' + hit.index + ': ' + e.message);
    }
  }
};
