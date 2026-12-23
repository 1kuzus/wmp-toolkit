// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const recover = require('../src/view');

// Build source strings for the public view entry point. The fixture callbacks
// are never evaluated, and intentionally use non-WCC names and nested scopes.
function register(entries) {
  return `__wxCodeSpace__.batchAddCompiledTemplate(function(
    groups, scripts, define, helpers, convert, safe, string, changed, runtime={}
  ) {return {${Object.entries(entries)
    .map(
      ([name, body]) =>
        JSON.stringify(name) +
        ': (()=>{var table={};' +
        body +
        'return Object.assign(function(key){return table[key]}, {_:table})})()'
    )
    .join(',')}}});`;
}
function render(children, setup = '', alias = '') {
  return `table[${JSON.stringify(alias)}]=(api,mount,data,updates,bindings)=>{
    ${setup}
    const tree=(create,write,element,branch,each,slot,group)=>{${children}};
    return {B:bindings,C:tree}
  };`;
}
function run(source, entries = {}) {
  const files = new Map(
    Object.entries({ 'page-frame.html': source, ...entries }).map(([name, code]) => [name, Buffer.from(code)])
  );
  const out = new Map(),
    states = new Map(),
    warnings = [];
  recover({
    files,
    emit(name, text) {
      assert(!out.has(name), 'duplicate output ' + name);
      out.set(name, text);
    },
    warn: (msg) => warnings.push(msg),
    onTemplate(name, state, error) {
      assert(!states.has(name), 'duplicate status ' + name);
      states.set(name, { state, error });
    },
  });
  function restored(name) {
    assert.deepEqual(states.get(name), { state: 'restored', error: undefined }, warnings.join('\n'));
    assert.equal(out.has(name + '.js'), false);
    return out.get(name);
  }
  return { out, states, warnings, restored };
}

test('renamed callbacks, separate creation and update writes, escaped text and typed values', () => {
  const page = render(
    `
    element("x-label",{},(target,first)=>{
      if (first) attr(target,"checked",true);
      if (first) attr(target,"label","true");
      if (first || updates.amount) api.y(target, "width:" + string(data.amount + 1) + "px");
      if (first) api.c(target, data.active ? "on" : "off");
      if (first) attr(target,"bindchange","record");
      bindings.amount[0]=(data,redraw)=>{api.y(target, data.amount); redraw(target)};
    },(first,text,node)=>{
      first ? text("A<&") : text();
      node("text",{},undefined,(fresh,add)=>{add(string(safe(data.user).name))});
      text("!");
    });
    element("x-label",{},(target,first)=>{if (first) attr(target,"bindchange","clear")});
  `,
    'const attr=api.r;'
  );
  const { restored, warnings } = run(register({ 'sub/page': page }));
  const xml = restored('sub/page.wxml');
  assert.match(xml, /checked="{{true}}" label="true"/);
  assert.match(xml, /style="width:{{amount \+ 1}}px"/);
  assert.match(xml, /class="{{active \? 'on' : 'off'}}"/);
  assert.ok(xml.includes('>A&lt;&amp;<text>{{user.name}}</text>!</x-label>'));
  assert.deepEqual(xml.match(/bindchange="\w+"/g), ['bindchange="record"', 'bindchange="clear"']);
  assert.equal(xml.match(/<x-label/g).length, 2);
  assert.doesNotMatch(xml, /updates|bindings|wx:if|redraw/);
  assert.deepEqual(warnings, []);
});

test('nested declarations cannot change a captured value outside their block', () => {
  const page = render(`
    const current=data.count;
    { let current=data.title; write(string(current)); }
    write(string(current));
  `);
  const xml = run(register({ scoped: page })).restored('scoped.wxml');
  assert.equal(xml.trim(), '{{title}}{{count}}');
});

