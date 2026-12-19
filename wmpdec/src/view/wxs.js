// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const path = require('node:path').posix;
const { walk, clean, parse } = require('../static');
const reserved =
  /^(?:break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|finally|for|function|if|import|in|instanceof|new|return|super|switch|this|throw|try|typeof|var|void|while|with)$/;

// WCC encodes user keys in three places. Ordinary strings are data and
// keep their spelling. For a computed key, remove the compiler's coercion
// only if the entire sequence uses the same generated temporary variable.
function propertyEdits(node, edits) {
  if (
    node.type === 'Property' &&
    node.kind === 'init' &&
    !node.computed &&
    node.key.type === 'Literal' &&
    typeof node.key.value === 'string' &&
    node.key.value.startsWith('nv_')
  ) {
    const name = node.key.value.slice(3);
    // A bare __proto__ initializer changes the prototype on a JS object.
    const key = name === '__proto__' ? '["__proto__"]' : JSON.stringify(name);
    edits.set(node.key.start, [node.key.end, key]);
    return;
  }
  if (node.type !== 'MemberExpression' || !node.computed) return;
  const p = node.property;
  const prefix = (n) => n?.type === 'BinaryExpression' && n.operator === '+' && n.left.value === 'nv_';
  if (prefix(p) && p.right.type === 'Literal' && typeof p.right.value === 'string') {
    edits.set(p.start, [p.right.start, '']);
    return;
  }
  if (p.type !== 'SequenceExpression' || p.expressions.length !== 2) return;
  const [assignment, guard] = p.expressions;
  if (
    assignment.type !== 'AssignmentExpression' ||
    assignment.operator !== '=' ||
    !/^nt_\d+$/.test(assignment.left.name) ||
    guard.type !== 'ConditionalExpression'
  )
    return;
  const temp = (n) => n?.type === 'Identifier' && n.name === assignment.left.name;
  const numeric = guard.alternate;
  if (
    guard.test.operator !== '==' ||
    guard.test.left.value !== null ||
    !temp(guard.test.right) ||
    guard.consequent.name !== 'undefined' ||
    numeric.type !== 'ConditionalExpression' ||
    numeric.test.operator !== '===' ||
    numeric.test.left.value !== 'number' ||
    numeric.test.right.operator !== 'typeof' ||
    !temp(numeric.test.right.argument) ||
    !temp(numeric.consequent) ||
    !prefix(numeric.alternate) ||
    !temp(numeric.alternate.right)
  )
    return;
  // Do not replace the expression itself. Its nested calls and property
  // accesses are visited separately and must still receive their own edits.
  edits.set(p.start, [assignment.right.start, '']);
  edits.set(assignment.right.end, [p.end, '']);
}

function moduleBody(fn, source, sourcePath) {
  if (!fn.body.body.length) return '';
  const body = fn.body.body;
  const first = body[0]?.declarations?.[0]?.id.name === 'nv_module' ? 1 : 0;
  const last = body.at(-1)?.type === 'ReturnStatement' ? body.length - 1 : body.length;
  if (first >= last) return '';
  let start = body[first].start;
  const end = body[last - 1].end;
  const edits = new Map();
  const propKeys = new Set();
  walk(fn, (node) => {
    if ((node.start < start && node.end <= start) || node.start >= end) return false;
    propertyEdits(node, edits);
    if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
      propKeys.add(node.property);
    } else if (node.type === 'Property' && !node.computed && !node.shorthand && node.key.type === 'Identifier') {
      propKeys.add(node.key);
    }
    if (node.type === 'Identifier' && node.name.startsWith('nv_')) {
      edits.set(node.start, [node.end, node.name.slice(3), propKeys.has(node)]);
    }
    if (node.type === 'CallExpression' && node.callee?.callee?.name === 'nv_require') {
      const arg = node.callee.arguments[0]?.value;
      if (typeof arg === 'string' && arg.startsWith('p_')) {
        let relative = path.relative(path.dirname(sourcePath), clean(arg.slice(2)));
        if (!relative.startsWith('.')) relative = './' + relative;
        edits.set(node.start, [node.end, 'require(' + JSON.stringify(relative) + ')']);
        return false;
      }
    }
  });
  const sorted = [...edits].sort((a, b) => a[0] - b[0]);
  function rewrite(keepKeywords) {
    const output = [];
    let cursor = start;
    for (const [pos, [to, replacement, isProp]] of sorted) {
      if (pos < cursor || (keepKeywords && !isProp && reserved.test(replacement))) continue;
      output.push(source.slice(cursor, pos), replacement);
      cursor = to;
    }
    return output.join('') + source.slice(cursor, end);
  }
  const result = rewrite(false);
  // Some compilers emit ordinary identifiers such as nv_new and nv_const.
  // Removing a prefix in this case may result in invalid syntax.
  if (sorted.some(([, [, name, isProp]]) => !isProp && reserved.test(name))) {
    try {
      parse(result);
    } catch {
      return rewrite(true);
    }
  }
  return result;
}

module.exports = function wxs(ast, source, put, warn) {
  const defs = new Map(),
    functions = new Map(),
    modules = new Map();
  for (const s of ast.body) {
    if (s.type === 'FunctionDeclaration' && /^n[mp]_/.test(s.id.name)) functions.set(s.id.name, s);
    if (s.declarations?.[0]?.id.name === 'nv_require') {
      walk(s, (n) => {
        if (n.type === 'VariableDeclarator' && n.id.name === 'nnm') {
          for (const item of n.init.properties || []) defs.set(item.key.value, item.value.name);
          return false;
        }
      });
    }
  }
  for (const [name, key] of defs) {
    try {
      if (!functions.has(key)) throw Error('Missing WXS function ' + key);
      const file = clean(name.slice(2).split(':')[0]);
      const content = moduleBody(functions.get(key), source, file);
      modules.set(name, content);
      if (file.endsWith('.wxs')) put(file, content);
    } catch (e) {
      warn('WXS ' + name + ' ' + e.message);
    }
  }
  for (const s of ast.body) {
    const { left, right } = s.expression || {};
    if (left?.object?.object?.name !== 'f_') continue;
    try {
      const raw = left.object.property.value;
      if (!raw?.endsWith('.wxml')) continue;
      const file = clean(raw);
      const module = left.property.value;
      const target = (right.right || right)?.arguments?.[0]?.value;
      if (!target || !module) continue;
      let tag, src, script;
      if (target.startsWith('m_')) {
        script = modules.get(target);
        if (!script) throw Error('Missing inline WXS ' + target);
        tag = '<wxs module="' + module + '">\n' + script + '\n</wxs>\n';
      } else {
        src = path.relative(path.dirname(file), clean(target.slice(2)));
        if (!src.startsWith('.')) src = './' + src;
        tag = '<wxs module="' + module + '" src="' + src + '"/>\n';
      }
      // The WXS attachment can be in a different WCC group from its page.
      // Leave this relation separate until all renderers have been visited.
      put(file, tag, { module, src, script });
    } catch (e) {
      warn('WXS reference: ' + e.message);
    }
  }
};

module.exports.moduleBody = moduleBody;
