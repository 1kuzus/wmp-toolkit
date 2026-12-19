// SPDX-License-Identifier: GPL-3.0-or-later
// Reworked 2026-12-13 from biggerstar/wedecode src/utils/decompile-wxml.ts,
// originally based on qwerty472123/wxappUnpacker.
'use strict';

function node(tag, attrs = Object.create(null)) {
  return { tag, attrs, children: [] };
}

function value(ast) {
  if (ast?.type === 'Literal') return ast.value;
  if (ast?.type === 'UnaryExpression' && ast.operator === '-') return -value(ast.argument);
  throw Error('Expected literal render argument');
}

// Classic WCC prefixes generic keys once, including keys already starting
// with wx-. The bound value and modern template keys are source spellings.
function genericKey(name) {
  return 'generic:' + name.replace(/^wx-/, '');
}

function attributeText(value) {
  if (value === undefined) throw Error('Missing attribute expression');
  return String(value).replace(/"/g, '&quot;');
}

function format(tree, level = 0, seen = new Set()) {
  if (seen.has(tree) || level > 250) throw Error('Invalid template tree');
  seen.add(tree);
  if (tree.text !== undefined) return tree.text;
  const pad = '  '.repeat(level);
  const tokens = Object.entries(tree.attrs);
  if (tree.tag === 'block' && !tokens.length) {
    return tree.children.map((c) => format(c, level, seen)).join('');
  }
  const props = tokens
    .map(([name, attr]) => (attr === null ? ' ' + name : ' ' + name + '="' + attributeText(attr) + '"'))
    .join('');
  const mixed = tree.children.some((c) => c.text !== undefined);
  const start = '<' + tree.tag + props + '>';
  const end = '</' + tree.tag + '>';
  const content = tree.children
    .map((child) => {
      const text = format(child, mixed ? 0 : level + 1, seen);
      return mixed && child.text === undefined ? text.trim() : text;
    })
    .join('');
  return pad + start + (!mixed && content ? '\n' + content + pad : content) + end + '\n';
}

// WCC variable declarations encode elements, conditions and loop generators.
// Keep a separate scope per nested callback and avoid mutating its ESTree body.
function render(fn, pools, x, template, source, warn) {
  const body = fn.body.body;
  const root = node(
    template === undefined ? 'block' : 'template',
    template === undefined ? {} : { name: template }
  );
  const returned = body.find((s) => s.type === 'ReturnStatement')?.argument?.name;
  const rootName = returned || fn.params[2]?.name || 'r';
  const names = new Map([[rootName, root]]);
  const entry = body.find((s) => s.type === 'TryStatement');
  const init = body.find((s) => s.declarations?.[0]?.init?.callee?.name?.startsWith('gz$gwx'));
  const core = entry ? [...(init ? [init] : []), ...entry.block.body] : body;
  let steps = 200000;

  function walk(statements, scope, z, depth = 0) {
    if (depth > 150) throw Error('Excessive render recursion');
    const expr = (i, templateData = false) => {
      if (!z || i < 0 || i >= z.length) throw Error('Missing expression ' + i);
      const entry = z[i];
      if (entry === undefined) {
        warn?.('Missing expression ' + i);
        return '';
      }
      if (entry?.data !== undefined) return templateData ? entry.data : entry.value;
      return entry;
    };
    const read = (arg) => {
      const n = scope.get(arg?.name);
      if (!n) throw Error('Missing render variable ' + arg?.name);
      return n;
    };
    const append = (key, element) => read(key).children.push(element);
    const childScope = (key, element, block) => {
      const nested = new Map(scope);
      nested.set(key, element);
      walk(block, nested, z, depth + 1);
    };
    for (let i = 0; i < statements.length; i++) {
      if (--steps < 0) throw Error('Render step limit');
      const stmt = statements[i];
      if (stmt.type === 'VariableDeclaration') {
        for (const decl of stmt.declarations) {
          const id = decl.id.name;
          const v = decl.init;
          if (!v || v.type === 'MemberExpression') continue;
          if (v.type === 'FunctionExpression') {
            scope.set(id, { generator: v });
            continue;
          }
          const op = v.callee?.name;
          const a = v.arguments;
          if (op?.startsWith('gz$gwx')) {
            z = pools.get(op);
          } else if (op === '_n' || op === '_v') {
            scope.set(id, node(op === '_v' ? 'block' : value(a[0])));
          } else if (op === '_o' || op === '_oz') {
            scope.set(id, { text: expr(value(a[op === '_oz' ? 1 : 0])) });
          } else if (op === '_m' || op === '_mz') {
            const k = op === '_mz' ? 1 : 0;
            const item = node(value(a[k]));
            let base = 0;
            // Attributes and generics share the same relative index base.
            for (const generic of [false, true]) {
              const list = a[k + (generic ? 2 : 1)]?.elements;
              if (!list) continue;
              for (let j = 0; j < list.length; j += 2) {
                const name = value(list[j]);
                const index = base + value(list[j + 1]);
                const empty = generic ? '' : null;
                item.attrs[generic ? genericKey(name) : name] = index >= 0 ? expr(index) : empty;
                if (index >= 0 && !base) base = index;
              }
            }
            scope.set(id, item);
          } else if (op === 'grb' && a[0].object?.name === 'z') {
            const assign = statements[i + 2]?.expression;
            if (assign?.left?.object?.property?.name !== 'generics' || assign.right?.name !== id) {
              throw Error('Unrecognized generic binding');
            }
            const target = read(assign.left.object.object);
            target.attrs[genericKey(value(assign.left.property))] = expr(value(a[0].property));
            i += 2;
          } else if (op === '_gd') {
            const name = read(a[1]).text;
            let target, data;
            for (const s of statements[++i].consequent.body) {
              const left = s.expression?.left;
              if (left?.property?.name === 'wxXCkey') target = read(left.object);
              for (const d of s.declarations || []) {
                const ref = d.init?.left;
                if (['_1', '_1z'].includes(ref?.callee?.name)) {
                  data = expr(value(ref.arguments[ref.callee.name === '_1' ? 0 : 1]), true);
                  if (data.startsWith('{{({') && data.endsWith('})}}'))
                    data = '{{' + data.slice(4, -4) + '}}';
                }
              }
            }
            if (!target) throw Error('Missing template destination');
            target.tag = 'template';
            target.attrs.is = name;
            if (data !== undefined) target.attrs.data = data;
          } else {
            throw Error('Unsupported render declaration ' + (op || v.type));
          }
        }
      } else if (stmt.type === 'ExpressionStatement') {
        const call = stmt.expression;
        if (call.type === 'AssignmentExpression') {
          if (
            call.left.type === 'MemberExpression' &&
            !call.left.computed &&
            call.left.property.name === 'rawAttr' &&
            call.right.type === 'ObjectExpression' &&
            scope.has(call.left.object.name)
          ) {
            const target = read(call.left.object);
            for (const prop of call.right.properties) {
              const rawKey = prop.key?.value ?? prop.key?.name;
              const rawVal = prop.value?.value;
              if (typeof rawKey !== 'string' || typeof rawVal !== 'string') continue;
              if (rawKey.startsWith('model:')) {
                const plain = rawKey.slice(6);
                const camel = plain.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
                delete target.attrs[plain];
                delete target.attrs[camel];
              }
              target.attrs[rawKey] = rawVal;
            }
          }
          continue;
        }
        const op = call.callee?.name;
        const a = call.arguments;
        if (op === '_') append(a[0], read(a[1]));
        else if (op === '_r' || op === '_rz') {
          const k = op === '_rz' ? 1 : 0;
          read(a[k]).attrs[value(a[k + 1])] = expr(value(a[k + 2]));
        } else if (op === '_2' || op === '_2z') {
          const k = op === '_2z' ? 1 : 0;
          const loop = read(a[k + 5]);
          const gen = read(a[k + 1]).generator;
          const block = gen.body.body;
          childScope(block.at(-1).argument.name, loop, block);
          loop.attrs['wx:for'] = expr(value(a[k]));
          const item = value(a[k + 6]);
          const index = value(a[k + 7]);
          const rawKey = a[k + 8];
          const key =
            rawKey?.type === 'BinaryExpression'
              ? source.slice(rawKey.start + 1, rawKey.end - 1)
              : value(rawKey);
          if (item !== 'item') loop.attrs['wx:for-item'] = item;
          if (index !== 'index') loop.attrs['wx:for-index'] = index;
          if (key) loop.attrs['wx:key'] = key;
        } else if (op === '_ic') {
          append(a[5], node('include', { src: x[value(a[0].property)] }));
        } else if (op === '_ai') {
          root.children.push(node('import', { src: x[value(a[1].property)] }));
        } else if (
          op !== '_af' &&
          call.callee?.object?.name !== 'cs' &&
          call.callee?.property?.name !== 'pop'
        ) {
          throw Error('Unsupported render call ' + (op || call.type));
        }
      } else if (stmt.type === 'IfStatement') {
        const dest = stmt.consequent.body[0].expression.left.object;
        let branch = stmt;
        while (branch) {
          const test = branch.test;
          const item = node('block');
          if (test) {
            if (!['_o', '_oz'].includes(test.callee?.name)) throw Error('Unknown condition');
            item.attrs[branch === stmt ? 'wx:if' : 'wx:elif'] = expr(
              value(test.arguments[test.callee.name === '_o' ? 0 : 1])
            );
          } else item.attrs['wx:else'] = null;
          childScope(dest.name, item, (branch.consequent || branch).body);
          append(dest, item);
          branch = branch.alternate;
        }
      } else if (stmt.type !== 'ReturnStatement' && stmt.type !== 'EmptyStatement') {
        throw Error('Unexpected render statement ' + stmt.type);
      }
    }
  }

  walk(core, names, pools.get('default'));
  return format(root);
}

module.exports = render;
