'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const acorn = require('acorn');
const recoverViews = require('../src/view');

function run(source, file = 'page-frame.html') {
  const files = new Map([[file, Buffer.from(source)]]);
  const warnings = [];
  const output = new Map();
  recoverViews({
    files,
    emit(path, text) {
      assert.equal(arguments.length, 2);
      assert.equal(output.has(path), false);
      output.set(path, text);
    },
    warn: (warning) => warnings.push(warning),
  });
  return { output, warnings };
}

test('classic template, shared list references and plugin scope', () => {
  const { output, warnings } = run(`
    var z=__WXML_GLOBAL__.ops_set.$gwx_wx0123456789abcdef || [];
    function gz$gwx_1(){
      (function(z){var a=11;
        Z([3,'view-root']);Z([a,[3,'Hello '],[[7],[3,'name']]]);Z(z[1]);
      })(z)
    }
    var x=['./p.wxml'];d_[x[0]]={};
    var m0=function(e,s,r,gg){
      var z=gz$gwx_1();
      var b=_n('view'); _rz(z,b,'class',0,e,s,gg);
      var c=_oz(z,1,e,s,gg);_(b,c);
      var d=_oz(z,2,e,s,gg);_(b,d);
      _(r,b);return r
    };
    e_[x[0]]={f:m0};
    if(path&&e_[path]){}
  `);
  assert.deepEqual(warnings, []);
  assert.equal(
    output.get('__plugin__/wx0123456789abcdef/p.wxml'),
    '<view class="view-root">Hello {{name}}Hello {{name}}</view>\n'
  );
});

test('debug operation table, named template and inline WXS identifiers', () => {
  const { output, warnings } = run(`
    var z=__WXML_GLOBAL__.ops_set.$gwx || [];
    function gz$gwx_1(){Z([3,'abc'],['p.wxml',1,2]);Z(z[0][1],['p.wxml',1,3])}
    var nv_require=function(){var nnm={"m_./p.wxml:tool":np_0};return function(){}}();
    f_['./p.wxml']['tool']=nv_require("m_./p.wxml:tool");
    function np_0(){var nv_module={nv_exports:{}};nv_module.nv_exports="nv_constant";return nv_module.nv_exports}
    var x=['./p.wxml'];d_[x[0]]={};
    d_[x[0]]["title"]=function(e,s,r,gg){
      var z=gz$gwx_1();try{var b=_oz(z,1,e,s,gg);_(r,b)}catch(err){throw err}return r
    };
    if(path&&e_[path]){}
  `);
  assert.deepEqual(warnings, []);
  assert.match(output.get('p.wxml'), /<template name="title">abc<\/template>/);
  assert.match(output.get('p.wxml'), /module.exports="nv_constant";/);
});

test('modern template registry split into syntactically valid compiled fragments only', () => {
  const { output, warnings } = run(`
    __wxCodeSpace__.batchAddCompiledTemplate(function(G,R){const shared = G;return {
      'a':(()=>{throw Error('never run')})(),
      'b':(()=>{return shared})()
    }});
  `);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /a\.wxml:/);
  assert.match(warnings[1], /b\.wxml:/);
  assert.deepEqual([...output.keys()], ['a.wxml.js', 'b.wxml.js']);
  assert.match(output.get('b.wxml.js'), /const shared = G/);
  assert.doesNotMatch(output.get('b.wxml.js'), /never run/);
  for (const text of output.values()) acorn.parse(text, { ecmaVersion: 'latest' });
});

test('only a proven empty registered renderer yields a zero-byte WXML file', () => {
  const { output, warnings } = run(`
    var z=__WXML_GLOBAL__.ops_set.$gwx_XC_0 || [];
    function gz$gwx_XC_0_1(){return []}
    var x=['./empty.wxml','./unknown.wxml','./unregistered.wxml','./missing.wxml'];
    var m0=function(e,s,r,gg){var z=gz$gwx_XC_0_1();return r};
    var m1=function(e,s,r,gg){var b=_unknown();return r};
    var m2=function(e,s,r,gg){var z=gz$gwx_XC_0_1();return r};
    var m3=function(e,s,r,gg){var z=gz$gwx_missing();return r};
    e_[x[0]]={f:m0};
    e_[x[1]]={f:m1};
    e_[x[3]]={f:m3};
    if(path&&e_[path]){}
  `);
  assert.deepEqual([...output], [['empty.wxml', '']]);
  assert.match(warnings[0], /unknown.wxml/);
});

