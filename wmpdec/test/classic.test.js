'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const recoverViews = require('../src/view');

function draw(table, body) {
  const source = `
    var z=__WXML_GLOBAL__.ops_set.$gwx;
    function gz$gwx_1() {
      var z=[];
      Z([3,'card']);
      ${table}
    }
    var x=['./p.wxml'];
    e_[x[0]]={f:function(e,s,r,gg){
      var z=gz$gwx_1();
      ${body}
      return r;
    }};
    if(path && e_[path]){}`;
  const warnings = [];
  const outputs = new Map();
  recoverViews({
    files: new Map([['page-frame.html', Buffer.from(source)]]),
    emit: (name, contents) => outputs.set(name, contents),
    warn: (warning) => warnings.push(warning),
  });
  assert.deepEqual(warnings, []);
  return outputs.get('p.wxml');
}

function call(index, legacy = false) {
  const data = legacy ? `_1(${index},e,s,gg)` : `_1z(z,${index},e,s,gg)`;
  return `
    var dest=_v(); _(r,dest);
    var name=_oz(z,0,e,s,gg), fn=_gd(x[0],name,e_,d_);
    if (fn) {
      var data=${data}||{};
      dest.wxXCkey=name;
    }`;
}

test('classic property access keeps fixed and computed keys distinct', () => {
  const result = draw(
    `Z([[7],[3,'item']]);
     Z([[6],z[1],[3,'$key']]);
     Z([[6],z[1],[[7],[3,'$key']]]);
     Z([[6],z[1],[3,"x-y's"]]);
     Z([[6],z[1],[3,'name']]);
     Z([[6],z[1],[[7],[3,'name']]]);`,
    `var b=_mz(z,'view',['a',2,'b',1,'c',2,'d',3,'e',4],[],e,s,gg);_(r,b);`
  );
  assert.equal(
    result.trim(),
    `<view a="{{item['$key']}}" b="{{item[$key]}}" c="{{item['x-y\\'s']}}" d="{{item.name}}" e="{{item[name]}}"></view>`
  );
});

test('classic generic keys lose one compiler prefix, preserving values, offsets and empty bindings', () => {
  const result = draw(
    `Z([3,'wx-card']);Z([3,'wide']);`,
    `var b=_mz(z,'panel',['disabled',-1,'wx-class',2],['wx-row',-1,'wx-wx-cell',-2,'plain',-3],e,s,gg);
     _(r,b);
     var c=_m('panel',[],['wx-row',1],e,s,gg);_(r,c);
     var d=_n('panel');
     var g=grb(z[1],e,s,gg);
     if(g!='')g='wx-'+g;
     d.generics['wx-wx-cell']=g;
     _(r,d);`
  );
  assert.equal(
    result,
    '<panel disabled wx-class="wide" generic:row="wx-card" generic:wx-cell="card" generic:plain=""></panel>\n' +
      '<panel generic:row="wx-card"></panel>\n' +
      '<panel generic:wx-cell="wx-card"></panel>\n'
  );
});

test('the same spread slot can feed template data and ordinary attributes', () => {
  const result = draw(
    "Z([[7],[3,'item']]); Z([[10],z[1]]);",
    call(2) + "var v=_mz(z,'view',['data',2],[]); _(r,v);" + call(1)
  );
  assert.equal(
    result,
    '<template is="card" data="{{...item}}"></template>\n' +
      '<view data="{{item}}"></view>\n' +
      '<template is="card" data="{{item}}"></template>\n'
  );
});

test('debug table references preserve spreads with the older _1 helper', () => {
  const result = draw(
    "Z([[7],[3,'row']],1); Z([[10],z[1][1]],2); Z(z[2][1],3);",
    call(3, true)
  );
  assert.equal(result, '<template is="card" data="{{...row}}"></template>\n');
});

test('member spread, mixed fields and spread object literals retain their structure', () => {
  const result = draw(
    `Z([[7],[3,'row']]);
     Z([[10],[[6],z[1],[3,'cell']]]);
     Z([[8],'record',z[1]]);
     Z([[9],z[2],z[3]]);
     Z([[10],z[4]]);`,
    call(2) + call(4) + call(5)
  );
  assert.equal(
    result,
    '<template is="card" data="{{...row.cell}}"></template>\n' +
      '<template is="card" data="{{...row.cell,record:row}}"></template>\n' +
      '<template is="card" data="{{...({...row.cell,record:row})}}"></template>\n'
  );
});