test('three-way conditional selector, virtual group, named and default slots', () => {
  const page = render(
    'choice=data.ready?9:data.busy?4:0; branch(choice,body);',
    `
    let choice;
    const body=(begin,print,add,select,repeat,insert,wrap)=>{
      if(choice===9) {
        wrap((_,t,tag)=>{tag("x-pane",{row:"x-row","wx-box":"wx-item"},undefined,undefined,"header")});
      } else if(choice===4) {
        insert("loading");
      } else {
        insert("");
      }
    };
  `
  );
  const xml = run(register({ panel: page })).restored('panel.wxml');
  assert.equal(
    xml.replace(/>\s+</g, '><').trim(),
    '<block wx:if="{{ready}}"><x-pane generic:row="x-row" generic:wx-box="wx-item" slot="header" /></block>' +
      '<block wx:elif="{{busy}}"><slot name="loading" /></block>' +
      '<block wx:else><slot /></block>'
  );
});

test('nested loops keep both items and indices distinct from data and update fields', () => {
  const page = render(
    `
    write(string(data.item));write(string(data.index));
    each(data.rows,"id",create?undefined:updates.rows,[0,"rows"],row);
  `,
    `
    const row=(fresh,parent,rowIndex,mut,idxMut,state,t,e,b,repeat)=>{
      repeat(safe(parent).cells,"*this",mut.cells,undefined,
        (now,cell,column,change,delta,path,text,tag)=>{
          tag("button",{},(el,init)=>{
            if(init) api.d(el,"rowId",safe(parent).id,true);
            if(init) api.d(el,"column",column,true);
            if(init) api.m(el,"position",rowIndex);
            if(init) api.v(el,"tap","go",!0,!1,!0);
            if(init) api.v(el,"input","sync",!1,!0,!1);
          },(ok,emit)=>{emit(string(safe(cell).text))});
        });
    };
  `
  );
  const xml = run(register({ grid: page })).restored('grid.wxml');
  const loops = [
    ...xml.matchAll(/wx:for="{{(.+?)}}" wx:for-item="(\w+)" wx:for-index="(\w+)" wx:key="(.+?)"/g),
  ];
  assert.equal(loops.length, 2);
  const [, list, row, i, key] = loops[0],
    [, cells, cell, j, innerKey] = loops[1];
  assert.equal(new Set(['item', 'index', row, i, cell, j]).size, 6);
  assert.deepEqual([list, key, cells, innerKey], ['rows', 'id', row + '.cells', '*this']);
  assert.ok(xml.includes(`data-row-id="{{${row}.id}}" data-column="{{${j}}}" mark:position="{{${i}}}"`));
  assert.ok(xml.includes('capture-catch:tap="go" mut-bind:input="sync"'));
  assert.ok(xml.includes(`>{{${cell}.text}}</button>`));
  assert.doesNotMatch(xml, /mut\.cells|updates\.rows/);
});

test('named template lookup preserves import, definition and spread payload', () => {
  const caller =
    `
    const lookup=key=>Object.assign({}, (groups["shared/cards"]||{})._,table)[key];
  ` +
    render(
      'kind="profile"; branch(kind,draw);',
      `
    let kind;
    const draw=(fresh,t,e,b,f,s,g)=>{
      const picked=lookup(kind);
      if(kind && picked) picked(api,fresh,Object.assign({},safe(data.person),{flag:data.active}),updates)
        .C(fresh,t,e,b,f,s,g);
    };
  `
    );
  const card = render('write(string(data.title));', '', 'profile');
  const { restored } = run(register({ 'pages/root': caller, 'shared/cards': card }));
  const xml = restored('pages/root.wxml');
  assert.ok(xml.includes('<import src="../shared/cards.wxml"'));
  assert.ok(xml.includes('<template is="profile" data="{{...person, flag: active}}"'));
  assert.doesNotMatch(xml, /wx:if/);
  assert.equal(restored('shared/cards.wxml').trim(), '<template name="profile">{{title}}</template>');
});

