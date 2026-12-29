'use strict';

const acorn = require('acorn');
const { canonical } = require('./archive');
const { scopeOf, scoped } = require('./plugins');
const { literal } = require('./static');

const options = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true };

function logical(name, plugin) {
  let path = name.replace(/^plugin(?:-private)?:\/\//, '__plugin__/').replace(/^\//, '');
  if (plugin && !path.startsWith('__plugin__/')) path = '__plugin__/' + plugin + '/' + path;
  return path;
}

function mapped(name, plugin) {
  return canonical(logical(name, plugin));
}

// Stream tokens instead of constructing a single AST for a 60+ MB aggregate.
// Depth tracks template interpolation as well as ordinary blocks. Only inspect
// registrations outside a module body (bundled libraries have their own define).
function scan(source, file, onModule, onConfig, warn) {
  const input = acorn.tokenizer(source, options);
  const defaultPlugin = file.match(/^__plugin__\/([^/]+)\//)?.[1];
  let depth = 0;
  let currentModule = null;
  let pending = null;
  let config = null;
  let last = '';
  const scopes = [];
  const current = () => scopes.at(-1)?.id || defaultPlugin;
  try {
    for (;;) {
      const tok = input.getToken();
      const label = tok.type.label;
      if (label === 'eof') break;
      if (label === '{' || label === '${') {
        depth++;
        if (pending && pending.stage === 'body') {
          if (pending.plugin) scopes.push({ depth, id: pending.id });
          else currentModule = { name: pending.id, depth, from: tok.end };
          pending = null;
        }
      } else if (label === '}') {
        if (currentModule && currentModule.depth === depth) {
          const body = source
            .slice(currentModule.from, tok.start)
            .replace(/^ ?\t{3}"use strict";\t{3}(?:\r?\n|$)/, '')
            .trim();
          onModule(currentModule.name, body ? body + '\n' : '', current());
          currentModule = null;
        }
        if (scopes.at(-1)?.depth === depth) scopes.pop();
        depth--;
      } else if (!currentModule) {
        if (pending) {
          const p = pending;
          switch (p.stage) {
            case 'open':
              p.stage = label === '(' ? 'id' : null;
              break;
            case 'id':
              p.id = tok.value;
              p.stage = label === 'string' ? 'comma' : null;
              break;
            case 'comma':
              p.stage = label === ',' ? 'fn' : null;
              break;
            case 'fn':
              if (p.plugin) p.id = p.id.replace(/^plugin(?:-private)?:\/\//, '').split('/')[0];
              p.stage =
                label === 'function'
                  ? 'params'
                  : label === '('
                  ? 'arrow'
                  : label === 'name'
                  ? 'arrowName'
                  : null;
              p.level = label === '(' ? 1 : 0;
              break;
            case 'params':
            case 'arrow':
              if (label === '(') p.level++;
              if (label === ')' && --p.level === 0) p.stage = p.stage === 'arrow' ? 'arrowName' : 'body';
              break;
            case 'arrowName':
              p.stage = label === '=>' ? 'body' : null;
              break;
            default:
              p.stage = null;
          }
          if (!p.stage) pending = null;
        }
        if (
          !pending &&
          label === 'name' &&
          last !== '.' &&
          (tok.value === 'define' || tok.value === 'definePlugin')
        ) {
          pending = { stage: 'open', plugin: tok.value === 'definePlugin' };
        }
        if (label === 'name' && last === '.' && /^add\w+StaticConfig$/.test(tok.value)) {
          const fragment = source.slice(tok.start);
          try {
            const call = acorn.parseExpressionAt(fragment, 0, options);
            const [id, data] = call.arguments || [];
            if (typeof id?.value === 'string' && data?.type === 'ObjectExpression') {
              const key = id.value.endsWith('.json') ? id.value : id.value + '.json';
              onConfig(key, literal(data), current());
            }
          } catch {
            warn('Non-JSON component config: ' + file + ' @' + tok.start);
          }
        }
        if (label === 'name' && tok.value === '__wxAppCode__') config = { stage: 0 };
        else if (config) {
          if (config.stage === 0 && label === '[') config.stage++;
          else if (config.stage === 1 && label === 'string' && tok.value.endsWith('.json')) {
            config.name = tok.value;
            config.stage++;
          } else if (config.stage === 2 && label === ']') config.stage++;
          else if (config.stage === 3 && label === '=') {
            // The compiler emits object literals, including JS-only escapes.
            const { name } = config;
            config = null;
            try {
              const fragment = source.slice(tok.end);
              const expr = acorn.parseExpressionAt(fragment, 0, options);
              if (expr.type === 'ObjectExpression') onConfig(name, literal(expr), current());
            } catch {
              warn('Non-JSON assignment in ' + file + ': ' + name);
            }
          } else config = null;
        }
      }
      last = label;
    }
    if (currentModule || depth !== 0) {
      warn('Unbalanced script in ' + file);
      return false;
    }
    return true;
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    warn('Tokenizer stopped in ' + file + ': ' + e.message);
  }
}
const bundle =
  /(?:^|\/)(?:app-?service|game|subContext|workers?|appservice\.app|common\.app|plugin(?:-service)?|[^/]+\.appservice)\.js$/i;

function recoverServices(files, emit, warn) {
  const covered = [];
  const configs = [];
  const unpacked = new Set();
  const seen = new Map();
  let modules = 0;
  const scripts = [...files].filter(([name, b]) => {
    if (!name.endsWith('.js')) return false;
    if (bundle.test(name) || b.includes('define(') || b.includes('definePlugin(')) return true;
    // A view script may be the only source for a component configuration.
    return (
      b.includes('__wxAppCode__') ||
      b.includes('StaticConfig') ||
      (b.includes('define') && /\bdefine(?:Plugin)?\s*\(/.test(b.toString('utf8')))
    );
  });
  scripts.sort((a, b) => b[1].length - a[1].length);
  for (const [file, buf] of scripts) {
    if (
      covered.some(
        (b) =>
          b.buffer === buf.buffer &&
          b.byteOffset <= buf.byteOffset &&
          b.byteOffset + b.length >= buf.byteOffset + buf.length
      )
    )
      continue;
    const namespace = scopeOf(file);
    let hasModules = false;
    const complete = scan(
      buf.toString('utf8'),
      file,
      (id, body, plugin) => {
        hasModules = true;
        let name = logical(id, plugin);
        if (!name.endsWith('.js')) name += '.js';
        const dest = scoped(namespace, name);
        if (seen.get(dest) === body) return;
        if (!seen.has(dest)) seen.set(dest, body);
        emit(dest, body, 'module');
        modules++;
      },
      (id, value, plugin) => {
        try {
          configs.push({ key: scoped(namespace, mapped(id, plugin)), value });
        } catch (e) {
          warn(e.message);
        }
      },
      warn
    );
    if (hasModules) unpacked.add(file);
    if (complete) covered.push(buf);
  }
  return { configs, modules, unpacked };
}

module.exports = { recoverServices, scan, mapped };
