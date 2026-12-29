'use strict';

const { isDeepStrictEqual } = require('node:util');
const { scopeOf, scoped } = require('./plugins');
const { mapped } = require('./service');

const endHtml = (s) => s.replace(/\.html$/, '');
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const readJSON = (buf) => JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''));

// Component maps often span the physical file, the route's window and the
// component registry. A list is a single value (especially app.pages).
function merge(low, high) {
  if (!object(low) || !object(high)) return high;
  const result = Object.assign(Object.create(null), low);
  for (const [key, value] of Object.entries(high)) result[key] = merge(low[key], value);
  return result;
}

function same(a, b) {
  if (!object(a) || !object(b)) return isDeepStrictEqual(a, b);
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  );
}

function readManifests(files, warn) {
  function read(name) {
    if (!files.has(name)) return;
    try {
      return readJSON(files.get(name));
    } catch (e) {
      warn('Invalid ' + name + ': ' + e.message);
    }
  }
  return { config: read('app-config.json'), app: read('app.json') };
}

function mapValues(map, convert) {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, convert(v)]));
}

function pluginPages(file, pages) {
  const root = scopeOf(file);
  if (!root.includes('__plugin__/')) return pages;
  const alias = root.slice(root.indexOf('__plugin__/'));
  return mapValues(pages, (path) => {
    if (typeof path !== 'string') return path;
    if (path.startsWith(root)) return path.slice(root.length);
    return path.startsWith(alias) ? path.slice(alias.length) : path;
  });
}

function appRoutes(app, route) {
  if (Array.isArray(app.pages)) app.pages = app.pages.map(route);
  if (app.entryPagePath) app.entryPagePath = route(app.entryPagePath);
  if (Array.isArray(app.tabBar?.list)) {
    app.tabBar.list = app.tabBar.list.map((o) =>
      o?.pagePath ? { ...o, pagePath: route(o.pagePath) } : o
    );
  }
  if (object(app.preloadRule)) {
    app.preloadRule = Object.fromEntries(Object.entries(app.preloadRule).map(([k, v]) => [route(k), v]));
  }
  if (object(app.plugins)) {
    const subDeclared = new Set();
    for (const group of app.subPackages || app.subpackages || []) {
      if (object(group?.plugins)) {
        for (const alias of Object.keys(group.plugins)) subDeclared.add(alias);
      }
    }
    const cleaned = Object.create(null);
    for (const [alias, entry] of Object.entries(app.plugins)) {
      if (subDeclared.has(alias)) continue;
      if (object(entry) && entry.subpackage === '__APP__') {
        const { subpackage, ...rest } = entry;
        cleaned[alias] = rest;
      } else cleaned[alias] = entry;
    }
    if (Object.keys(cleaned).length) app.plugins = cleaned;
    else delete app.plugins;
  }
}

function prepare(files, { config, app }, configs, layout, emit, warn) {
  const hasAppService = [...files.keys()].some((k) =>
    /(?:^|\/)(?:app-service|appservice\.app|page-frame)\.(?:js|html)$/.test(k)
  );
  const isGame =
    !hasAppService && [...files.keys()].some((k) => k === 'game.js' || k.endsWith('/game.js'));
  const configName = isGame ? 'game.json' : 'app.json';
  let manifest;
  const pages = new Map();
  if (config?.page && !isGame) {
    for (const [id, opts] of Object.entries(config.page)) {
      try {
        const key = layout.route(mapped(endHtml(id) + '.json'));
        pages.set(key, merge(pages.get(key), opts?.window ?? opts));
      } catch (e) {
        warn(e.message);
      }
    }
  }
  if (config && !isGame) {
    const { global, page, entryPagePath, ...other } = config;
    manifest = { ...global, ...other };
    if (typeof entryPagePath === 'string') manifest.entryPagePath = endHtml(entryPagePath);
    if (Array.isArray(manifest.tabBar?.list)) {
      manifest.tabBar = {
        ...manifest.tabBar,
        list: manifest.tabBar.list.map((o) =>
          typeof o?.pagePath === 'string' ? { ...o, pagePath: endHtml(o.pagePath) } : o
        ),
      };
    }
  } else manifest = object(config) ? { ...config } : config;
  if (manifest) pages.set(configName, manifest);
  else if (object(app) && !isGame) pages.set('app.json', {});
  for (const key of files.keys()) {
    if (key.endsWith('/plugin.json') && key.includes('__plugin__/')) {
      pages.set(key, {});
      try {
        const physical = readJSON(files.get(key));
        if (object(physical?.page)) {
          const root = scopeOf(key);
          for (const [id, opts] of Object.entries(physical.page)) {
            try {
              const target = layout.route(scoped(root, mapped(endHtml(id) + '.json')));
              const base = opts?.window ?? opts;
              pages.set(target, pages.has(target) ? merge(base, pages.get(target)) : base);
            } catch (e) {
              warn(e.message);
            }
          }
        }
      } catch {}
    }
  }
  for (const { key, value } of configs) {
    for (const name of layout.targets(key)) pages.set(name, merge(pages.get(name), value));
  }
  for (const [key, value] of pages) {
    if (!object(value)) continue;
    let combined = value;
    let physical;
    if (files.has(key)) {
      try {
        physical = key === 'app.json' ? app : readJSON(files.get(key));
        if (!object(physical)) continue;
        // Plugin page declarations in the static registry are relative to
        // the provider root. A physical plugin.json can use mounted paths.
        combined = key.endsWith('/plugin.json') ? merge(physical, value) : merge(value, physical);
      } catch {
        warn('Unavailable physical configuration: ' + key);
      }
    }
    if (key === 'app.json') appRoutes(combined, layout.route);
    if (key.endsWith('/plugin.json')) {
      if (object(combined.pages)) combined.pages = pluginPages(key, combined.pages);
      delete combined.page;
    }
    if (object(combined.usingComponents)) {
      combined.usingComponents = mapValues(combined.usingComponents, layout.route);
    }
    if (same(combined, physical)) continue;
    emit(key, JSON.stringify(combined, null, 2) + '\n', 'config');
    files.delete(key); // The merged JSON replaces the ordinary archive entry.
  }
  return isGame ? 'game' : config ? 'app' : 'partial';
}

module.exports = { readManifests, prepare };
