'use strict';

const BINDING = 'com.tencent.mm.appbrand.commonjni.AppBrandCommonBindingJni';
const CTX_WRAPPER = 'com.eclipsesource.mmv8.V8ContextWrapper';
const MULTI_CTX_V8 = 'com.eclipsesource.mmv8.MultiContextV8';
const LIB = 'libwxa-runtime-binding.so';
const NATIVE_CREATE = 'Java_com_tencent_mm_appbrand_commonjni_AppBrandCommonBindingJni_nativeCreate';

const LOGIC_CTX = 0;

function toNum(v) { try { return Number(v); } catch (e) { return 0; } }

const candidates = [];
const byHandle = {};

const subctxs = [];
const byKey = {};
const subCount = {};
const notifiedPtrs = {};
const notifiedIso = {};
const startedIso = {};
let active = null;

function upsertCandidate(inst, isolateHint) {
  let handle = 0;
  try { handle = toNum(inst.getNativeHandle()); } catch (e) { return; }
  if (!handle) return;
  let isolate = toNum(isolateHint);
  if (!isolate) { try { isolate = toNum(inst.isolatePtr.value); } catch (e) {} }
  let idx = byHandle[handle];
  if (idx === undefined) {
    idx = candidates.length;
    byHandle[handle] = idx;
    candidates.push({ inst: Java.retain(inst), handle: handle, isolate: isolate, bound: false });
  } else {
    candidates[idx].inst = Java.retain(inst);
    if (isolate) candidates[idx].isolate = isolate;
  }
  return idx;
}

function mainCtxOf(binding) { try { return toNum(binding.contextPtr.value); } catch (e) { return 0; } }

function recordCtx(iso, ctx) {
  iso = toNum(iso); ctx = toNum(ctx);
  if (!iso || !ctx) return;
  const key = iso + ':' + ctx;
  if (byKey[key]) return;
  const rec = { iso: iso, ctx: ctx, name: 'SubContext-' + (subCount[iso] = (subCount[iso] || 0) + 1) };
  subctxs.push(rec);
  byKey[key] = rec;
}

let mmv8Hooked = false;
function installMmv8Hooks() {
  let W;
  try { W = Java.use(CTX_WRAPPER); } catch (e) { return false; }
  try {
    W.$init.overload(MULTI_CTX_V8, 'long').implementation = function (mcv8, ptr) {
      this.$init(mcv8, ptr);
      try { recordCtx(mcv8.getIsolatePtr(), ptr); } catch (e) {}
    };
    return true;
  } catch (e) { return false; }
}

function flush() {
  const c = active;
  if (!c) return;
  const iso = toNum(c.isolate);
  if (!iso || !startedIso[iso]) return;
  const mainCtx = mainCtxOf(c.inst);
  for (let i = 0; i < subctxs.length; i++) {
    const s = subctxs[i];
    if (s.iso !== iso || s.ctx === mainCtx) continue;
    const key = s.iso + ':' + s.ctx;
    if (notifiedPtrs[key]) continue;
    notifiedPtrs[key] = s.name;
    try {
      c.inst.notifyContextCreated(s.iso, s.ctx, s.name);
      notifiedIso[iso] = s.name;
    } catch (e) { delete notifiedPtrs[key]; }
  }
}

let javaHooked = false;
function installJavaHooks() {
  if (javaHooked) return true;
  let Binding;
  try { Binding = Java.use(BINDING); } catch (e) { return false; }

  try {
    Binding.notifyCreate.implementation = function (params) {
      try { params.enableInspector.value = true; } catch (e) {}
      const r = this.notifyCreate(params);
      upsertCandidate(this);
      return r;
    };
  } catch (e) {}

  ['notifyBindTo', 'onJSRuntimeReady'].forEach(function (m) {
    try {
      Binding[m].implementation = function (a, b, c) {
        const r = this[m](a, b, c);
        const idx = upsertCandidate(this, a);
        if (idx !== undefined) candidates[idx].bound = true;
        return r;
      };
    } catch (e) {}
  });

  try {
    Binding.onInspectorMsg.overload('int', 'java.lang.String').implementation = function (id, msg) {
      send({ __cdp: true, ctx: id, msg: msg });
      const r = this.onInspectorMsg(id, msg);
      try { flush(); } catch (e) {}
      return r;
    };
  } catch (e) {}

  javaHooked = true;
  return true;
}

