'use strict';

const WXA_LIB = 'libwxa-runtime-binding.so';
const MMJ2V8_LIB = 'libmmj2v8.so';

const SYM_CREATE = 'Java_com_tencent_mm_appbrand_commonjni_AppBrandCommonBindingJni_nativeCreate';
const SYM_BIND_TO = 'Java_com_tencent_mm_appbrand_commonjni_AppBrandCommonBindingJni_nativeBindTo';
const SYM_DESTROY = 'Java_com_tencent_mm_appbrand_commonjni_AppBrandCommonBindingJni_nativeDestroy';
const SYM_START_INSPECTOR = 'Java_com_tencent_mm_appbrand_commonjni_AppBrandCommonBindingJni_nativeStartInspector';
const SYM_NOTIFY_CTX = 'Java_com_tencent_mm_appbrand_commonjni_AppBrandCommonBindingJni_nativeNotifyContextCreated';
const SYM_SEND_MSG = 'Java_com_tencent_mm_appbrand_commonjni_AppBrandCommonBindingJni_nativeSendInspectorMsg';

const SYM_V8_CREATE_CTX = 'Java_com_eclipsesource_mmv8_V8__1createContext';
const SYM_V8_RELEASE_CTX = 'Java_com_eclipsesource_mmv8_V8__1releaseContext';
const SYM_V8_GET_ISO = 'Java_com_eclipsesource_mmv8_V8__1getIsolatePtr';

const LOGIC_CTX = 0;
const JNI_VERSION_1_6 = 0x00010006;

const gConvBuf = Memory.alloc(8);
const gPtrOut = Memory.alloc(Process.pointerSize);

function copyPtr(v) {
  if (!v) return NULL;
  if (v instanceof NativePointer) {
    try { return ptr(v.toString()); } catch (_) { return NULL; }
  }
  try {
    gConvBuf.writeS64(int64(String(v)));
    return ptr(gConvBuf.readPointer().toString());
  } catch (_) {
    try { return ptr(String(v)); } catch (_) { return NULL; }
  }
}

function ptrToJLong(p) {
  const np = copyPtr(p);
  if (np.isNull()) return int64(0);
  if (Process.pointerSize === 8) {
    gConvBuf.writePointer(np);
    return gConvBuf.readS64();
  }
  return int64(np.toUInt32());
}

function ptrKey(v) {
  const p = copyPtr(v);
  return p.isNull() ? '' : p.toString();
}

const NEG_ONE_PTR = copyPtr(-1);

// Standard JNINativeInterface_ / JNIInvokeInterface_ vtable helpers.
let gJvm = NULL;
const gJniCache = {};
let gJniTable = NULL;

function jniFn(env, idx, ret, argTypes) {
  const table = env.readPointer();
  if (!gJniTable.equals(table)) {
    gJniTable = copyPtr(table);
    for (const k in gJniCache) delete gJniCache[k];
  }
  let fn = gJniCache[idx];
  if (!fn) {
    fn = new NativeFunction(table.add(idx * Process.pointerSize).readPointer(), ret, argTypes);
    gJniCache[idx] = fn;
  }
  return fn;
}

function clearJniException(env) {
  const exceptionCheck = jniFn(env, 228, 'uint8', ['pointer']);
  if (exceptionCheck(env)) {
    const exceptionClear = jniFn(env, 17, 'void', ['pointer']);
    exceptionClear(env);
    return true;
  }
  return false;
}

function captureJavaVM(env) {
  if (!gJvm.isNull() || !env || env.isNull()) return;
  try {
    const getJavaVM = jniFn(env, 219, 'int', ['pointer', 'pointer']);
    gPtrOut.writePointer(NULL);
    if (getJavaVM(env, gPtrOut) === 0) {
      gJvm = copyPtr(gPtrOut.readPointer());
    }
  } catch (_) {}
}