test('external and inline WXS remain distinct and connect to events and property changes', () => {
  const bindings = `
    var z=__WXML_GLOBAL__.ops_set.$gwx||[];
    var nv_require=function(){var nnm={};return function(){}}();
    f_['./pages/p.wxml']['gesture']=nv_require("p_./tools/move.wxs");
    var x=[];if(path&&e_[path]){}
  `;
  const page =
    `
    var ext=scripts["tools/move"](), local=define("pages/p#popup",()=>{})();
  ` +
    render(`
    element("view",{},(el,init)=>{
      if(init) api.r(el,"catchtouchmove",safe(ext).move,undefined,[1,"tools/move","move"]);
      if(init) api.r(el,"bindtap",safe(local).show,undefined,[2,"pages/p","popup","show"]);
      if(init) api.p(el,"command",safe(ext).changed,[1,"tools/move","changed"]);
      if(init) api.r(el,"command",data.cmd);
    });
  `);
  const scripts = `__wxCodeSpace__.batchAddCompiledScripts(function(lib,def){
    lib["tools/move"]=def("tools/move",()=>{function unit(req,exp,nv_module){
      nv_module.nv_exports={nv_move:function(){},nv_changed:function(){}};
    }});
    lib["pages/p#popup"]=def("pages/p#popup",()=>{function unit(req,exp,nv_module){
      nv_module.nv_exports={nv_show:function(){return 7}};
    }});
  });`;
  const { out, restored } = run(register({ 'pages/p': page }), {
    'links.webview.js': bindings,
    'modules.webview.js': scripts,
  });
  const xml = restored('pages/p.wxml');
  assert.ok(xml.includes('catchtouchmove="{{gesture.move}}" bindtap="{{popup.show}}"'));
  assert.ok(xml.includes('change:command="{{gesture.changed}}" command="{{cmd}}"'));
  assert.match(xml, /<wxs module="gesture" src="\.\.\/tools\/move\.wxs"/);
  assert.match(xml, /<wxs module="popup">\s*module\.exports=\{show:function\(\)\{return 7}};/);
  assert.equal(xml.match(/<wxs /g).length, 2);
  assert.match(out.get('tools/move.wxs'), /module\.exports=\{move:function/);
  assert.equal(out.has('tools/move.wxs.js'), false);
  assert.equal(out.has('pages/p#popup.wxs.js'), false);
  assert.ok(!out.has('pages/p#popup.wxs') && !out.has('pages/p.wxml.wxs.xml'));
});

test('duplicate registrations keep the first group within each independent code space', () => {
  const source = (label) => register({ 'ui/card': render(`write("${label}");`) });
  const files = {
    '__plugin__/provider/page-frame.js': source('plugin'),
    '__extended__/provider/pageframe.js': source('extension'),
    'ui/card.wxml.js': 'module.exports="not a registration"',
  };
  const { restored, out, states } = run(source('first') + source('discarded'), files);
  assert.equal(restored('ui/card.wxml').trim(), 'first');
  assert.equal(out.has('ui/card.wxml.js'), false);
  assert.equal(restored('__plugin__/provider/ui/card.wxml').trim(), 'plugin');
  assert.equal(restored('__extended__/provider/ui/card.wxml').trim(), 'extension');
  assert.equal(states.size, 3);
  const dupFail = run(register({ 'ui/fail': render('unknownOp();') }) + register({ 'ui/fail': render('discarded();') }));
  assert.equal(dupFail.states.get('ui/fail.wxml').state, 'compiled');
  assert.match(dupFail.out.get('ui/fail.wxml.js'), /unknownOp/);
  assert.doesNotMatch(dupFail.out.get('ui/fail.wxml.js'), /discarded/);
});

test('existing paths, confirmed empty renders, and isolated failures have distinct statuses', () => {
  const { out, states, warnings, restored } = run(
    register({
      raw: render('write("compiled rendering is longer");'),
      blank: render('create=!1; updates=Object.create(null);'),
      emptyGroup: render('group((first)=>{});'),
      uncertain: render('let x=unsupported();', '', 'summary'),
      missingBranch: render(
        'choice=data.ready?2:data.waiting?1:0;branch(choice,draw);',
        'let choice; const draw=(init,text)=>{if(choice===2){text("ready")}};'
      ),
      unknown: render('element("view",{}); unknownOp();'),
      repeated: render(`element("chip",{},(node,first)=>{
      if(first) api.v(node,"tap","one",false,false,false);
      if(first) api.r(node,"bindtap","two");
    });`),
      repeatedAlias: render(`element("chip",{},(node,first)=>{
      if(first) api.r(node,"bind:tap","one");
      if(first) api.v(node,"tap","two",false,false,false);
    });`),
      unresolved: render('write(string(unknownValue));'),
      valid: render('write("end");'),
    }),
    { 'raw.wxml': '<text />', 'ordinary.wxml.js': 'module.exports="ordinary"' }
  );
  assert.equal(states.get('raw.wxml').state, 'existing');
  assert.ok(!out.has('raw.wxml') && !out.has('raw.wxml.js'));
  for (const name of ['blank.wxml', 'emptyGroup.wxml']) {
    assert.equal(states.get(name).state, 'empty');
    assert.equal(out.get(name), '');
    assert.equal(out.has(name + '.js'), false);
  }
  for (const name of ['unknown.wxml', 'unresolved.wxml', 'uncertain.wxml', 'missingBranch.wxml']) {
    const { state, error } = states.get(name);
    assert.equal(state, 'compiled');
    assert.ok(error && warnings.some((w) => w.includes(name) && w.includes(error)));
    assert.ok(!out.has(name) && out.has(name + '.js'));
  }
  assert.equal(restored('repeated.wxml').trim(), '<chip bindtap="one" bindtap="two" />');
  assert.equal(restored('repeatedAlias.wxml').trim(), '<chip bind:tap="one" bindtap="two" />');
  assert.ok(warnings.includes('repeated.wxml: Multiple creation writes for bindtap'));
  assert.ok(warnings.includes('repeatedAlias.wxml: Multiple creation writes for bindtap'));
  assert.ok(!states.has('ordinary.wxml'));
  assert.equal(restored('valid.wxml').trim(), 'end');
});

test('class: and style: lists handle static, dynamic, ternary, and custom properties', () => {
  const page = render(`
    element("view",{},(el,init)=>{
      var cond=data.cond, c1=data.c1, c2=data.c2;
      api.e(el,[
        "base",
        "box",
        init||updates.a?data.a&&data.b?"on":"":null,
        init||updates.cond?cond?data.x:data.y?"err":"":null,
        init||updates.c1?c1?data.x:c2?data.y:data.z?"deep":"":null,
        init||updates.cond?cond?"bar":""?"edge":"":null,
        init||updates.p?(cond?data.x:data.y)?"paren":"":null,
      ]);
      api.w(el,[
        "color","red",
        "--bg",init||updates.dark?string(cond?"#000":"#fff"):null,
        "width",init||updates.w?string(string(data.w)+"px"):null,
        "font-family",'"PingFang SC", sans-serif',
      ]);
    });
  `);
  const { restored, warnings } = run(register({ styles: page }));
  const xml = restored('styles.wxml');
  assert.ok(xml.includes('class="base box"'));
  assert.ok(xml.includes('class:on="{{a && b}}"'));
  assert.ok(xml.includes('class:err="{{cond ? x : y}}"'));
  assert.ok(xml.includes('class:deep="{{c1 ? x : c2 ? y : z}}"'));
  assert.ok(xml.includes(`class:edge="{{cond ? 'bar' : ''}}"`));
  assert.ok(xml.includes('class:paren="{{cond ? x : y}}"'));
  assert.ok(xml.includes('style:color="red"'));
  assert.ok(xml.includes(`style:--bg="{{cond ? '#000' : '#fff'}}"`));
  assert.ok(xml.includes('style:width="{{w}}px"'));
  assert.ok(xml.includes('style:font-family="&quot;PingFang SC&quot;, sans-serif"'));
  assert.deepEqual(warnings, []);

  const bad = run(
    register({
      badClass: render(`element("view",{},(el,init)=>{api.e(el,[init?data.a?"x":"y":null]);});`),
      dupClass: render(
        `element("view",{},(el,init)=>{api.e(el,[init?data.a?"on":"":null,init?data.b?"on":"":null]);});`
      ),
      badStyle: render(`element("view",{},(el,init)=>{api.w(el,["color"]);});`),
    })
  );
  for (const name of ['badClass.wxml', 'badStyle.wxml']) {
    assert.equal(bad.states.get(name).state, 'compiled');
  }
  assert.equal(bad.restored('dupClass.wxml').trim(), '<view class:on="{{a}}" class:on="{{b}}" />');
  assert.ok(bad.warnings.includes('dupClass.wxml: Multiple creation writes for class:on'));
});

test('capture-mut-bind:, data: vs data-, and extra-attr: preserve exact syntax and safety checks', () => {
  const page = render(`
    element("comp",{},(el,init)=>{
      if(init) api.v(el,"tap","onCapMut",!1,!0,!0);
      if(init) api.v(el,"long-press","onLong",!1,!1,!1);
      if(init) api.d(el,"fooBar",data.a,!0);
      if(init) api.d(el,"barBaz",data.b);
      if(init) api.d(el,"Type","exact",!1);
      if(init) api.a(el,"custom","val");
    });
  `);
  const { restored, warnings } = run(register({ attrs: page }));
  const xml = restored('attrs.wxml');
  assert.ok(xml.includes('capture-mut-bind:tap="onCapMut"'));
  assert.ok(xml.includes('bind:long-press="onLong"'));
  assert.ok(xml.includes('data-foo-bar="{{a}}"'));
  assert.ok(xml.includes('data:barBaz="{{b}}"'));
  assert.ok(xml.includes('data:Type="exact"'));
  assert.ok(xml.includes('extra-attr:custom="val"'));
  assert.deepEqual(warnings, []);

  const rejected = run(
    register({
      mutCatch: render(`element("view",{},(el,init)=>{if(init) api.v(el,"tap","x",!0,!0,!1);});`),
      dupCapMut: render(`element("view",{},(el,init)=>{
        if(init) api.v(el,"tap","a",!1,!0,!0);
        if(init) api.r(el,"capture-mut-bind:tap","b");
      });`),
    })
  );
  assert.equal(rejected.states.get('mutCatch.wxml').state, 'compiled');
  assert.equal(
    rejected.restored('dupCapMut.wxml').trim(),
    '<view capture-mut-bind:tap="a" capture-mut-bind:tap="b" />'
  );
  assert.ok(rejected.warnings.includes('dupCapMut.wxml: Multiple creation writes for capture-mut-bind:tap'));
});

test('hoisted let: variables resolve across child callbacks, model:, template concat, and nested loops', () => {
  const page = render(
    `
    t1=create?undefined:updates.x;
    v1=data.x+1;
    v2="Hello "+string(data.name)+"!";
    element("view",{},(el,init)=>{
      if(init) api.r(el,"title",v1);
    },child1);
    t1=undefined;
    each(data.rows,null,undefined,null,outerRow);
  `,
    `
    var t1,v1,v2,v3,p3,vRow;
    const child1=(c,text,el)=>{
      text(string(v2));
      v3=safe(data.form).val;
      p3=[0,"form","val"];
      el("input",{},(n,i)=>{if(i) api.r(n,"value",v3,p3);});
    };
    const innerCol=(c,col,idx,m1,m2,lp,text)=>{
      text(string(safe(vRow).id)+"-"+string(col));
    };
    const outerRow=(c,row,idx,m1,m2,lp,text,el,br,each)=>{
      vRow=row;
      each(safe(vRow).cols,null,undefined,null,innerCol);
    };
  `
  );
  const { restored, warnings } = run(register({ letvars: page }));
  const xml = restored('letvars.wxml');
  assert.ok(xml.includes('title="{{x + 1}}"'));
  assert.ok(xml.includes('Hello {{name}}!'));
  assert.ok(xml.includes('<input model:value="{{form.val}}" />'));
  assert.ok(xml.includes('{{item.id}}-{{item1}}'));
  assert.deepEqual(warnings, []);
});

test('scoped slots attach to the consuming child, support 14-arg loops, and avoid local collisions', () => {
  const page =
    `var item=define("slots#item",(req,exp,mod)=>{mod.exports={v:1};})();` +
    render(
      `
    element("comp-a",{},undefined,(c,t,e,b,f,s,g,slotVals,slotChg)=>{
      var sItem=safe(slotVals).item, sOther=safe(slotVals).other;
      e("view",{},undefined,(c2,t2)=>{t2(string(safe(item).v)+"-"+string(sItem));});
      e("text",{},undefined,(c2,t2)=>{t2(string(sOther));});
      g((c2,t2,e2)=>{e2("view",{},undefined,(c3,t3)=>{t3(string(sOther));});});
      s("inner",(n)=>{if(c) api.d(n,"v",sOther,!0);});
    },undefined,["item","other","unused"]);
    element("comp-b",{},undefined,(c,t,e,b,f,s,g,slotVals)=>{
      var sList=safe(slotVals).item;
      e("view",{},undefined,(c2,t2,e2,b2,f2)=>{
        f2(sList,null,undefined,null,(fc,it,ix,u1,u2,lp,ft)=>{
          ft(string(safe(sList).length)+":"+string(it));
        });
      });
    },undefined,["item"]);
    element("comp-c",{},undefined,(c,t,e,b,f)=>{
      f(data.rows,null,undefined,null,(fc,it,ix,u1,u2,lp,ft,fe,fb,ff,fs,fg,fSlotVals)=>{
        var sv=safe(fSlotVals).x;
        fe("view",{},undefined,(c2,t2)=>{t2(string(it)+"-"+string(sv));});
      });
    });
    element("comp-d",{},undefined,(c,t,e,b)=>{
      sel=data.ok?1:0;
      b(sel,(bc,bt,be)=>{if(sel===1){be("view",{},undefined,(c2,t2)=>{t2("hi");});}});
    },undefined,["ghost"]);
  `,
      'var sel;'
    );
  const { restored, warnings } = run(register({ slots: page }));
  const xml = restored('slots.wxml');
  assert.doesNotMatch(xml, /<comp-[a-d][^>]*slot:/);
  assert.ok(xml.includes('<view slot:item="item1" slot:unused>{{item.v}}-{{item1}}</view>'));
  assert.ok(xml.includes('<text slot:other>{{other}}</text>'));
  assert.ok(xml.includes('<block slot:other>'));
  assert.ok(xml.includes('<slot name="inner" data-v="{{other}}" slot:other />'));
  assert.ok(xml.includes('<view slot:item="item1">') && xml.includes('wx:for="{{item1}}"'));
  assert.ok(xml.includes('wx:for-item="item2"') && xml.includes('{{item1.length}}:{{item2}}'));
  assert.ok(xml.includes('<view slot:x>{{item1}}-{{x}}</view>'));
  assert.ok(xml.includes('<block slot:ghost>\n    <block wx:if="{{ok}}">'));
  assert.deepEqual(warnings, []);
});

test('expressions support void, Infinity, array spread, sparse holes, template concat, and XML-safe quoting', () => {
  const page = render(
    `
    element("view",{},(el,init)=>{
      if(init) api.r(el,"a",void 0);
      if(init) api.r(el,"b",void data.x);
      if(init) api.r(el,"c",Infinity);
      if(init) api.r(el,"d",-Infinity);
      if(init) api.r(el,"e",[].concat([1],data.arr,[2]));
      if(init) api.r(el,"f",[].concat([1,,],data.arr,[,]));
      if(init) api.r(el,"g",[1,,]);
      if(init) api.r(el,"h",[,]);
      if(init) api.r(el,"i",filter(safe([]).concat)(data.a,data.b));
      if(init) api.r(el,"j",data.x<10&&data.y>0);
      if(init) api.r(el,"k",data.ok?'a < b & "c"':"");
      if(init) api.r(el,"l",string("a"+data.b));
      if(init) api.r(el,"m",string("pre "+string(data.v)+" & <post>"));
    },(c,text)=>{
      text(string("Hello "+string(data.name)+" & <"+string(data.tag)+">"));
    });
  `,
    'const filter=runtime.P;'
  );
  const { restored, warnings } = run(register({ exprs: page }));
  const xml = restored('exprs.wxml');
  assert.ok(xml.includes('a="{{void 0}}"'));
  assert.ok(xml.includes('b="{{void x}}"'));
  assert.ok(xml.includes('c="{{Infinity}}"'));
  assert.ok(xml.includes('d="{{-Infinity}}"'));
  assert.ok(xml.includes('e="{{[1, ...arr, 2]}}"'));
  assert.ok(xml.includes('f="{{[1, , ...arr, ,]}}"'));
  assert.ok(xml.includes('g="{{[1, ,]}}"'));
  assert.ok(xml.includes('h="{{[,]}}"'));
  assert.ok(xml.includes('i="{{[].concat(a, b)}}"'));
  assert.ok(xml.includes('j="{{(x < 10) && (y > 0)}}"'));
  assert.ok(xml.includes(`k="{{ok ? 'a \\x3c b \\x26 \\x22c\\x22' : ''}}"`));
  assert.ok(xml.includes(`l="{{'a' + b}}"`));
  assert.ok(xml.includes('m="pre {{v}} &amp; &lt;post>"'));
  assert.ok(xml.includes('>Hello {{name}} &amp; &lt;{{tag}}></view>'));
  assert.deepEqual(warnings, []);
});

test('legacy 8-arg registration filter and direct inline WXS fallback restore cleanly', () => {
  const legacy = `__wxCodeSpace__.batchAddCompiledTemplate(function(G,R,D,Q,U,X,Y,Z){
    var F=function(a){return typeof a==="function"?a:()=>{}};
    return {
      "legacy": (()=>{
        var H={};
        var m=D("legacy#calc",(req,exp,mod)=>{var inc=function(n){return n+1};mod.exports={inc:inc};})();
        var n=D("legacy#nv",(req,exp,mod)=>{function unit(r,e,nv_module){nv_module.nv_exports={nv_ok:1};}})();
        H[""]=(api,c,data,u,b)=>{
          var root=(cc,t)=>{t(Y(F(X(m).inc)(data.v)+X(n).ok));};
          return {C:root,B:b};
        };
        return Object.assign(function(k){return H[k]},{_:H});
      })(),
      "missing": (()=>{
        var H={};
        var stub=D("missing#empty",()=>{})();
        H[""]=(api,c,data,u,b)=>({C:(cc,t)=>{t(Y(X(stub).x));},B:b});
        return Object.assign(function(k){return H[k]},{_:H});
      })(),
    };
  });`;
  const { restored, states } = run(legacy);
  const xml = restored('legacy.wxml');
  assert.ok(xml.includes('{{calc.inc(v) + nv.ok}}'));
  assert.ok(xml.includes('<wxs module="calc">\nvar inc=function(n){return n+1};mod.exports={inc:inc};\n</wxs>'));
  assert.ok(xml.includes('<wxs module="nv">\nmodule.exports={ok:1};\n</wxs>'));
  assert.equal(states.get('missing.wxml').state, 'compiled');
  assert.match(states.get('missing.wxml').error, /Missing inline WXS/);
});

test('plugin frame markers route embedded modern templates and scripts to plugin scope', () => {
  const pid = 'wx0123456789abcdef';
  const scriptSrc = `__wxCodeSpace__.batchAddCompiledScripts(function(R,D){
    R["components/card#fmt"]=D("components/card#fmt",function(){function m(r,e,nv_module){nv_module.nv_exports={nv_ok:1};}});
  });`;
  const tplSrc = register({
    'components/card':
      `var fmt=define("components/card#fmt",()=>{})();` + render('write(string(safe(fmt).ok));'),
  });
  const hostSrc = register({ 'pages/home': render('write("host");') });
  const combined =
    `var __pluginFrameStartTime_${pid}__ = Date.now();\n` +
    scriptSrc +
    '\n' +
    tplSrc +
    `\nvar __pluginFrameEndTime_${pid}__ = Date.now();\n` +
    hostSrc;
  const { restored, out, warnings } = run(combined);
  assert.equal(out.has('components/card.wxml'), false);
  assert.equal(out.has('components/card.wxml.js'), false);
  assert.ok(restored(`__plugin__/${pid}/components/card.wxml`).includes('{{fmt.ok}}'));
  assert.ok(restored(`__plugin__/${pid}/components/card.wxml`).includes('<wxs module="fmt">'));
  assert.equal(out.has(`__plugin__/${pid}/components/card.wxml.js`), false);
  assert.equal(restored('pages/home.wxml').trim(), 'host');
  assert.deepEqual(warnings, []);
});

test('extended library frame markers keep host-scope compiled scripts aligned with host templates', () => {
  const extId = 'wxfedcba9876543210';
  const scriptSrc = `__wxCodeSpace__.batchAddCompiledScripts(function(R,D){
    R["miniprogram_npm/weui/icon#u"]=D("miniprogram_npm/weui/icon#u",function(){function m(r,e,nv_module){nv_module.nv_exports={nv_n:2};}});
  });`;
  const tplSrc = register({
    'miniprogram_npm/weui/icon':
      `var u=define("miniprogram_npm/weui/icon#u",()=>{})();` + render('write(string(safe(u).n));'),
  });
  const combined =
    `var __pluginFrameStartTime_${extId}__ = Date.now();\n` +
    scriptSrc +
    `\nvar __pluginFrameEndTime_${extId}__ = Date.now();\n` +
    tplSrc;
  const { restored, warnings } = run(combined, { [`__extended__/${extId}/appservice.js`]: '' });
  assert.ok(restored('miniprogram_npm/weui/icon.wxml').includes('{{u.n}}'));
  assert.deepEqual(warnings, []);
});

test('nested objects and Object.assign spreads pad inner braces to avoid premature }} interpolation close', () => {
  const { restored, warnings } = run(
    register({
      nested: render(`
        element("view", {}, (n, first) => {
          if (first) {
            api.d(n, "t", { tap: { en: "go", et: "stop" } }, true);
            api.r(n, "opt", Object.assign({}, data.opt, { sub: Object.assign({}, data.sub, { kind: "two" }) }));
            api.r(n, "branch", { v: data.ok ? { a: 1 } : { b: 2 } });
            api.r(n, "flat", { x: 1 });
          }
        });
      `),
    })
  );
  const xml = restored('nested.wxml');
  assert.ok(xml.includes('data-t="{{ { tap: {en: \'go\', et: \'stop\'} } }}"'), xml);
  assert.ok(xml.includes('opt="{{ { ...opt, sub: {...sub, kind: \'two\'} } }}"'), xml);
  assert.ok(xml.includes('branch="{{ { v: ok ? {a: 1} : {b: 2} } }}"'), xml);
  assert.ok(xml.includes('flat="{{ {x: 1} }}"'), xml);
  assert.deepEqual(warnings, []);
});

test('empty loop callbacks resetting locals to undefined or void 0 restore cleanly', () => {
  const page = render(`
    each(data.items, "id", undefined, null, (c, it, ix, u1, u2, lp) => {
      u2 = undefined;
      u1 = undefined;
    });
    each(data.more, null, undefined, null, (c, it, ix, u1, u2, lp) => {
      u2 = void 0;
    });
  `);
  const { restored, warnings } = run(register({ emptyLoops: page }));
  const xml = restored('emptyLoops.wxml');
  assert.ok(xml.includes('wx:for="{{items}}"'));
  assert.ok(xml.includes('wx:for="{{more}}"'));
  assert.deepEqual(warnings, []);
});

test('compiled .wxs.js fallbacks are kept only when restoration fails', () => {
  const scripts = `__wxCodeSpace__.batchAddCompiledScripts(function(lib,def){
    lib["tools/bad"]=def("tools/bad",()=>{/* no unit fn */});
    lib["pages/broken#helper"]=def("pages/broken#helper",()=>{function unit(req,exp,nv_module){
      nv_module.nv_exports={nv_v:1};
    }});
  });`;
  const tpl = register({
    'pages/broken': `var h=define("pages/broken#helper",()=>{})();` + render('unknownOp();'),
  });
  const { out, states } = run(tpl, { 'modules.webview.js': scripts });
  assert.equal(states.get('pages/broken.wxml').state, 'compiled');
  assert.ok(out.has('pages/broken.wxml.js'));
  assert.ok(out.has('pages/broken#helper.wxs.js'));
  assert.ok(out.has('tools/bad.wxs.js'));
  assert.ok(!out.has('tools/bad.wxs'));
});