function installAll() {
  const body = function () {
    installJavaHooks();
    if (!mmv8Hooked) mmv8Hooked = installMmv8Hooks();
  };
  try { Java.performNow(body); } catch (e) { Java.perform(body); }
}

function forceEnableInspector(env, params) {
  if (params.isNull()) return;
  const table = env.readPointer();
  const jni = function (idx, ret, args) {
    return new NativeFunction(table.add(idx * Process.pointerSize).readPointer(), ret, args);
  };
  const GetObjectClass = jni(31, 'pointer', ['pointer', 'pointer']);
  const GetFieldID = jni(94, 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
  const SetBooleanField = jni(106, 'void', ['pointer', 'pointer', 'pointer', 'uint8']);
  const ExceptionClear = jni(17, 'void', ['pointer']);
  const cls = GetObjectClass(env, params);
  const fid = GetFieldID(env, cls, Memory.allocUtf8String('enableInspector'), Memory.allocUtf8String('Z'));
  if (fid.isNull()) { ExceptionClear(env); return; }
  SetBooleanField(env, params, fid, 1);
}

let nativeHooked = false;
function hookNativeCreate() {
  if (nativeHooked) return true;
  const addr = Module.findExportByName(LIB, NATIVE_CREATE);
  if (!addr) return false;
  nativeHooked = true;
  Interceptor.attach(addr, {
    onEnter(args) { try { forceEnableInspector(args[0], args[2]); } catch (e) {} },
    onLeave(retval) { installAll(); },
  });
  return true;
}

(function boot() {
  if (!hookNativeCreate()) {
    const dl = Module.findExportByName(null, 'android_dlopen_ext') || Module.findExportByName(null, 'dlopen');
    if (dl) {
      Interceptor.attach(dl, {
        onEnter(args) { try { this.path = args[0].readCString(); } catch (e) { this.path = null; } },
        onLeave() { if (this.path && this.path.indexOf('wxa-runtime-binding') !== -1) { hookNativeCreate(); installAll(); } },
      });
    }
  }
  let ticks = 0;
  const timer = setInterval(function () {
    if (++ticks > 40 || (javaHooked && mmv8Hooked)) { clearInterval(timer); return; }
    hookNativeCreate();
    installAll();
  }, 500);
})();

rpc.exports = {
  renotify: function (idx) {
    const c = candidates[idx];
    if (!c) return { pending: 0 };
    active = c;
    startedIso[toNum(c.isolate)] = true;
    const iso = toNum(c.isolate);
    const mainCtx = mainCtxOf(c.inst);
    const pending = subctxs.filter(function (s) { return s.iso === iso && s.ctx !== mainCtx; });
    return { pending: pending.length, names: pending.map(function (s) { return s.name; }) };
  },
  info: function () {
    return candidates.map(function (c, i) {
      let isolate = c.isolate;
      try { const v = toNum(c.inst.isolatePtr.value); if (v) isolate = v; } catch (e) {}
      c.isolate = isolate;
      const ctxName = notifiedIso[toNum(isolate)] || null;
      return {
        i: i, handle: '0x' + c.handle.toString(16), isolate: String(isolate),
        bound: !!c.bound, notified: !!ctxName, ctxName: ctxName,
      };
    });
  },
  start: function (idx) {
    let out = 'no-candidate';
    const run = function () {
      const c = candidates[idx];
      if (!c) return;
      try {
        c.inst.startInspector(LOGIC_CTX);
        active = c;
        startedIso[toNum(c.isolate)] = true;
        out = 'started';
        try { if (c.inst.startInspectorOnJS) { c.inst.startInspectorOnJS(LOGIC_CTX); out += '+onJS'; } } catch (e) {}
      } catch (e) { out = 'fail:' + e; }
    };
    try { Java.performNow(run); } catch (e) { Java.perform(run); }
    return out;
  },
  send: function (idx, msg) {
    let out = 'no-candidate';
    const run = function () {
      const c = candidates[idx];
      if (!c) return;
      try { c.inst.sendInspectorMsg(LOGIC_CTX, msg); out = 'sent'; } catch (e) { out = 'fail:' + e; }
    };
    try { Java.perform(run); } catch (e) { try { Java.performNow(run); } catch (e2) { out = 'fail:' + e2; } }
    return out;
  },
};