function getThreadJniEnv() {
  if (gJvm.isNull()) {
    const fnGetVms = Module.findExportByName('libart.so', 'JNI_GetCreatedJavaVMs')
      || Module.findExportByName(null, 'JNI_GetCreatedJavaVMs');
    if (fnGetVms) {
      try {
        const countOut = Memory.alloc(4);
        const getVMs = new NativeFunction(fnGetVms, 'int', ['pointer', 'int', 'pointer']);
        gPtrOut.writePointer(NULL);
        if (getVMs(gPtrOut, 1, countOut) === 0) {
          gJvm = copyPtr(gPtrOut.readPointer());
        }
      } catch (_) {}
    }
  }
  if (gJvm.isNull()) return NULL;
  const vmTable = gJvm.readPointer();
  const getEnv = new NativeFunction(
    vmTable.add(6 * Process.pointerSize).readPointer(), 'int', ['pointer', 'pointer', 'int']
  );
  gPtrOut.writePointer(NULL);
  if (getEnv(gJvm, gPtrOut, JNI_VERSION_1_6) === 0) {
    return copyPtr(gPtrOut.readPointer());
  }
  const attachAsDaemon = new NativeFunction(
    vmTable.add(7 * Process.pointerSize).readPointer(), 'int', ['pointer', 'pointer', 'pointer']
  );
  gPtrOut.writePointer(NULL);
  if (attachAsDaemon(gJvm, gPtrOut, NULL) === 0) {
    return copyPtr(gPtrOut.readPointer());
  }
  return NULL;
}

function newGlobalRef(env, obj) {
  if (!env || env.isNull() || !obj || obj.isNull()) return NULL;
  const fn = jniFn(env, 21, 'pointer', ['pointer', 'pointer']);
  const ref = copyPtr(fn(env, obj));
  clearJniException(env);
  return ref;
}

function deleteGlobalRef(env, gref) {
  if (!env || env.isNull() || !gref || gref.isNull()) return;
  const fn = jniFn(env, 22, 'void', ['pointer', 'pointer']);
  fn(env, gref);
  clearJniException(env);
}

function deleteLocalRef(env, lref) {
  if (!env || env.isNull() || !lref || lref.isNull()) return;
  const fn = jniFn(env, 23, 'void', ['pointer', 'pointer']);
  fn(env, lref);
}

function isSameObject(env, a, b) {
  if (!env || env.isNull()) return false;
  const fn = jniFn(env, 24, 'uint8', ['pointer', 'pointer', 'pointer']);
  return fn(env, a || NULL, b || NULL) !== 0;
}

function withJString(env, str, callback) {
  const s = String(str === undefined || str === null ? '' : str);
  const buf = Memory.allocUtf16String(s);
  const newString = jniFn(env, 163, 'pointer', ['pointer', 'pointer', 'int']);
  const jstr = copyPtr(newString(env, buf, s.length));
  if (clearJniException(env) || jstr.isNull()) return undefined;
  try {
    return callback(jstr);
  } finally {
    deleteLocalRef(env, jstr);
  }
}

function readJString(env, jstr) {
  if (!env || env.isNull() || !jstr || jstr.isNull()) return '';
  const getStringLength = jniFn(env, 164, 'int', ['pointer', 'pointer']);
  const len = getStringLength(env, jstr);
  if (clearJniException(env) || len <= 0) return '';
  const getStringChars = jniFn(env, 165, 'pointer', ['pointer', 'pointer', 'pointer']);
  const releaseStringChars = jniFn(env, 166, 'void', ['pointer', 'pointer', 'pointer']);
  const chars = getStringChars(env, jstr, NULL);
  if (clearJniException(env) || chars.isNull()) return '';
  try {
    return chars.readUtf16String(len);
  } finally {
    releaseStringChars(env, jstr, chars);
    clearJniException(env);
  }
}

// Persistent C strings for JNI field/method lookups.
const STR_ENABLE_INSPECTOR = Memory.allocUtf8String('enableInspector');
const STR_BOOL_SIG = Memory.allocUtf8String('Z');
const STR_ON_INSPECTOR_MSG = Memory.allocUtf8String('onInspectorMsg');
const STR_ON_INSPECTOR_MSG_SIG = Memory.allocUtf8String('(ILjava/lang/String;)V');

