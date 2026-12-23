// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const path = require('node:path').posix;
const { literal, clean, walk } = require('../static');
const {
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
} = require('./values');
const { moduleBody } = require('./wxs');

const childRoles = ['text', 'element', 'choose', 'loop', 'slot', 'group'];
const fieldNames = { i: 'id', c: 'class', y: 'style', s: 'slot' };
const text = (n) => {
  if (typeof n?.value !== 'string') throw Error('Expected constant name');
  return n.value;
};
const missing = (n) => !n || n.name === 'undefined' || n.value === null;
function attr(name, v) {
  if (!name || /[\s<>"'=]/.test(name)) throw Error('Invalid attribute ' + name);
  return ' ' + name + (v === undefined ? '' : '="' + v + '"');
}
const raw = (name, s) => attr(name, escape(s));
const relative = (file, dep) => {
  const p = path.relative(path.dirname(file), clean(dep));
  return p.startsWith('.') ? p : './' + p;
};
function tag(name, props, children) {
  if (!name || /[\s<>"'=\/]/.test(name)) throw Error('Invalid element name');
  return { name, props, children };
}
function print(nodes, depth = 0, inline = false) {
  // Preserve adjacent text, including mixed text and inline elements.
  const indent = inline ? '' : '  '.repeat(depth);
  return nodes
    .map((n) => {
      if (typeof n === 'string') return indent + n;
      const open = indent + '<' + n.name + n.props;
      if (!n.children.length) return open + ' />';
      const mixed = inline || n.children.some((c) => typeof c === 'string');
      const body = print(n.children, depth + 1, mixed);
      return open + '>' + (mixed ? body : '\n' + body + '\n' + indent) + '</' + n.name + '>';
    })
    .join(inline ? '' : '\n');
}

function event(args) {
  const [stop, mutate, capture] = args.slice(3, 6).map((a) => literal(a));
  if (mutate && stop) throw Error('Unsupported event flags');
  const prefix = (capture ? 'capture-' : '') + (stop ? 'catch' : mutate ? 'mut-bind' : 'bind');
  const name = text(args[1]);
  return prefix + (capture || mutate || /[-:]/.test(name) ? ':' : '') + name;
}
function entry(name, v) {
  return { name, text: attr(name, v) };
}
function unwrapClassCond(node) {
  if (node?.type !== 'ConditionalExpression') return null;
  if (
    node.consequent.type === 'Literal' &&
    typeof node.consequent.value === 'string' &&
    node.consequent.value &&
    node.alternate.type === 'Literal' &&
    node.alternate.value === ''
  )
    return { name: node.consequent.value, cond: node.test };
  const nested = unwrapClassCond(node.alternate);
  if (!nested) return null;
  return {
    name: nested.name,
    cond: { type: 'ConditionalExpression', test: node.test, consequent: node.consequent, alternate: nested.cond },
  };
}
function classList(arr, env) {
  if (arr?.type !== 'ArrayExpression') throw Error('Invalid class list');
  const staticNames = [];
  const out = [];
  for (const rawItem of arr.elements) {
    if (!rawItem) throw Error('Invalid class entry');
    const item =
      rawItem.type === 'ConditionalExpression' && creation(rawItem.test, env) ? rawItem.consequent : rawItem;
    if (item.type === 'Literal' && typeof item.value === 'string') {
      if (item.value) staticNames.push(item.value);
    } else {
      const toggle = unwrapClassCond(item);
      if (!toggle) throw Error('Unsupported class entry');
      out.push(entry('class:' + toggle.name, interpolation(expr(toggle.cond, env))));
    }
  }
  if (staticNames.length) out.unshift(entry('class', escape(staticNames.join(' '))));
  return out;
}
function styleList(arr, env) {
  if (arr?.type !== 'ArrayExpression' || arr.elements.length % 2 !== 0) throw Error('Invalid style list');
  const out = [];
  for (let i = 0; i < arr.elements.length; i += 2) {
    const name = text(arr.elements[i]);
    const rawVal = arr.elements[i + 1];
    if (!rawVal) throw Error('Invalid style entry');
    const val =
      rawVal.type === 'ConditionalExpression' && creation(rawVal.test, env) ? rawVal.consequent : rawVal;
    out.push(entry('style:' + name, value(val, env)));
  }
  return out;
}
function writeAttribute(call, env) {
  const [node, k, v, extra] = call.arguments;
  const op = role(call.callee, env);
  if (!op?.startsWith('renderer.') || role(node, env) !== 'node') throw Error('Unknown property writer');
  const action = op.slice(9);
  if (Object.hasOwn(fieldNames, action)) return [entry(fieldNames[action], value(k, env))];
  if (action === 'v') return [entry(event(call.arguments), value(v, env))];
  if (action === 'e') return classList(k, env);
  if (action === 'w') return styleList(k, env);
  let name = text(k);
  switch (action) {
    case 'p':
      name = 'change:' + name;
      break;
    case 'd':
      name =
        extra && literal(extra)
          ? 'data-' + name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
          : 'data:' + name;
      break;
    case 'm':
      name = 'mark:' + name;
      break;
    case 'wl':
      name = 'worklet:' + name;
      break;
    case 'r':
      if (extra && extra.name !== 'undefined') name = 'model:' + name;
      break;
    case 'a':
      name = 'extra-attr:' + name;
      break;
    case 'l':
      break;
    default:
      throw Error('Unknown property writer ' + action);
  }
  return [entry(name, value(v, env))];
}

// Interpret only statements on the creation path. In particular, the
// functions stored in the bindings table are updates, never child builders.
function statements(n, env, visit, alternate, stop) {
  if (!n || n.type === 'EmptyStatement') return;
  const run = (s) => statements(s, env, visit, alternate, stop);
  switch (n.type) {
    case 'BlockStatement': {
      // A block-local temporary can shadow a data alias only until the block ends.
      const saved = new Map();
      for (const s of n.body) {
        if (s.kind !== 'let' && s.kind !== 'const') continue;
        for (const d of s.declarations) {
          const name = d.id.name;
          saved.set(name, Object.hasOwn(env, name) ? env[name] : null);
        }
      }
      n.body.forEach(run);
      for (const [name, prior] of saved) {
        if (prior) env[name] = prior;
        else delete env[name];
      }
      return;
    }
    case 'ExpressionStatement':
      return run(n.expression);
    case 'VariableDeclaration':
      for (const d of n.declarations) declare(env, d.id.name, d.init);
      return;
    case 'SequenceExpression':
      n.expressions.forEach(run);
      return;
    case 'AssignmentExpression': {
      if (n.left.type === 'Identifier') {
        assign(env, n.left.name, n.right, stop);
        return;
      }
      let rhs = n.right;
      while (rhs.type === 'AssignmentExpression') rhs = rhs.right;
      if (isFn(rhs) || field(n.left.object?.callee) === 'devArgs') return;
      break;
    }
    case 'ConditionalExpression':
    case 'IfStatement':
      if (creation(n.test, env)) return run(n.consequent);
      if (n.test.operator === '!' && creation(n.test.argument, env)) return run(n.alternate);
      if (alternate) return alternate(n);
      break;
    case 'LogicalExpression':
      if (n.operator === '&&' && creation(n.left, env)) return run(n.right);
      break;
    case 'CallExpression':
      return visit(n);
  }
  throw Error('Unexpected creation statement ' + n.type);
}
function attributes(fn, outer, stop, warn) {
  if (missing(fn)) return '';
  const { node, env } = resolve(fn, outer);
  if (!isFn(node)) throw Error('Missing attribute callback');
  const ctx = scope(env, node, ['node', 'create']);
  let out = '';
  const seen = new Set();
  statements(
    node.body,
    ctx,
    (n) => {
      for (const item of writeAttribute(n, ctx)) {
        const canonical = item.name.replace(/^((?:capture-)?(?:bind|catch|mut-bind)):/, '$1');
        if (seen.has(canonical)) warn?.('Multiple creation writes for ' + item.name);
        seen.add(canonical);
        out += item.text;
      }
    },
    undefined,
    stop
  );
  return out;
}
function selectBranches(test, selector, env, draw) {
  // A conditional key encodes a sequence of branch numbers. Match each
  // number to its predicate instead of printing the generated local.
  let keyExpr = resolve(selector, env);
  const blocks = [];
  for (let branch = test; branch; branch = branch.alternate) {
    const cmp = branch.test;
    const n = keyExpr.node;
    if (
      !cmp ||
      !['===', '=='].includes(cmp.operator) ||
      (resolve(cmp.left, env).node !== n && cmp.left.name !== selector.name) ||
      n?.type !== 'ConditionalExpression' ||
      cmp.right.type !== 'Literal' ||
      n.consequent.type !== 'Literal' ||
      n.consequent.value !== cmp.right.value
    )
      throw Error('Unrecognized branch selector');
    const prop = attr(blocks.length ? 'wx:elif' : 'wx:if', interpolation(expr(n.test, keyExpr.env)));
    blocks.push(tag('block', prop, draw(branch.consequent)));
    keyExpr = resolve(n.alternate, keyExpr.env);
    if (branch.alternate && branch.alternate.type !== 'IfStatement') {
      blocks.push(tag('block', ' wx:else', draw(branch.alternate)));
      break;
    }
  }
  if (keyExpr.node?.type !== 'Literal') throw Error('Unmatched conditional branch');
  return blocks;
}
function render(fn, group, ctx) {
  const env = scope(group, fn, ['renderer', 'create', 'data', 'updates', 'bindings']);
  let root;
  for (const s of fn.body.body || []) {
    if (s.type === 'VariableDeclaration') statements(s, env, undefined, undefined, group);
    else if (s.type === 'ReturnStatement')
      root = s.argument?.properties?.find((p) => key(p.key) === 'C')?.value;
    else if (
      s.type === 'ExpressionStatement' &&
      s.expression.type === 'AssignmentExpression' &&
      s.expression.left.type === 'Identifier'
    )
      assign(env, s.expression.left.name, s.expression.right, group);
    else if (
      s.type !== 'EmptyStatement' &&
      !['setFnFilter', 'setEventListenerWrapper'].includes(field((s.consequent || s).expression?.callee))
    )
      throw Error('Unknown renderer setup');
  }
  if (!root) throw Error('Missing creation entry');
  const locals = new Set();
  walk(fn.body, (n) => {
    if (n.type === 'MemberExpression' && n.object.name === fn.params[2]?.name) locals.add(field(n));
  });
  for (const k of Object.keys(group)) {
    if (group[k]?.local) locals.add(group[k].local);
  }
  const activeStack = [locals];
  function allocLocal(base) {
    for (let i = 0; ; i++) {
      const name = base + (i || '');
      if (!activeStack.some((set) => set.has(name))) return name;
    }
  }
  function formatSlotAttrs(map) {
    let out = '';
    for (const [prop, alias] of map) {
      out += alias === prop ? attr('slot:' + prop) : raw('slot:' + prop, alias);
    }
    return out;
  }
  const stack = new Set();
  function children(ref, parent, loopBindings, selector, placedSlots) {
    if (missing(ref)) {
      if (selector || loopBindings || !stack.size) throw Error('Missing creation callback');
      return [];
    }
    const { node: cb, env: outer } = resolve(ref, parent);
    if (!isFn(cb)) throw Error('Missing child callback');
    if (stack.has(cb) || stack.size > 256 || --ctx.budget < 0)
      throw Error('Recursive or oversized child tree');
    stack.add(cb);
    let slotFrame = null;
    const slotValues = {
      role: 'slotValues',
      use(prop) {
        if (!slotFrame) return prop;
        if (!slotFrame.map.has(prop)) {
          const alias = allocLocal(prop);
          slotFrame.map.set(prop, alias);
          slotFrame.names.add(alias);
          placedSlots?.add(prop);
        }
        return slotFrame.map.get(prop);
      },
    };
    const params = loopBindings
      ? [
          'create',
          loopBindings.item,
          loopBindings.index,
          'changes',
          'changes',
          'changes',
          ...childRoles,
          slotValues,
          'changes',
        ]
      : ['create', ...childRoles, slotValues, 'changes'];
    const e = scope(outer, cb, params);
    const child = (n, key, placed) => children(n, e, undefined, key, placed);
    if (selector && Object.hasOwn(parent, selector.name)) {
      // Fallback when a selector local is assigned without a prior declaration.
      e[selector.name] = parent[selector.name];
    }
    function withSlotFrame(run) {
      const prev = slotFrame;
      const names = new Set();
      const map = new Map();
      slotFrame = { map, names };
      activeStack.push(names);
      try {
        const res = run();
        return { res, slotAttrs: formatSlotAttrs(map) };
      } finally {
        activeStack.pop();
        slotFrame = prev;
      }
    }
    function draw(body) {
      const nodes = [];
      const add = (n) => nodes.push(n);
      function branch(s) {
        const call = s.consequent?.expression;
        if (field(call?.callee) === 'C' && call.callee.object.type === 'CallExpression') {
          const invoke = call.callee.object;
          if (invoke.callee.type === 'CallExpression' && invoke.callee.arguments[0]?.value === '') {
            const groupRef = resolve(invoke.callee.callee, e).node;
            if (role(groupRef.object, e) !== 'groups') throw Error('Unknown include');
            add(tag('include', raw('src', relative(ctx.name, field(groupRef) + '.wxml')), []));
          } else {
            const get = resolve(invoke.callee, e).node;
            if (!selector || role(get.callee, e) !== 'lookup' || get.arguments[0]?.name !== selector.name)
              throw Error('Unknown template invocation');
            ctx.calls = true;
            const k = resolve(selector, parent);
            let props = attr('is', value(k.node, k.env));
            const data = invoke.arguments[2];
            if (data && data.value !== '') {
              const fields = spread(data, e);
              if (fields) props += attr('data', interpolation(fields));
            }
            add(tag('template', props, []));
          }
          return;
        }
        if (!selector) throw Error('Unknown child predicate');
        nodes.push(...selectBranches(s, selector, e, draw));
      }
      statements(
        body,
        e,
        (call) => {
          const args = call.arguments;
          const [a, b, c, d, f, g] = args;
          const op = role(call.callee, e);
          switch (op) {
            case 'text':
              if (!a) throw Error('Missing text payload');
              add(value(a, e));
              break;
            case 'element': {
              const { res, slotAttrs } = withSlotFrame(() => {
                let props = '';
                if (!missing(b))
                  for (const [k, v] of Object.entries(literal(b))) props += raw('generic:' + k, v);
                props += attributes(c, e, group, ctx.warn);
                if (!missing(f)) props += attr('slot', value(f, e));
                const childPlaced = new Set();
                let kids = child(d, undefined, childPlaced);
                if (!missing(g)) {
                  const unplaced = literal(g).filter((name) => !childPlaced.has(name));
                  if (unplaced.length) {
                    const extra = unplaced.map((name) => attr('slot:' + name)).join('');
                    const target = kids.find(
                      (k) =>
                        typeof k !== 'string' &&
                        !['template', 'include'].includes(k.name) &&
                        !(k.name === 'block' && /\bwx:(?:if|elif|else|for)\b/.test(k.props))
                    );
                    if (target) target.props += extra;
                    else kids = [tag('block', extra, kids)];
                  }
                }
                return { props, kids };
              });
              add(tag(text(a), res.props + slotAttrs, res.kids));
              break;
            }
            case 'choose':
              if (a.type !== 'Identifier') throw Error('Unknown selector expression');
              nodes.push(...child(b, a, placedSlots));
              break;
            case 'loop': {
              const list = expr(a, e);
              const itemName = allocLocal('item');
              const indexName = allocLocal('index');
              let props = attr('wx:for', interpolation(list));
              props += raw('wx:for-item', itemName) + raw('wx:for-index', indexName);
              if (!missing(b)) props += raw('wx:key', text(b));
              if (!f) throw Error('Missing item renderer');
              const loopNames = new Set([itemName, indexName]);
              activeStack.push(loopNames);
              let kids;
              try {
                kids = children(
                  f,
                  e,
                  { item: { local: itemName }, index: { local: indexName } },
                  undefined,
                  placedSlots
                );
              } finally {
                activeStack.pop();
              }
              add(tag('block', props, kids));
              break;
            }
            case 'slot': {
              const { res: props, slotAttrs } = withSlotFrame(() => {
                let p = a?.value === '' ? '' : attr('name', value(a, e));
                p += attributes(b, e, group, ctx.warn);
                if (!missing(c)) p += attr('slot', value(c, e));
                return p;
              });
              add(tag('slot', props + slotAttrs, []));
              break;
            }
            case 'group': {
              const { res, slotAttrs } = withSlotFrame(() => ({
                slot: missing(b) ? '' : attr('slot', value(b, e)),
                kids: child(a, undefined, placedSlots),
              }));
              if (res.slot || slotAttrs) add(tag('block', res.slot + slotAttrs, res.kids));
              else nodes.push(...res.kids);
              break;
            }
            default:
              throw Error('Unknown child operation ' + (op || call.callee.name || call.callee.type));
          }
        },
        branch,
        group
      );
      return nodes;
    }
    const nodes = draw(cb.body);
    // A virtual group is invisible only if its own callback was proven empty.
    if (!nodes.length && !confirmEmpty(cb, e)) throw Error('Unconfirmed empty renderer');
    stack.delete(cb);
    return nodes;
  }
  return children(root, env);
}

// Confirm an empty render only for a known no-op or a pure flag reset.
// Unrecognized assignments must not promote an unknown renderer to an empty one.
function confirmEmpty(fn, env) {
  return fn.body.body?.every((s) => {
    if (s.type === 'EmptyStatement') return true;
    if (s.expression?.type === 'CallExpression' && role(s.expression.callee, env) === 'group')
      return !missing(s.expression.arguments[0]);
    const a = s.expression,
      x = a?.right;
    if (a?.type !== 'AssignmentExpression' || a.operator !== '=' || !a.left.name) return false;
    return (
      (x.type === 'Identifier' && x.name === 'undefined') ||
      (x.type === 'UnaryExpression' &&
        x.operator === 'void' &&
        x.argument?.type === 'Literal' &&
        x.argument.value === 0) ||
      (x.type === 'UnaryExpression' && x.operator === '!' && x.argument.value === 1) ||
      (x.type === 'CallExpression' &&
        x.callee.object?.name === 'Object' &&
        field(x.callee) === 'create' &&
        x.arguments[0]?.value === null)
    );
  });
}
function isFnFilter(node) {
  if (!isFn(node) || node.params.length !== 1 || node.params[0].type !== 'Identifier') return false;
  const param = node.params[0].name;
  const body =
    node.body.type === 'BlockStatement'
      ? node.body.body.length === 1 && node.body.body[0].type === 'ReturnStatement'
        ? node.body.body[0].argument
        : null
      : node.body;
  if (body?.type !== 'ConditionalExpression') return false;
  const { test, consequent, alternate } = body;
  if (
    test.type !== 'BinaryExpression' ||
    !['===', '=='].includes(test.operator) ||
    consequent.type !== 'Identifier' ||
    consequent.name !== param ||
    !isFn(alternate) ||
    (alternate.body.type === 'BlockStatement' && alternate.body.body.length !== 0)
  )
    return false;
  const isTypeof = (x) =>
    x.type === 'UnaryExpression' && x.operator === 'typeof' && x.argument.name === param;
  const isFnLit = (x) => x.type === 'Literal' && x.value === 'function';
  return (isTypeof(test.left) && isFnLit(test.right)) || (isFnLit(test.left) && isTypeof(test.right));
}
function register(callback) {
  const env = scope(null, callback, [
    'groups',
    'scripts',
    'define',
    'helpers',
    'converter',
    'safe',
    'string',
    'changes',
    'runtime',
  ]);
  for (const s of callback.body.body)
    for (const d of s.declarations || []) {
      const init = d.init;
      if (role(init?.left || init, env) === 'runtime.P' || isFnFilter(init))
        env[d.id.name] = { role: 'filter' };
      else declare(env, d.id.name, init);
    }
  return env;
}
function moduleRef(init, group, ctx, links, scripts) {
  const target = init.callee;
  let id, alias;
  if (target.type === 'MemberExpression' && role(target.object, group) === 'scripts') {
    id = clean(field(target));
    const src = relative(ctx.name, id + '.wxs');
    alias = [...links.values()].find((m) => m.src === src)?.module;
    if (!alias) {
      alias = 'wxs' + links.size;
      while (links.has(alias)) alias += '_';
      links.set(alias, {
        module: alias,
        src,
        content: '<wxs' + raw('module', alias) + raw('src', src) + ' />\n',
      });
    }
  } else if (target.type === 'CallExpression' && role(target.callee, group) === 'define') {
    id = clean(text(target.arguments[0]));
    alias = id.split('#')[1];
    if (!alias) throw Error('Missing inline module name');
    if (!links.has(alias)) {
      let script = scripts.get(ctx.scope + id + '.wxs');
      if (script === undefined && ctx.source) {
        const body = target.arguments[1]?.body;
        if (body?.type === 'BlockStatement' && body.body.length) {
          const inner = body.body.find(
            (n) => n.type === 'FunctionDeclaration' && n.params.length === 3 && n.params[2].name === 'nv_module'
          );
          script = inner
            ? moduleBody(inner, ctx.source, id)
            : ctx.source.slice(body.body[0].start, body.body.at(-1).end);
        }
      }
      if (script === undefined) throw Error('Missing inline WXS ' + id);
      links.set(alias, {
        module: alias,
        script,
        content: '<wxs' + raw('module', alias) + '>\n' + script + '\n</wxs>\n',
      });
    }
  } else throw Error('Unknown module initializer');
  return { local: alias };
}
function restore({ node, env, name, scope: prefix, source }, links, scripts, warn) {
  if (node.type !== 'CallExpression' || !isFn(node.callee)) throw Error('Unknown group factory');
  const body = node.callee.body.body;
  const result = body?.find((s) => s.type === 'ReturnStatement')?.argument;
  const exports = result?.arguments?.[1]?.properties?.find((p) => key(p.key) === '_')?.value;
  if (!exports?.name) throw Error('Missing exported template table');
  const group = Object.create(env);
  const ctx = { name: name.slice(prefix.length), scope: prefix, source, warn, budget: 100000 };
  const deps = new Set(),
    templates = new Map();
  for (const s of body) {
    if (s.type === 'VariableDeclaration') {
      for (const d of s.declarations) {
        const init = d.init;
        if (isFn(init)) {
          walk(init, (n) => {
            if (n.type === 'MemberExpression' && role(n.object, env) === 'groups' && field(n))
              deps.add(field(n));
          });
          group[d.id.name] = { role: 'lookup' };
        } else if (init?.type === 'CallExpression') {
          group[d.id.name] = moduleRef(init, group, ctx, links, scripts);
        } else declare(group, d.id.name, init);
      }
    } else if (s.type === 'ExpressionStatement') {
      const { left, right } = s.expression;
      if (left?.object?.name !== exports.name || !isFn(right) || typeof field(left) !== 'string')
        throw Error('Unknown template definition');
      templates.set(field(left), right);
    } else if (!['ReturnStatement', 'EmptyStatement'].includes(s.type)) throw Error('Unknown template group');
  }
  if (!templates.size) throw Error('Missing template entry');
  const nodes = [];
  for (const [alias, fn] of templates) {
    const children = render(fn, group, ctx);
    if (alias) nodes.push(tag('template', raw('name', alias), children));
    else nodes.push(...children);
  }
  const imports = ctx.calls
    ? [...deps].map((dep) => tag('import', raw('src', relative(ctx.name, dep + '.wxml')), []))
    : [];
  const content = print(
    [...imports, ...nodes],
    0,
    nodes.some((n) => typeof n === 'string')
  );
  return { content: content ? content + '\n' : '', empty: nodes.length === 0 };
}
module.exports = { register, restore };
