// SPDX-License-Identifier: GPL-3.0-or-later
// Adapted 2026-12-13 from biggerstar/wedecode src/utils/get-z.ts,
// commit 13d08f86be07b56fcc2cef1d3333b9d806c038c6.
// Preserve shared op arrays, group equal-precedence operands, bound expansion.
'use strict';

function restoreSingle(ops, withScope = false, budget = { steps: 32000 }) {
  if (--budget.steps < 0) throw Error('Expression expansion limit');
  if (typeof ops == 'undefined') return '';
  function scope(value) {
    if (withScope) return value;
    if (value.startsWith('{') && value.endsWith('}')) return '{{(' + value + ')}}';
    if (value.startsWith('{') || value.endsWith('}')) return '{{ ' + value + ' }}';
    return '{{' + value + '}}';
  }
  function enBrace(value, type = '{') {
    if (
      value.startsWith('{') ||
      value.startsWith('[') ||
      value.startsWith('(') ||
      value.endsWith('}') ||
      value.endsWith(']') ||
      value.endsWith(')')
    ) {
      value = ' ' + value + ' ';
    }
    switch (type) {
      case '{':
        return '{' + value + '}';
      case '[':
        return '[' + value + ']';
      case '(':
        return '(' + value + ')';
      default:
        throw Error('Unknown brace type ' + type);
    }
  }
  function restoreNext(ops2, w = withScope) {
    return restoreSingle(ops2, w, budget);
  }
  function jsoToWxOn(obj) {
    if (--budget.steps < 0) throw Error('Literal expansion limit');
    let ans = '';
    if (typeof obj === 'undefined') {
      return 'undefined';
    } else if (obj === null) {
      return 'null';
    } else if (obj instanceof RegExp) {
      return obj.toString();
    } else if (obj instanceof Array) {
      for (let i = 0; i < obj.length; i++) ans += ',' + jsoToWxOn(obj[i]);
      return enBrace(ans.slice(1), '[');
    } else if (typeof obj == 'object') {
      for (let k in obj) ans += ',' + k + ':' + jsoToWxOn(obj[k]);
      return enBrace(ans.slice(1), '{');
    } else if (typeof obj == 'string') {
      return "'" + JSON.stringify(obj).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'") + "'";
    } else return JSON.stringify(obj);
  }
  let op = ops[0];
  if (!Array.isArray(op)) {
    switch (op) {
      case 3:
        return ops[1];
      case 1:
        const val = jsoToWxOn(ops[1]);
        return scope(val);
      case 11:
        let ans = '';
        for (const perOp of ops.slice(1)) {
          ans += restoreNext(perOp);
          if (ans.length > 1024 * 1024) throw Error('Expression length limit');
        }
        return ans;
    }
  } else {
    let ans = '';
    switch (op[0]) {
      case 2: {
        let getPrior = function (op2, len) {
            const priorList = {
              '?:': 4,
              '&&': 6,
              '||': 5,
              '+': 13,
              '*': 14,
              '/': 14,
              '%': 14,
              '|': 7,
              '^': 8,
              '&': 9,
              '!': 16,
              '~': 16,
              '===': 10,
              '==': 10,
              '!=': 10,
              '!==': 10,
              '>=': 11,
              '<=': 11,
              '>': 11,
              '<': 11,
              '<<': 12,
              '>>': 12,
              '-': len === 3 ? 13 : 16,
            };
            return Object.hasOwn(priorList, op2) ? priorList[op2] : 0;
          },
          getOp = function (i) {
            let ret = restoreNext(ops[i], true);
            if (ops[i] instanceof Object && typeof ops[i][0] == 'object' && ops[i][0][0] === 2) {
              const outer = getPrior(op[1], ops.length);
              const inner = getPrior(ops[i][0][1], ops[i].length);
              if (outer > inner || (outer === inner && (i === 2 || op[1] === '?:')))
                ret = enBrace(ret, '(');
            }
            return ret;
          };
        switch (op[1]) {
          case '?:':
            ans = getOp(1) + '?' + getOp(2) + ':' + getOp(3);
            break;
          case '!':
          case '~':
            ans = op[1] + getOp(1);
            break;
          case '-':
            if (ops.length !== 3) {
              ans = op[1] + getOp(1);
              break;
            }
          default:
            ans = getOp(1) + op[1] + getOp(2);
        }
        break;
      }
      case 4:
        ans = restoreNext(ops[1], true);
        break;
      case 5: {
        switch (ops.length) {
          case 2:
            ans = enBrace(restoreNext(ops[1], true), '[');
            break;
          case 1:
            ans = '[]';
            break;
          default: {
            let a = restoreNext(ops[1], true);
            if (a.startsWith('[') && a.endsWith(']')) {
              if (a !== '[]') {
                ans = enBrace(a.slice(1, -1).trim() + ',' + restoreNext(ops[2], true), '[');
              } else {
                ans = enBrace(restoreNext(ops[2], true), '[');
              }
            } else {
              ans = enBrace('...' + a + ',' + restoreNext(ops[2], true), '[');
            }
          }
        }
        break;
      }
      case 6: {
        // Opcode 3 is a fixed key, even if it looks like a variable.
        const key = ops[2];
        ans = restoreNext(ops[1], true);
        if (key[0] === 3 && typeof key[1] === 'string') {
          ans += /^[A-Za-z_]\w*$/.test(key[1]) ? '.' + key[1] : '[' + jsoToWxOn(key[1]) + ']';
        } else ans += enBrace(restoreNext(key, true), '[');
        break;
      }
      case 7: {
        switch (ops[1][0]) {
          case 11:
            ans = restoreNext(ops[1], true);
            break;
          case 3:
            ans = ops[1][1];
            break;
          default:
            throw Error('Unknown type to get value');
        }
        break;
      }
      case 8:
        ans = enBrace(ops[1] + ':' + restoreNext(ops[2], true), '{');
        break;
      case 9: {
        let type = function (x) {
          if (x.startsWith('...')) return 1;
          if (x.startsWith('{') && x.endsWith('}')) return 0;
          return 2;
        };
        let a = restoreNext(ops[1], true);
        let b = restoreNext(ops[2], true);
        let xa = type(a),
          xb = type(b);
        if (xa == 2 || xb == 2) throw Error('Unknown object merge');
        else {
          if (!xa) a = a.slice(1, -1).trim();
          if (!xb) b = b.slice(1, -1).trim();
          ans = enBrace(a + ',' + b, '{');
        }
        break;
      }
      case 10:
        ans = (withScope ? '...' : '') + restoreNext(ops[1], true);
        break;
      case 12: {
        let arr = restoreNext(ops[2], true);
        if (arr.startsWith('[') && arr.endsWith(']'))
          ans = restoreNext(ops[1], true) + enBrace(arr.slice(1, -1).trim(), '(');
        else ans = restoreNext(ops[1], true) + '.apply' + enBrace('null,' + arr, '(');
        break;
      }
      default:
        throw Error('Unsupported expression operation ' + op[0]);
    }
    if (ans.length > 1024 * 1024) throw Error('Expression length limit');
    return scope(ans);
  }
}

// A table slot can feed both a normal attribute and a template invocation.
// Keep the two spellings only for a top-level spread. Nested spreads are
// already part of their containing object and must stay in place.
module.exports = function binding(ops) {
  if (ops[0]?.[0] !== 10) return restoreSingle(ops);
  const value = restoreSingle(ops[1], true);
  const operand = value.endsWith('}') || ops[1]?.[0]?.[0] === 2 ? '(' + value + ')' : value;
  const wrapped =
    value.startsWith('{') && value.endsWith('}')
      ? '{{(' + value + ')}}'
      : value.startsWith('{') || value.endsWith('}')
      ? '{{ ' + value + ' }}'
      : '{{' + value + '}}';
  return { value: wrapped, data: '{{...' + operand + '}}' };
};