const gInspectorMids = {};
let gInspectorMidCount = 0;
let gInspectorTapInstalled = false;

function captureInspectorMid(env, thiz) {
  if (!env || env.isNull() || !thiz || thiz.isNull()) return;
  const getObjectClass = jniFn(env, 31, 'pointer', ['pointer', 'pointer']);
  const getMethodID = jniFn(env, 33, 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
  const cls = getObjectClass(env, thiz);
  if (clearJniException(env) || cls.isNull()) return;
  try {
    const mid = getMethodID(env, cls, STR_ON_INSPECTOR_MSG, STR_ON_INSPECTOR_MSG_SIG);
    if (clearJniException(env) || mid.isNull()) return;
    const key = mid.toString();
    if (!gInspectorMids[key]) {
      gInspectorMids[key] = true;
      gInspectorMidCount++;
    }
  } finally {
    deleteLocalRef(env, cls);
  }
}

function forceEnableInspector(env, params) {
  if (!env || env.isNull() || !params || params.isNull()) return false;
  const getObjectClass = jniFn(env, 31, 'pointer', ['pointer', 'pointer']);
  const getFieldID = jniFn(env, 94, 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
  const setBooleanField = jniFn(env, 105, 'void', ['pointer', 'pointer', 'pointer', 'uint8']);

  const cls = getObjectClass(env, params);
  if (clearJniException(env) || cls.isNull()) return false;
  try {
    const fid = getFieldID(env, cls, STR_ENABLE_INSPECTOR, STR_BOOL_SIG);
    if (clearJniException(env) || fid.isNull()) return false;
    setBooleanField(env, params, fid, 1);
    clearJniException(env);
    return true;
  } finally {
    deleteLocalRef(env, cls);
  }
}

// Extract `(jint id, jstring msg)` from `CallVoidMethodV(..., va_list va)` across Android ABIs.
function readVaIntAndPtr(va) {
  if (!va || va.isNull()) return null;
  if (Process.arch === 'arm64') {
    let stack = va.readPointer();
    const grTop = va.add(8).readPointer();
    let grOffs = va.add(24).readS32();
    let p1;
    if (grOffs < 0) { p1 = grTop.add(grOffs); grOffs += 8; }
    else { p1 = stack; stack = stack.add(8); }
    let p2;
    if (grOffs < 0) { p2 = grTop.add(grOffs); }
    else { p2 = stack; }
    return { id: p1.readS32(), jstr: p2.readPointer() };
  }
  if (Process.arch === 'arm' || Process.arch === 'ia32') {
    return { id: va.readS32(), jstr: va.add(4).readPointer() };
  }
  if (Process.arch === 'x64') {
    let gpOff = va.readU32();
    let overflow = va.add(8).readPointer();
    const regSave = va.add(16).readPointer();
    let p1;
    if (gpOff < 48) { p1 = regSave.add(gpOff); gpOff += 8; }
    else { p1 = overflow; overflow = overflow.add(8); }
    let p2;
    if (gpOff < 48) { p2 = regSave.add(gpOff); }
    else { p2 = overflow; }
    return { id: p1.readS32(), jstr: p2.readPointer() };
  }
  return null;
}

const gCandidates = [];
const gByHandle = {};

const gSubctxs = [];
const gByKey = {};
const gSubCount = {};
const gNotifiedPtrs = {};
const gStartedIso = {};
let gActive = null;

let gFnNativeStartInspector = null;
let gFnNativeNotifyCtx = null;
let gFnNativeSendMsg = null;
let gFnV8GetIsolatePtr = null;

function installInspectorMsgTap(env) {
  if (gInspectorTapInstalled || !env || env.isNull()) return gInspectorTapInstalled;
  const table = env.readPointer();
  const addrCallVoidV = table.add(62 * Process.pointerSize).readPointer();
  const addrCallVoidA = table.add(63 * Process.pointerSize).readPointer();

  if (addrCallVoidV && !addrCallVoidV.isNull()) {
    Interceptor.attach(addrCallVoidV, {
      onEnter(args) {
        if (!gInspectorMidCount || !gInspectorMids[args[2].toString()]) return;
        const e = args[0];
        if (gActive && !gActive.thizRef.isNull() && !isSameObject(e, args[1], gActive.thizRef)) return;
        const parsed = readVaIntAndPtr(args[3]);
        if (!parsed) return;
        const msg = readJString(e, parsed.jstr);
        send({ __cdp: true, msg });
        this.doFlush = true;
        this.env = copyPtr(e);
      },
      onLeave() {
        if (this.doFlush) {
          try { flush(this.env); } catch (_) {}
        }
      },
    });
    gInspectorTapInstalled = true;
  }

  if (addrCallVoidA && !addrCallVoidA.isNull() && !addrCallVoidA.equals(addrCallVoidV)) {
    try {
      Interceptor.attach(addrCallVoidA, {
        onEnter(args) {
          if (!gInspectorMidCount || !gInspectorMids[args[2].toString()]) return;
          const e = args[0];
          if (gActive && !gActive.thizRef.isNull() && !isSameObject(e, args[1], gActive.thizRef)) return;
          const jvals = args[3];
          if (jvals.isNull()) return;
          const jstr = jvals.add(8).readPointer();
          const msg = readJString(e, jstr);
          send({ __cdp: true, msg });
          this.doFlush = true;
          this.env = copyPtr(e);
        },
        onLeave() {
          if (this.doFlush) {
            try { flush(this.env); } catch (_) {}
          }
        },
      });
    } catch (_) {}
  }

  return gInspectorTapInstalled;
}

function upsertByHandle(handleVal, opts) {
  const hPtr = copyPtr(handleVal);
  const hKey = ptrKey(hPtr);
  if (!hKey) return null;
  opts = opts || {};

  let idx = gByHandle[hKey];
  let c;
  if (idx === undefined) {
    idx = gCandidates.length;
    gByHandle[hKey] = idx;
    c = {
      idx,
      thizRef: NULL,
      handle: hPtr,
      handleKey: hKey,
      isolate: NULL,
      isoKey: '',
      mainCtx: NULL,
      mainCtxKey: '',
      bound: false,
      destroyed: false,
    };
    gCandidates.push(c);
  } else {
    c = gCandidates[idx];
    c.handle = hPtr;
    c.destroyed = false;
  }

  if (opts.thizRef && !opts.thizRef.isNull()) {
    if (c.thizRef.isNull()) {
      c.thizRef = copyPtr(opts.thizRef);
    } else if (opts.env && !opts.env.isNull() && !c.thizRef.equals(opts.thizRef)) {
      deleteGlobalRef(opts.env, opts.thizRef);
    }
  }
  if (opts.isolate !== undefined) {
    const isoPtr = copyPtr(opts.isolate);
    const isoKey = ptrKey(isoPtr);
    if (isoKey) {
      c.isolate = isoPtr;
      c.isoKey = isoKey;
    }
  }
  if (opts.mainCtx !== undefined) {
    const ctxPtr = copyPtr(opts.mainCtx);
    const ctxKey = ptrKey(ctxPtr);
    if (ctxKey) {
      c.mainCtx = ctxPtr;
      c.mainCtxKey = ctxKey;
    }
  }
  if (opts.bound) c.bound = true;
  return c;
}

function markDestroyed(env, handleVal) {
  const hKey = ptrKey(handleVal);
  if (!hKey) return;
  const idx = gByHandle[hKey];
  if (idx === undefined) return;
  const c = gCandidates[idx];
  c.destroyed = true;
  c.bound = false;
  if (!c.thizRef.isNull() && env && !env.isNull()) {
    try { deleteGlobalRef(env, c.thizRef); } catch (_) {}
    c.thizRef = NULL;
  }
  if (gActive === c) gActive = null;
}

function recordCtx(isoVal, ctxVal) {
  const iso = copyPtr(isoVal);
  const ctx = copyPtr(ctxVal);
  const isoKey = ptrKey(iso);
  const ctxKey = ptrKey(ctx);
  if (!isoKey || !ctxKey) return null;
  const key = `${isoKey}:${ctxKey}`;
  if (gByKey[key]) return gByKey[key];
  const rec = { key, iso, isoKey, ctx, ctxKey, name: null };
  gSubctxs.push(rec);
  gByKey[key] = rec;
  return rec;
}

function removeCtx(isoVal, ctxVal) {
  const isoKey = ptrKey(isoVal);
  const ctxKey = ptrKey(ctxVal);
  if (!isoKey || !ctxKey) return;
  const key = `${isoKey}:${ctxKey}`;
  delete gByKey[key];
  delete gNotifiedPtrs[key];
  for (let i = gSubctxs.length - 1; i >= 0; i--) {
    if (gSubctxs[i].key === key) gSubctxs.splice(i, 1);
  }
}

function pendingSubctxsFor(c) {
  if (!c || !c.isoKey) return [];
  const mainKey = c.mainCtxKey;
  const out = [];
  for (let i = 0; i < gSubctxs.length; i++) {
    const s = gSubctxs[i];
    if (s.isoKey !== c.isoKey) continue;
    if (mainKey && s.ctxKey === mainKey) continue;
    out.push(s);
  }
  return out;
}

function notifyOneContext(env, c, s) {
  if (!c || c.destroyed || c.handle.isNull() || !gFnNativeNotifyCtx || !env || env.isNull()) {
    return false;
  }
  if (!s.name) {
    gSubCount[s.isoKey] = (gSubCount[s.isoKey] || 0) + 1;
    s.name = `SubContext-${gSubCount[s.isoKey]}`;
  }
  let ok = false;
  withJString(env, s.name, (jName) => {
    gFnNativeNotifyCtx(
      env,
      c.thizRef,
      ptrToJLong(c.handle),
      ptrToJLong(s.iso),
      ptrToJLong(s.ctx),
      jName
    );
    clearJniException(env);
    ok = true;
  });
  return ok;
}

let gFlushing = false;

function flush(envHint) {
  if (gFlushing) return 0;
  const c = gActive;
  if (!c || c.destroyed || !c.isoKey || !gStartedIso[c.isoKey]) return 0;
  const mainKey = c.mainCtxKey;
  let count = 0;
  gFlushing = true;
  try {
    const env = (envHint && !envHint.isNull()) ? envHint : getThreadJniEnv();
    if (!env || env.isNull()) return 0;
    for (let i = 0; i < gSubctxs.length; i++) {
      const s = gSubctxs[i];
      if (s.isoKey !== c.isoKey) continue;
      if (mainKey && s.ctxKey === mainKey) continue;
      if (gNotifiedPtrs[s.key]) continue;
      gNotifiedPtrs[s.key] = true;
      try {
        if (notifyOneContext(env, c, s)) {
          gNotifiedPtrs[s.key] = s.name;
          count++;
        } else {
          delete gNotifiedPtrs[s.key];
        }
      } catch (_) {
        delete gNotifiedPtrs[s.key];
      }
    }
  } finally {
    gFlushing = false;
  }
  return count;
}

function resolveIsolateFromV8Runtime(env, thiz, rtPtr) {
  const rt = copyPtr(rtPtr);
  if (rt.isNull()) return NULL;
  if (gFnV8GetIsolatePtr && env && !env.isNull()) {
    try {
      const isoJ = gFnV8GetIsolatePtr(env, thiz || NULL, ptrToJLong(rt));
      const iso = copyPtr(isoJ);
      if (!iso.isNull() && !iso.equals(NEG_ONE_PTR)) return iso;
    } catch (_) {}
  }
  try { return copyPtr(rt.readPointer()); } catch (_) { return NULL; }
}

let gMmv8Hooked = false;

function tryHookMmv8() {
  if (gMmv8Hooked) return true;
  const mod = Process.findModuleByName(MMJ2V8_LIB);
  if (!mod) return false;
  const addrCreateCtx = mod.findExportByName(SYM_V8_CREATE_CTX);
  if (!addrCreateCtx) return false;
  const addrGetIso = mod.findExportByName(SYM_V8_GET_ISO);
  if (addrGetIso) {
    gFnV8GetIsolatePtr = new NativeFunction(addrGetIso, 'int64', ['pointer', 'pointer', 'int64']);
  }
  const addrReleaseCtx = mod.findExportByName(SYM_V8_RELEASE_CTX);

  Interceptor.attach(addrCreateCtx, {
    onEnter(args) {
      this.env = copyPtr(args[0]);
      captureJavaVM(this.env);
      this.iso = resolveIsolateFromV8Runtime(args[0], args[1], args[2]);
    },
    onLeave(retval) {
      const ctx = copyPtr(retval);
      if (!this.iso || this.iso.isNull() || ctx.isNull()) return;
      const rec = recordCtx(this.iso, ctx);
      if (rec && gStartedIso[rec.isoKey]) {
        try { flush(this.env); } catch (_) {}
      }
    },
  });

  if (addrReleaseCtx) {
    const step = Process.pointerSize === 8 ? 1 : 2;
    Interceptor.attach(addrReleaseCtx, {
      onEnter(args) {
        try {
          const iso = resolveIsolateFromV8Runtime(args[0], args[1], args[2]);
          const ctx = copyPtr(args[2 + step]);
          removeCtx(iso, ctx);
        } catch (_) {}
      },
    });
  }

  gMmv8Hooked = true;
  return true;
}

let gNativeHooked = false;

function tryHookWxa() {
  if (gNativeHooked) return true;
  const mod = Process.findModuleByName(WXA_LIB);
  if (!mod) return false;
  const addrCreate = mod.findExportByName(SYM_CREATE);
  if (!addrCreate) return false;

  const addrBindTo = mod.findExportByName(SYM_BIND_TO);
  const addrDestroy = mod.findExportByName(SYM_DESTROY);
  const addrStart = mod.findExportByName(SYM_START_INSPECTOR);
  const addrNotifyCtx = mod.findExportByName(SYM_NOTIFY_CTX);
  const addrSendMsg = mod.findExportByName(SYM_SEND_MSG);

  if (addrStart) {
    gFnNativeStartInspector = new NativeFunction(addrStart, 'void', ['pointer', 'pointer', 'int64', 'int']);
  }
  if (addrNotifyCtx) {
    gFnNativeNotifyCtx = new NativeFunction(
      addrNotifyCtx, 'void', ['pointer', 'pointer', 'int64', 'int64', 'int64', 'pointer']
    );
  }
  if (addrSendMsg) {
    gFnNativeSendMsg = new NativeFunction(addrSendMsg, 'void', ['pointer', 'pointer', 'int64', 'int', 'pointer']);
  }

  Interceptor.attach(addrCreate, {
    onEnter(args) {
      const env = copyPtr(args[0]);
      this.env = env;
      this.thizRef = NULL;
      try {
        captureJavaVM(env);
        captureInspectorMid(env, args[1]);
        forceEnableInspector(env, args[2]);
        this.thizRef = newGlobalRef(env, args[1]);
      } catch (_) {}
    },
    onLeave(retval) {
      const handle = copyPtr(retval);
      if (handle.isNull()) {
        if (!this.thizRef.isNull()) deleteGlobalRef(this.env, this.thizRef);
        return;
      }
      upsertByHandle(handle, {
        env: this.env,
        thizRef: this.thizRef,
      });
    },
  });

  if (addrBindTo) {
    const step = Process.pointerSize === 8 ? 1 : 2;
    Interceptor.attach(addrBindTo, {
      onEnter(args) {
        const env = copyPtr(args[0]);
        this.env = env;
        this.handle = copyPtr(args[2]);
        this.iso = copyPtr(args[2 + step]);
        this.mainCtx = copyPtr(args[2 + step * 2]);
        this.thizRef = NULL;
        try {
          captureJavaVM(env);
          captureInspectorMid(env, args[1]);
          const existingIdx = gByHandle[ptrKey(this.handle)];
          if (existingIdx === undefined || gCandidates[existingIdx].thizRef.isNull()) {
            this.thizRef = newGlobalRef(env, args[1]);
          }
        } catch (_) {}
      },
      onLeave() {
        upsertByHandle(this.handle, {
          env: this.env,
          thizRef: this.thizRef,
          isolate: this.iso,
          mainCtx: this.mainCtx,
          bound: true,
        });
      },
    });
  }

  if (addrDestroy) {
    Interceptor.attach(addrDestroy, {
      onEnter(args) {
        try { markDestroyed(args[0], args[2]); } catch (_) {}
      },
    });
  }

  gNativeHooked = true;
  return true;
}

(function boot() {
  tryHookMmv8();
  tryHookWxa();
  if (gMmv8Hooked && gNativeHooked) return;

  const dlListeners = [];
  let timer = null;

  function checkAllDone() {
    if (gMmv8Hooked && gNativeHooked) {
      while (dlListeners.length > 0) {
        const listener = dlListeners.pop();
        try { listener.detach(); } catch (_) {}
      }
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      return true;
    }
    return false;
  }

  const seenDlAddrs = {};
  ['android_dlopen_ext', 'dlopen'].forEach((sym) => {
    const dl = Module.findExportByName(null, sym);
    if (!dl) return;
    const key = dl.toString();
    if (seenDlAddrs[key]) return;
    seenDlAddrs[key] = true;
    try {
      dlListeners.push(Interceptor.attach(dl, {
        onEnter(args) {
          try { this.path = args[0].readCString(); } catch (_) { this.path = null; }
        },
        onLeave() {
          const p = this.path;
          if (!p) return;
          if (!gMmv8Hooked && p.indexOf('mmj2v8') !== -1) tryHookMmv8();
          if (!gNativeHooked && p.indexOf('wxa-runtime-binding') !== -1) tryHookWxa();
          checkAllDone();
        },
      }));
    } catch (_) {}
  });

  let ticks = 0;
  timer = setInterval(() => {
    if (!gMmv8Hooked) tryHookMmv8();
    if (!gNativeHooked) tryHookWxa();
    if (checkAllDone() || ++ticks > 60) {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }
  }, 500);
})();

rpc.exports = {
  info() {
    return gCandidates.map((c, i) => ({
      i,
      isolate: c.isoKey || '0',
      bound: !!(c.bound && !c.destroyed && !c.handle.isNull() && c.isoKey),
      destroyed: !!c.destroyed,
      subctxCount: pendingSubctxsFor(c).length,
    }));
  },
  start(idx) {
    const c = gCandidates[idx];
    if (!c) return 'no-candidate';
    if (c.destroyed || c.handle.isNull()) return 'destroyed';
    if (!gFnNativeStartInspector) return 'fail:no-start-fn';
    try {
      const env = getThreadJniEnv();
      if (env.isNull()) return 'fail:no-jni-env';
      installInspectorMsgTap(env);
      gActive = c;
      if (c.isoKey) gStartedIso[c.isoKey] = true;
      gFnNativeStartInspector(env, c.thizRef, ptrToJLong(c.handle), LOGIC_CTX);
      clearJniException(env);
      // Do NOT call `flush()` on the RPC thread: `JSRuntimeLooper` holds `v8::Locker`
      // permanently, so `nativeNotifyContextCreated` must only run on the JS thread
      // (triggered automatically inside `onInspectorMsg` and `_1createContext.onLeave`).
      return 'started';
    } catch (e) {
      return `fail:${e}`;
    }
  },
  send(idx, msg) {
    const c = gCandidates[idx];
    if (!c) return 'no-candidate';
    if (c.destroyed || c.handle.isNull()) return 'destroyed';
    if (!gFnNativeSendMsg) return 'fail:no-send-fn';
    try {
      const env = getThreadJniEnv();
      if (env.isNull()) return 'fail:no-jni-env';
      installInspectorMsgTap(env);
      gActive = c;
      if (c.isoKey) gStartedIso[c.isoKey] = true;
      let out = 'fail:jstring';
      withJString(env, msg, (jMsg) => {
        gFnNativeSendMsg(env, c.thizRef, ptrToJLong(c.handle), LOGIC_CTX, jMsg);
        clearJniException(env);
        out = 'sent';
      });
      return out;
    } catch (e) {
      return `fail:${e}`;
    }
  },
};
