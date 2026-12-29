'use strict';

const { clean, literal, parse, walk } = require('../static');
const { scopeOf, scoped } = require('../plugins');
const restore = require('./expressions');
const render = require('./render');
const styles = require('./styles');
const compiled = require('./compiled');
const { restore: modern } = require('./modern');
const { recoverWxs } = require('./wxs');

// The compiler interns previous array elements (including nested paths,
// e.g. z[1][2]). Keep the original table separate from its rendered strings.
function operations(fn, warn) {
  const z = [];
  const vars = new Map([['z', z]]);
  walk(fn.body, (n) => {
    if (n.type === 'VariableDeclarator' && typeof n.init?.value === 'number') {
      vars.set(n.id.name, n.init.value);
    }
    if (n.type === 'CallExpression' && n.callee?.name === 'Z') {
      try {
        const op = literal(n.arguments[0], vars);
        // Debug builds push [marker, op, sourceLocation] and reference z[i][1].
        z.push(n.arguments.length > 1 ? ['11182016', op] : op);
      } catch (e) {
        warn(fn.id.name + ': ' + e.message);
        z.push(null);
      }
      return false;
    }
  });
  return z.map((arr, index) => {
    try {
      if (!arr) return undefined;
      return restore(arr[0] === '11182016' ? arr[1] : arr);
    } catch (e) {
      warn(fn.id.name + '[' + index + '] ' + e.message);
      return undefined;
    }
  });
}

function collectPools(source, warn) {
  const pools = new Map();
  // Parse one WCC table at a time. In a large package, the entire view
  // bundle can be tens of MB, while each function is normally a few KB.
  const starts = [...source.matchAll(/\bfunction\s+gz\$gwx\w*\s*\(\s*\)\s*\{/g)];
  if (!starts.length && source.includes('Z(')) {
    pools.set('default', operations({ body: parse(source), id: { name: 'z' } }, warn));
  }
  for (let i = 0; i < starts.length; i++) {
    const text = source.slice(starts[i].index, starts[i + 1]?.index);
    try {
      const fn = parse(text).body[0];
      pools.set(fn.id.name, operations(fn, warn));
    } catch (e) {
      warn('WXML table: ' + e.message);
    }
  }
  return pools;
}

// Empty output is evidence only when the registered renderer does nothing
// except initialize a known WCC table and return its untouched root argument.
function emptyRenderer(fn, pools) {
  if (fn?.type !== 'FunctionExpression' || fn.params[2]?.type !== 'Identifier') return false;
  const statements = fn.body.body;
  if (statements.length !== 2 || statements[0].kind !== 'var' || statements[0].declarations?.length !== 1)
    return false;
  const decl = statements[0].declarations[0];
  const init = decl.init;
  const last = statements[1];
  return (
    decl.id.name === 'z' &&
    init?.type === 'CallExpression' &&
    init.arguments.length === 0 &&
    init.callee.name?.startsWith('gz$gwx') &&
    pools.has(init.callee.name) &&
    last.type === 'ReturnStatement' &&
    last.argument?.name === fn.params[2].name
  );
}

function renderGroup(source, name, put, warn) {
  const prefix = name.match(/\$gwx_(wx[0-9a-f]{16})(?:_|$)/i)?.[1];
  const emit = (file, content, binding) => {
    const path = clean(file);
    const scopedPath =
      prefix && !path.startsWith('__plugin__/') ? '__plugin__/' + prefix + '/' + path : path;
    put(scopedPath, content, binding);
  };
  const start = source.search(/\bvar\s+(?:nv_require|x)\s*=/);
  if (start < 0) return;
  const pools = collectPools(source.slice(0, start), warn);
  const section = source.slice(start);
  const tree = parse(section);
  const funcs = new Map();
  const entries = new Map();
  const templates = new Map();
  recoverWxs(tree, section, emit, warn);
  let x = [];
  for (const stmt of tree.body) {
    for (const d of stmt.declarations || []) {
      if (d.id.name === 'x' && d.init?.type === 'ArrayExpression') x = literal(d.init);
      if (d.init?.type === 'FunctionExpression') funcs.set(d.id.name, d.init);
    }
    const { left, right } = stmt.expression || {};
    const entry = right?.type === 'LogicalExpression' && right.operator === '||' ? right.right : right;
    if (left?.object?.name === 'e_' && entry?.type === 'ObjectExpression') {
      const file = x[left.property.property?.value] || left.property.value;
      const value = entry.properties.find((p) => (p.key?.name || p.key?.value) === 'f')?.value;
      if (file && value) entries.set(file, value.type === 'Identifier' ? funcs.get(value.name) : value);
    } else if (left?.object?.object?.name === 'd_' && right?.type === 'FunctionExpression') {
      const key = left.object.property;
      const file = x[key.property?.value] || key.value;
      if (!file) continue;
      if (!templates.has(file)) templates.set(file, new Map());
      templates.get(file).set(left.property.value, right);
    }
  }
  for (const file of new Set([...entries.keys(), ...templates.keys()])) {
    try {
      const path = clean(file);
      if (!path.endsWith('.wxml')) continue;
      let output = '';
      const draw = (fn, template) => {
        try {
          output += render(fn, pools, x, template, section, (msg) =>
            warn(path + (template ? '#' + template : '') + ': ' + msg)
          );
        } catch (e) {
          warn(path + (template ? '#' + template : '') + ': ' + e.message);
        }
      };
      if (entries.get(file)) draw(entries.get(file));
      for (const [template, fn] of templates.get(file) || []) draw(fn, template);
      if (output || (!templates.has(file) && emptyRenderer(entries.get(file), pools))) {
        emit(path, output);
      }
    } catch (e) {
      warn(file + ': ' + e.message);
    }
  }
}

function views(code, put, warn) {
  const re = /\bvar\s+z\s*=\s*__WXML_GLOBAL__\.ops_set\.(\$gwx\w*)/g;
  const ending = /\bif\s*\(\s*path\s*&&\s*e_\s*\[\s*path\s*\]\s*\)/g;
  const starts = [...code.matchAll(re)];
  for (let i = 0; i < starts.length; i++) {
    const hit = starts[i];
    ending.lastIndex = hit.index + hit[0].length;
    const end = ending.exec(code);
    if (!end || end.index > (starts[i + 1]?.index ?? code.length)) {
      warn('Could not locate registration boundary ' + hit[1]);
      continue;
    }
    try {
      renderGroup(code.slice(hit.index, end.index), hit[1], put, warn);
    } catch (e) {
      warn(hit[1] + ': ' + e.message);
    }
  }
  if (!starts.length && code.includes('e_[x[')) warn('Unrecognized template registry');
}

// A compiled view can coexist with an older WXS registry. Keep its aliases
// and inline bodies without fabricating a WXML page. The XML text is escaped
// once, so an XML reader returns the WXS code unchanged.
function bindingsXml(modules, renderer) {
  const xml = (text) =>
    text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/\r/g, '&#13;');
  const rows = ['<bindings renderer="' + renderer + '">'];
  for (const { module: modName, src, script } of modules.values()) {
    const start = '  <wxs module="' + xml(modName) + '"';
    rows.push(src !== undefined ? start + ' src="' + xml(src) + '"/>' : start + '>' + xml(script) + '</wxs>');
  }
  return rows.join('\n') + '\n</bindings>\n';
}

