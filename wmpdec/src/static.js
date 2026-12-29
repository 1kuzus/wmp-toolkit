'use strict';

const path = require('node:path').posix;
const acorn = require('acorn');

const options = { ecmaVersion: 'latest', allowReturnOutsideFunction: true };
const parse = (source) => acorn.parse(source, options);

// Accept only compiler literals and references to preceding op-array slots.
// Never invoke a function, getter or user-provided conversion.
function literal(n, vars, depth = 0) {
  if (!n || depth > 128) throw Error('Invalid literal tree');
  const child = (v) => literal(v, vars, depth + 1);
  switch (n.type) {
    case 'Literal':
      if (['string', 'number', 'boolean'].includes(typeof n.value) || n.value === null) return n.value;
      break;
    case 'Identifier':
      if (n.name === 'undefined') return undefined;
      if (vars?.has(n.name)) return vars.get(n.name);
      break;
    case 'ArrayExpression':
      return n.elements.map((v) => (v ? child(v) : undefined));
    case 'ObjectExpression': {
      const obj = Object.create(null);
      for (const p of n.properties) {
        if (p.kind !== 'init' || p.computed || p.method) throw Error('Dynamic property');
        obj[p.key.name ?? p.key.value] = child(p.value);
      }
      return obj;
    }
    case 'MemberExpression': {
      const container = child(n.object);
      const index = child(n.property);
      if (
        Array.isArray(container) &&
        Number.isSafeInteger(index) &&
        index >= 0 &&
        index < container.length
      ) {
        return container[index];
      }
      break;
    }
    case 'UnaryExpression': {
      const item = child(n.argument);
      if (n.operator === '-' && typeof item === 'number') return -item;
      if (n.operator === '!') return !item;
      break;
    }
  }
  throw Error('Unsupported data expression ' + n.type);
}

function walk(ast, visit) {
  const stack = [ast];
  while (stack.length) {
    const node = stack.pop();
    if (!node?.type || visit(node) === false) continue;
    const keys = Object.keys(node);
    for (let i = keys.length - 1; i >= 0; i--) {
      const item = node[keys[i]];
      if (Array.isArray(item)) {
        for (let j = item.length - 1; j >= 0; j--) stack.push(item[j]);
      } else if (item?.type) stack.push(item);
    }
  }
}

function expression(source, pos) {
  // Parsing a slice keeps Acorn from scanning the entire prefix on every call.
  return acorn.parseExpressionAt(source.slice(pos, pos + 16 * 1024 * 1024), 0, options);
}

function clean(name) {
  if (typeof name !== 'string') throw Error('Missing view path');
  const path = name.replace(/^plugin(?:-private)?:\/\//, '__plugin__/').replace(/^\/?(?:\.\/)+|^\//, '');
  if (!path || /[\\:\0]/.test(path) || path.split('/').includes('..')) throw Error('Invalid view path');
  return path;
}

function relativePath(fromFile, dep) {
  const rel = path.relative(path.dirname(fromFile), clean(dep));
  return rel.startsWith('.') ? rel : './' + rel;
}

module.exports = { literal, parse, expression, walk, clean, relativePath };
