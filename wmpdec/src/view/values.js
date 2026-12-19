// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

// A binding is a compiler role, a WXML local or an unevaluated expression
// with its defining scope. No part of the registered code is executed.
const key = (n) => n?.value ?? n?.name;
const field = (n) => (n?.computed ? n.property?.value : n?.property?.name);
const isFn = (n) => ['ArrowFunctionExpression', 'FunctionExpression'].includes(n?.type);
function scope(parent, fn, params) {
  const env = Object.create(parent);
  fn.params.forEach((p, i) => {
    const name = (p.left || p).name;
    if (!name) throw Error('Unsupported destructuring');
    const value = params[i];
    env[name] = typeof value === 'string' ? { role: value } : value || {};
  });
  return env;
}
function declare(env, name, node) {
  if (!name) throw Error('Unsupported declaration');
  env[name] = { node, env };
}
function assign(env, name, node, stop) {
  if (!name) throw Error('Unsupported assignment');
  for (let cur = env; cur && cur !== stop; cur = Object.getPrototypeOf(cur)) {
    if (Object.hasOwn(cur, name)) {
      cur[name] = { node, env };
      return;
    }
  }
  env[name] = { node, env };
}
function resolve(n, env, depth = 0) {
  if (depth > 64) throw Error('Cyclic binding');
  if (n?.type === 'Identifier') {
    const b = env[n.name];
    if (b?.node) return resolve(b.node, b.env, depth + 1);
    if (b) return { ...b, node: n, env };
  }
  if (n?.type === 'MemberExpression' && n.object.type === 'Identifier') {
    const base = env[n.object.name]?.role;
    if (base === 'renderer' || base === 'runtime') return { role: base + '.' + field(n), node: n, env };
  }
  return { node: n, env };
}
const role = (n, env) => resolve(n, env).role;
function creation(n, env) {
  if (n?.type === 'LogicalExpression' && n.operator === '||') return creation(n.left, env);
  return role(n, env) === 'create';
}
const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const quote = (s) =>
  "'" +
  JSON.stringify(s)
    .slice(1, -1)
    .replace(/\\"/g, '\\x22')
    .replace(/'/g, "\\'")
    .replace(/</g, '\\x3c')
    .replace(/&/g, '\\x26') +
  "'";
const ident = (s) => /^[$_a-zA-Z\u0080-\uffff][$\w\u0080-\uffff]*$/.test(s);
const wrap = (str, needed) => (needed ? '(' + str + ')' : str);
function arrayElements(elements, sub) {
  const parts = elements.map((a) => (a ? sub(a) : ''));
  return parts.join(', ') + (elements.length && elements.at(-1) === null ? ',' : '');
}

function expr(n, env, parens = false, depth = 0) {
  if (!n || depth > 128) throw Error('Invalid data expression');
  const sub = (a, group = false) => expr(a, env, group, depth + 1);
  const bound = resolve(n, env);
  if (bound.node !== n) return expr(bound.node, bound.env, parens, depth + 1);
  if (bound.local) return bound.local;
  if (bound.role === 'data') throw Error('Unqualified data object');
  switch (n.type) {
    case 'Identifier':
      if (!env[n.name] && (n.name === 'undefined' || n.name === 'Infinity')) return n.name;
      throw Error('Unresolved value ' + n.name);
    case 'Literal':
      if (n.regex || n.bigint) break;
      return typeof n.value === 'string' ? quote(n.value) : String(n.value);
    case 'MemberExpression': {
      const base = resolve(n.object, env);
      const prop = field(n);
      if (base.role === 'safe') throw Error('Unexpected helper reference');
      const safe = n.object.type === 'CallExpression' && role(n.object.callee, env) === 'safe';
      const source = safe ? resolve(n.object.arguments[0], env) : base;
      if (source.role === 'data') {
        if (typeof prop !== 'string' || !ident(prop)) throw Error('Dynamic data root');
        return prop;
      }
      if (source.role === 'slotValues') {
        if (typeof prop !== 'string' || !ident(prop)) throw Error('Dynamic data root');
        return source.use ? source.use(prop) : prop;
      }
      return sub(n.object, true) + (n.computed ? '[' + sub(n.property) + ']' : '.' + prop);
    }
    case 'ConditionalExpression':
      if (creation(n.test, env)) return sub(n.consequent, parens);
      return wrap(sub(n.test, true) + ' ? ' + sub(n.consequent) + ' : ' + sub(n.alternate), parens);
    case 'BinaryExpression':
    case 'LogicalExpression':
      return wrap(sub(n.left, true) + ' ' + n.operator + ' ' + sub(n.right, true), parens);
    case 'UnaryExpression':
      if (!['!', '+', '-', '~', 'typeof', 'void'].includes(n.operator)) break;
      return n.operator + (/\w/.test(n.operator) ? ' ' : '') + sub(n.argument, true);
    case 'ArrayExpression':
      return '[' + arrayElements(n.elements, sub) + ']';
    case 'ObjectExpression':
      return brace(
        n.properties
          .map((p) => {
            if (p.type === 'SpreadElement') return sub(p);
            if (p.kind !== 'init' || p.method) throw Error('Unsupported object entry');
            const k = key(p.key);
            return (
              (p.computed ? '[' + sub(p.key) + ']' : ident(k) ? k : quote(String(k))) + ': ' + sub(p.value)
            );
          })
          .join(', ')
      );
    case 'SpreadElement':
      return '...' + sub(n.argument, true);
    case 'CallExpression': {
      const op = role(n.callee, env);
      if (['safe', 'string', 'filter', 'runtime.P'].includes(op) && n.arguments.length === 1)
        return sub(n.arguments[0], parens);
      if (n.callee.object?.name === 'Object' && field(n.callee) === 'assign')
        return brace(spread(n, env));
      if (
        n.callee.type === 'MemberExpression' &&
        n.callee.object.type === 'ArrayExpression' &&
        n.callee.object.elements.length === 0 &&
        field(n.callee) === 'concat' &&
        n.arguments.length >= 3 &&
        n.arguments.length % 2 === 1 &&
        n.arguments.every((a, i) => i % 2 === 1 || a.type === 'ArrayExpression')
      ) {
        const items = [];
        let trailingHole = false;
        for (let i = 0; i < n.arguments.length; i++) {
          const arg = n.arguments[i];
          if (i % 2 === 0) {
            for (const el of arg.elements) {
              items.push(el ? sub(el) : '');
              trailingHole = el === null;
            }
          } else {
            items.push('...' + sub(arg, true));
            trailingHole = false;
          }
        }
        return '[' + items.join(', ') + (trailingHole ? ',' : '') + ']';
      }
      if (
        n.callee.type === 'CallExpression' ||
        n.callee.type === 'MemberExpression' ||
        resolve(n.callee, env).local
      )
        return sub(n.callee, true) + '(' + n.arguments.map((a) => sub(a)).join(', ') + ')';
      break;
    }
  }
  throw Error('Unsupported data ' + n.type);
}
function brace(body) {
  return body.startsWith('{') || body.endsWith('}') ? '{ ' + body + ' }' : '{' + body + '}';
}
function spread(n, env) {
  if (n.type === 'CallExpression' && n.callee.object?.name === 'Object' && field(n.callee) === 'assign')
    return n.arguments
      .map((a) => spread(a, env))
      .filter(Boolean)
      .join(', ');
  if (n.type === 'ObjectExpression') return expr(n, env).slice(1, -1).trim();
  return '...' + expr(n, env, true);
}
function interpolation(value) {
  return '{{' + (value.startsWith('{') || value.endsWith('}') ? ' ' + value + ' ' : value) + '}}';
}
function isStringCall(n, env) {
  return n?.type === 'CallExpression' && role(n.callee, env) === 'string' && n.arguments.length === 1;
}
function isTemplateConcat(n, env) {
  if (n?.type !== 'BinaryExpression' || n.operator !== '+') return false;
  let hasHelper = false;
  function valid(node) {
    if (node.type === 'Literal' && typeof node.value === 'string') return true;
    if (isStringCall(node, env)) {
      hasHelper = true;
      return true;
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      return valid(node.left) && valid(node.right);
    }
    return false;
  }
  return valid(n) && hasHelper;
}
function renderConcat(n, env) {
  if (n.type === 'Literal' && typeof n.value === 'string') return escape(n.value);
  if (isStringCall(n, env)) return interpolation(expr(n.arguments[0], env));
  return renderConcat(n.left, env) + renderConcat(n.right, env);
}
function value(n, env) {
  if (!n) throw Error('Missing value');
  if (n.type === 'Literal' && typeof n.value === 'string') return escape(n.value);
  if (n.type === 'ConditionalExpression' && creation(n.test, env)) return value(n.consequent, env);
  const target = resolve(isStringCall(n, env) ? n.arguments[0] : n, env);
  if (isTemplateConcat(target.node, target.env)) return renderConcat(target.node, target.env);
  return interpolation(expr(n, env));
}
module.exports = {
  key,
  field,
  isFn,
  scope,
  declare,
  assign,
  resolve,
  role,
  creation,
  escape,
  expr,
  spread,
  interpolation,
  value,
};