module.exports = function recoverViews({ files, emit, warn = () => {}, onTemplate }) {
  const registry = new Map();
  const scripts = new Map();
  const primary = new Map();
  const seen = new Map();
  const fallbacks = new Map();
  const links = new Map();
  const defaults = new Map();
  const extended = new Set();
  const plugins = new Set();
  for (const [file, buffer] of files) {
    const ext = file.match(/^__extended__\/([^/]+)\//);
    if (ext) extended.add(ext[1]);
    const plug = file.match(/(?:^|\/)__plugin__\/([^/]+)\//);
    if (plug) plugins.add(plug[1]);
    if (/(?:^|\/)(page-frame\.html|page-frame\.js|app-wxss\.js|pageframe\.js)$/.test(file)) {
      const dir = file.slice(0, file.lastIndexOf('/') + 1);
      if (!primary.has(dir)) primary.set(dir, []);
      primary.get(dir).push(buffer);
    }
  }
  const normalizeScope = (s) => {
    const pm = s.match(/^__plugin__\/([^/]+)\//);
    return pm && extended.has(pm[1]) && !plugins.has(pm[1]) ? '__extended__/' + s.slice(11) : s;
  };
  const put = (scope, name, content, binding) => {
    if (!name || binding === true) {
      const targetScope = normalizeScope(name ? scopeOf(scoped(scope, name)) : scope);
      if (!defaults.has(targetScope)) defaults.set(targetScope, new Set());
      defaults.get(targetScope).add(content);
      return;
    }
    name = normalizeScope(scoped(scope, name));
    if (binding) {
      if (!links.has(name)) links.set(name, new Map());
      const modules = links.get(name);
      if ([...modules.values()].some((m) => m.content === content)) return;
      let key = binding.module;
      while (modules.has(key)) key += '#' + modules.size;
      modules.set(key, { ...binding, content });
      return;
    }
    if (!seen.has(name) || content.length > seen.get(name).length) seen.set(name, content);
  };
  for (const [file, buffer] of files) {
    if (
      !/(?:^|\/)(?:page-frame\.html|page-frame\.js|app-wxss\.js|pageframe\.js|webview\.app\.js|[^/]+\.webview\.js|[^/]+\.html)$/.test(
        file
      )
    )
      continue;
    const dir = file.slice(0, file.lastIndexOf('/') + 1);
    if (
      (file.endsWith('webview.app.js') || file.endsWith('.webview.js')) &&
      primary
        .get(dir)
        ?.some(
          (main) =>
            main.buffer === buffer.buffer &&
            main.byteOffset <= buffer.byteOffset &&
            main.byteOffset + main.length >= buffer.byteOffset + buffer.length
        )
    )
      continue;
    const code = buffer.toString('utf8');
    const report = (msg) => warn(file + ': ' + msg);
    const scope = scopeOf(file);
    const add = (name, data, binding) => put(scope, name, data, binding);
    if (code.includes('setCssToHead') || code.includes('__COMMON_STYLESHEETS')) styles(code, add, report);
    if (
      code.includes('e_[x[') ||
      code.includes('gz$gwx') ||
      (code.includes('nv_require') && code.includes('__WXML_GLOBAL__'))
    )
      views(code, add, report);
    if (code.includes('batchAddCompiled')) {
      compiled(
        code,
        (path, content) => {
          const name = scoped(scope, path);
          if (!fallbacks.has(name)) fallbacks.set(name, content);
        },
        report,
        (path, node, env, source) => {
          const name = scoped(scope, path);
          if (!registry.has(name)) registry.set(name, { name, scope: scopeOf(name), node, env, source });
        },
        (path, body) => scripts.set(scoped(scope, path), body),
        (id) => !extended.has(id) || plugins.has(id)
      );
    }
  }
  for (const [path, body] of scripts) {
    if (!path.includes('#') && !seen.has(path)) seen.set(path, body);
  }
  for (const [name, entry] of registry) {
    if (seen.has(name) || files.has(name)) {
      onTemplate?.(name, 'existing');
      continue;
    }
    const modules = new Map(links.get(name));
    try {
      const { content, empty } = modern(entry, modules, scripts, (msg) => warn(name + ': ' + msg));
      seen.set(name, content);
      if (modules.size) links.set(name, modules);
      onTemplate?.(name, empty ? 'empty' : 'restored');
    } catch (e) {
      warn(name + ': ' + e.message);
      onTemplate?.(name, 'compiled', e.message);
    }
  }
  for (const [name, content] of fallbacks) {
    if (seen.has(name)) continue;
    if (name.endsWith('.wxml.js')) {
      const target = name.slice(0, -3);
      if (seen.has(target) || files.has(target)) continue;
    } else if (name.endsWith('.wxs.js')) {
      const target = name.slice(0, -3);
      const hash = target.indexOf('#');
      if (hash >= 0) {
        const host = target.slice(0, hash) + '.wxml';
        if (seen.has(host) || files.has(host)) continue;
      } else if (seen.has(target) || files.has(target)) {
        continue;
      }
    }
    seen.set(name, content);
  }
  for (const [name, modules] of links) {
    if (!seen.has(name)) {
      const renderer = seen.has(name + '.js') ? 'compiled' : 'unresolved';
      seen.set(name + '.wxs.xml', bindingsXml(modules, renderer));
      if (renderer === 'unresolved') warn(name + ': saved WXS bindings without a known renderer');
      continue;
    }
    seen.set(name, seen.get(name) + [...modules.values()].map((item) => item.content).join(''));
  }
  for (const [scope, rules] of defaults) {
    const path = scope + 'app.wxss';
    const existing = seen.get(path) || '';
    const joined = [...rules].join('\n');
    const block = scope && !existing ? joined : '/* WCC global styles */\n' + joined + '\n';
    const imports = existing.match(/^(?:[ \t]*@import\s+[^;\n]+;[ \t]*\r?\n)+/)?.[0] || '';
    seen.set(path, imports + block + existing.slice(imports.length));
  }
  // Emit substantive views before empty ones. A case-insensitive target
  // can otherwise place a real 'app.wxss' behind an empty 'App.wxss'.
  for (const hasContent of [true, false]) {
    for (const [name, content] of seen) {
      if (Boolean(content.length) === hasContent) emit(name, content);
    }
  }
};
