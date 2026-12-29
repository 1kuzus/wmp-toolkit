'use strict';

const decoder = new TextDecoder('utf-8', { fatal: true });

// Reject unsafe names. Windows-only reserved names and chars are enforced on win32.
function canonical(name, platform = process.platform) {
  if (typeof name !== 'string' || name.startsWith('//') || name.includes('\\'))
    throw Error('invalid path');
  const file = name
    .replace(/^\//, '')
    .replace(/^(?:\.\/)+/, '')
    .normalize('NFC');
  const parts = file.split('/');
  const win32 = platform === 'win32';
  if (
    file.length > 2000 ||
    parts[0].toLowerCase() === '.wmpdec' ||
    parts.some(
      (s) =>
        !s ||
        s === '.' ||
        s === '..' ||
        /[\x00-\x1f:]/.test(s) ||
        (win32 &&
          (/[. ]$|[<>"|?*]/.test(s) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))) ||
        Buffer.byteLength(s) > 255
    )
  ) {
    throw Error('non-portable or unsafe path: ' + name.slice(0, 200));
  }
  return file;
}

function parseArchive(data, warn = () => {}) {
  if (data.length < 18 || data[0] !== 0xbe || data[13] !== 0xed) {
    throw Error('Expected an unencrypted wxapkg (BE … ED). No files written.');
  }
  const end = data.readUInt32BE(5) + 14;
  const count = data.readUInt32BE(14);
  if (end > data.length || end < 18 || count > (end - 18) / 13 || count > 500000)
    throw Error('Invalid index length/count');
  const files = new Map();
  let p = 18;
  for (let i = 0; i < count; ++i) {
    if (p + 4 > end) throw Error('Truncated entry');
    const n = data.readUInt32BE(p);
    p += 4;
    if (!n || p + n + 8 > end) throw Error('Invalid name length');
    const original = decoder.decode(data.subarray(p, p + n));
    p += n;
    const offset = data.readUInt32BE(p);
    const size = data.readUInt32BE(p + 4);
    p += 8;
    if (offset < end || offset + size > data.length) throw Error('Entry outside data area: ' + original);
    let name;
    try {
      name = canonical(original);
    } catch (e) {
      warn(e.message);
      continue;
    }
    const slice = data.subarray(offset, offset + size);
    if (files.has(name)) {
      if (!files.get(name).equals(slice)) warn('Duplicate archive path skipped: ' + name);
    } else files.set(name, slice);
  }
  if (p !== end) throw Error('Index size mismatch');
  if (end + data.readUInt32BE(9) !== data.length)
    warn('Header body size differs from physical length');
  return { count, files };
}

module.exports = { canonical, parseArchive };
