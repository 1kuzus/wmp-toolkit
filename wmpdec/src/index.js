'use strict';

const fs = require('node:fs');
const { parseArchive } = require('./archive');
const { recoverServices } = require('./service');
const { readManifests, prepare } = require('./config');
const { pluginLayout } = require('./plugins');
const { publish, project } = require('./output');

const compiledEntry =
  /^(?:app-config\.json|(?:.+\/)?(?:(?:page-frame|pageframe|app-wxss|webview\.app|view\.app|appservice\.app|common\.app|chunk_.*)\.(?:html|js)|[^/]+\.(?:appservice|webview)\.js|[^/]+\.(?:fpiib|fpcssb)))$/;

function compiled(name, buf, unpacked, files) {
  if (
    compiledEntry.test(name) ||
    unpacked?.has(name) ||
    (name.endsWith('.html') && (buf.includes('setCssToHead') || buf.includes('__wxAppCode__')))
  ) {
    return true;
  }
  if (name.endsWith('.common.js')) {
    const stem = name.slice(0, -10);
    return files?.has(stem + '.appservice.js') || files?.has(stem + '.webview.js');
  }
  return false;
}

function unpack(input, target, options = {}) {
  let warnings = 0;
  function warn(message) {
    warnings++;
    options.onWarning?.(message);
  }
  const { count, files } = parseArchive(fs.readFileSync(input), warn);
  return publish(target, (stage) => {
    const output = project(stage, options.format, warn);
    const manifests = readManifests(files, warn);
    const layout = pluginLayout(files, manifests.config, manifests.app);
    const emit = (id, data, kind) => {
      for (const name of layout.targets(id)) output.emit(name, data, kind);
    };
    const { configs, modules, unpacked } = recoverServices(files, emit, warn);
    const type = prepare(files, manifests, configs, layout, output.emit, warn);
    for (const [name, buf] of files) {
      if (!compiled(name, buf, unpacked, files)) output.emit(name, buf);
    }
    if (options.views !== false) require('./view')({ files, emit, warn, onTemplate: options.onTemplate });
    return { type, entries: count, modules, outputs: output.count, warnings };
  });
}

module.exports = { unpack, parseArchive };