test('WXS bindings join renderers across WCC groups and files without crossing scopes', () => {
  const links = (tool) => `
    var z=__WXML_GLOBAL__.ops_set.$gwx || [];
    var nv_require=function(){var nnm={"m_./pages/p.wxml:tool":np_0};return function(){}}();
    f_['./pages/p.wxml']['tool']=nv_require("m_./pages/p.wxml:tool");
    f_['./pages/p.wxml']['xs']=f_['./utils.wxs']||nv_require("p_./utils.wxs");
    function np_0(){var nv_module={nv_exports:{}};nv_module.nv_exports=${tool};return nv_module.nv_exports}
    var x=[];
    if(path&&e_[path]){}
  `;
  const page = `
    var z=__WXML_GLOBAL__.ops_set.$gwx_XC_1 || [];
    function gz$gwx_XC_1_1(){Z([3,'item'])}
    var x=['./pages/p.wxml'];
    var m0=function(e,s,r,gg){
      var z=gz$gwx_XC_1_1();
      var p=_n('view');_rz(z,p,'class',0,e,s,gg);_(r,p);return r
    };e_[x[0]]={f:m0};
    if(path&&e_[path]){}
  `;
  const prefix = '__extended__/wx0123456789abcdef/';
  const files = new Map([
    ['page-frame.html', Buffer.from(links(10) + page)],
    ['extra.webview.js', Buffer.from(links(10))],
    [prefix + 'pageframe.js', Buffer.from(page)],
    [prefix + 'webview.app.js', Buffer.from(links(20))],
  ]);
  const output = new Map();
  recoverViews({ files, emit: (name, text) => output.set(name, text), warn: assert.fail });
  for (const [scope, value] of [
    ['', 10],
    [prefix, 20],
  ]) {
    const text = output.get(scope + 'pages/p.wxml');
    assert.match(text, /<view class="item"><\/view>/);
    assert.equal(text.match(/<wxs /g).length, 2);
    assert.ok(text.includes('module.exports=' + value + ';'));
    assert.ok(text.includes('<wxs module="xs" src="../utils.wxs"/>'));
  }
});

test('hybrid and renderer-less WXS registrations keep aliases without inventing WXML', () => {
  const { output, warnings } = run(`
    var z=__WXML_GLOBAL__.ops_set.$gwx || [];
    var nv_require=function(){var nnm={"m_./unknown.wxml:helper":np_0};return function(){}}();
    f_['./unknown.wxml']['helper']=nv_require("m_./unknown.wxml:helper");
    f_['./pages/p.wxml']['drag']=nv_require("p_./core/A&B.wxs");
    function np_0(){var nv_module={nv_exports:{}};nv_module.nv_exports=1<2&&'a&b';return nv_module.nv_exports}
    var x=[];if(path&&e_[path]){}
    __wxCodeSpace__.batchAddCompiledTemplate(function(G,R){return {'pages/p':()=>R["core/A&B"]()}});
  `);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /pages\/p\.wxml: Unknown group/);
  assert.match(warnings[1], /unknown\.wxml.*without a known renderer/);
  assert.equal(output.has('pages/p.wxml'), false);
  assert.equal(output.has('unknown.wxml'), false);
  assert.match(output.get('pages/p.wxml.js'), /R\["core\/A&B"\]/);
  assert.equal(
    output.get('pages/p.wxml.wxs.xml'),
    '<bindings renderer="compiled">\n  <wxs module="drag" src="../core/A&amp;B.wxs"/>\n</bindings>\n'
  );
  assert.equal(
    output.get('unknown.wxml.wxs.xml'),
    '<bindings renderer="unresolved">\n  <wxs module="helper">module.exports=1&lt;2&amp;&amp;\'a&amp;b\';</wxs>\n</bindings>\n'
  );
});

