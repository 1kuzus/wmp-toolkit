'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { canonical } = require('./archive');
const { format } = require('./format');

const UNSAFE_MODULE_PATH = process.platform === 'win32' ? /[\x00-\x1f<>:"|?*]/ : /[\x00-\x1f:]/;
const ENCODE_MODULE_PATH = process.platform === 'win32' ? /[%\x00-\x1f<>:"|?*]/g : /[%\x00-\x1f:]/g;

function publish(target, build) {
  target = path.resolve(target);
  if (fs.existsSync(target) && (fs.lstatSync(target).isSymbolicLink() || fs.readdirSync(target).length))
    throw Error('Choose a new or empty output directory: ' + target);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.unpack-'));
  try {
    const report = build(stage);
    if (fs.existsSync(target)) fs.rmdirSync(target);
    fs.renameSync(stage, target);
    return report;
  } catch (e) {
    fs.rmSync(stage, { force: true, recursive: true });
    throw e;
  }
}

// Keep the first output at a path. Never overwrite another project file.
function project(stage, mode, warn) {
  let outputs = 0;
  const cache = new Map();
  function emit(id, content, kind) {
    let name = id;
    if (kind === 'module' && UNSAFE_MODULE_PATH.test(id)) {
      name = id.replace(
        ENCODE_MODULE_PATH,
        (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')
      );
      warn('Encoded module path: ' + name);
    }
    try {
      name = canonical(name);
    } catch (e) {
      warn(e.message);
      return;
    }
    const file = path.join(stage, name);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, format(name, content, mode, cache), { flag: 'wx' });
      outputs++;
    } catch (e) {
      if (!['EEXIST', 'ENOTDIR', 'EISDIR', 'ENAMETOOLONG'].includes(e.code)) throw e;
      warn('Skipped conflicting path: ' + name);
    }
  }
  return { emit, get count() { return outputs; } };
}

module.exports = { publish, project };
