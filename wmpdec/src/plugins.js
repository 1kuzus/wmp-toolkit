'use strict';

const { canonical } = require('./archive');

// A shared registration names a provider, while the archive may put its
// resources and window settings under <subpackage>/__plugin__/<provider>/.
const plugin = /^(.*\/)?(__plugin__\/[^/]+\/)/;

// Registrations inside a physical plugin bundle already have a known root.
function scopeOf(file) {
  return file.match(/^__extended__\/[^/]+\//)?.[0] || file.match(plugin)?.[0] || '';
}

function scoped(scope, name) {
  if (!scope || name.startsWith(scope)) return name;
  const alias = '__plugin__/' + scope.split('/').at(-2) + '/';
  return scope + (name.startsWith(alias) ? name.slice(alias.length) : name);
}

function pluginLayout(files, ...manifests) {
  const roots = new Map();
  const pinned = new Set();
  function collect(name, fixed = false) {
    if (typeof name !== 'string' || !name.includes('__plugin__/')) return;
    const hit = plugin.exec(name.replace(/^\//, ''));
    if (!hit) return;
    const [, prefix = '', id] = hit;
    try {
      canonical(hit[0] + 'plugin.json');
    } catch {
      return;
    }
    if (!roots.has(id)) roots.set(id, new Set());
    roots.get(id).add(prefix);
    if (fixed) pinned.add(id);
  }
  for (const key of files.keys()) collect(key);
  for (const cfg of manifests) {
    if (!cfg) continue;
    for (const name of Object.keys(cfg.page || {})) collect(name);
    if (Array.isArray(cfg.pages)) for (const name of cfg.pages) collect(name);
    const groups = cfg.subPackages || cfg.subpackages;
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (typeof group?.root !== 'string' || !Array.isArray(group.pages)) continue;
      for (const p of group.pages) {
        if (typeof p === 'string') collect(group.root.replace(/\/$/, '') + '/' + p, true);
      }
    }
  }

  // Keep distinct physical mounts separate. Only shared registrations are
  // projected onto those roots. An explicit subPackages.pages stays relative.
  function route(name) {
    if (typeof name !== 'string' || !name.includes('/__plugin__/')) return name;
    const slash = name.startsWith('/') ? '/' : '';
    const raw = name.slice(slash.length);
    const hit = plugin.exec(raw);
    const dirs = hit && roots.get(hit[2]);
    return dirs?.size === 1 && dirs.has(hit[1]) && !pinned.has(hit[2])
      ? slash + raw.slice(hit[1].length)
      : name;
  }
  function targets(name) {
    if (name.startsWith('__plugin__/')) {
      const id = name.match(plugin)?.[2];
      const dirs = roots.get(id);
      if (dirs && (dirs.size > 1 || pinned.has(id))) return [...dirs].map((dir) => dir + name);
    }
    return [route(name)];
  }
  for (const [key, data] of files) {
    const dest = route(key);
    if (dest !== key) {
      files.set(dest, data);
      files.delete(key);
    }
  }
  return { route, targets };
}

module.exports = { pluginLayout, scopeOf, scoped };