test('multiple WXS tags reusing the same module name on one page are all preserved in order', () => {
  const { output, warnings } = run(`
    var z=__WXML_GLOBAL__.ops_set.$gwx || [];
    function gz$gwx_1(){Z([3,'ok'])}
    var nv_require=function(){var nnm={"m_./pages/p.wxml:wxs":np_0};return function(){}}();
    f_['./pages/p.wxml']={};
    f_['./pages/p.wxml']['wxs']=f_['./wxs/a.wxs']||nv_require("p_./wxs/a.wxs");
    f_['./pages/p.wxml']['wxs']=nv_require("m_./pages/p.wxml:wxs");
    function np_0(){var nv_module={nv_exports:{}};function nv_pick(nv_x){return nv_x}nv_module.nv_exports={nv_pick:nv_pick};return nv_module.nv_exports}
    var x=['./pages/p.wxml'];
    e_[x[0]]={f:function(e,s,r,gg){var z=gz$gwx_1();var a=_n('text');var b=_oz(z,0,e,s,gg);_(a,b);_(r,a);return r}};
    if(path&&e_[path]){}
  `);
  assert.deepEqual(warnings, []);
  const wxml = output.get('pages/p.wxml');
  assert.match(wxml, /<wxs module="wxs" src="\.\.\/wxs\/a\.wxs"\/>\n<wxs module="wxs">\nfunction pick/);
});

test('damaged WCC expression slots degrade to warnings without dropping valid WXML output', () => {
  const { output, warnings } = run(`
    var z=__WXML_GLOBAL__.ops_set.$gwx || [];
    function gz$gwx_1(){
      Z([3,'header']);
      Z(brokenSlot());
      Z([3,'footer']);
    }
    var x=['./pages/partial.wxml'];
    var m0=function(e,s,r,gg){
      var z=gz$gwx_1();
      var a=_n('view');_rz(z,a,'class',0,e,s,gg);
      var b=_oz(z,1,e,s,gg);_(a,b);
      var c=_oz(z,2,e,s,gg);_(a,c);
      _(r,a);return r
    };
    e_[x[0]]={f:m0};
    if(path&&e_[path]){}
  `);
  assert.equal(output.get('pages/partial.wxml'), '<view class="header">footer</view>\n');
  assert.ok(warnings.some((w) => w.includes('gz$gwx_1:')));
  assert.ok(warnings.some((w) => w.includes('pages/partial.wxml: Missing expression 1')));
});

test('classic WCC rawAttr restores model:* two-way bindings and removes duplicated one-way props', () => {
  const { output, warnings } = run(`
    var z=__WXML_GLOBAL__.ops_set.$gwx || [];
    function gz$gwx_1(){
      Z([3,'input-cls']);
      Z([[7],[3,'phone']]);
      Z([[7],[3,'activeTab']]);
    }
    var x=['./pages/form.wxml'];
    var m0=function(e,s,r,gg){
      var z=gz$gwx_1();
      var a=_mz(z,'input',['class',0,'value',1],[],e,s,gg);
      a.rawAttr={"model:value":"{{phone}}"};
      _(r,a);
      var b=_mz(z,'tabs',['activeTab',2],[],e,s,gg);
      b.rawAttr={"model:active-tab":"{{ activeTab }}"};
      _(r,b);
      return r
    };
    e_[x[0]]={f:m0};
    if(path&&e_[path]){}
  `);
  assert.deepEqual(warnings, []);
  const wxml = output.get('pages/form.wxml');
  assert.match(wxml, /<input class="input-cls" model:value="\{\{phone\}\}"><\/input>/);
  assert.match(wxml, /<tabs model:active-tab="\{\{ activeTab \}\}"><\/tabs>/);
  assert.doesNotMatch(wxml, /\s(?:value|activeTab)=/);
});

test('styles preserve rpx spacing operators inside calc() and keep negative values outside', () => {
  const source = `
    setCssToHead([
      ".a{width:calc(100% ", [0, +40], ");height:calc(100% ", [0, -20], ");margin-top:", [0, -16], ";padding:", [0, 12], ";}"
    ], undefined, { path: "./pages/calc.wxss" });
  `;
  const { output, warnings } = run(source);
  assert.deepEqual(warnings, []);
  assert.equal(
    output.get('pages/calc.wxss'),
    '.a{width:calc(100% + 40rpx);height:calc(100% - 20rpx);margin-top:-16rpx;padding:12rpx;}'
  );
});

test('cli rejects mutually exclusive --no-format and --format-all flags', () => {
  const { spawnSync } = require('node:child_process');
  const cliPath = require('node:path').join(__dirname, '..', 'cli.js');
  for (const args of [
    ['a.wxapkg', '--no-format', '--format-all'],
    ['a.wxapkg', '--format-all', '--no-format'],
  ]) {
    const res = spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /\[--no-format \| --format-all\]/);
  }
});
