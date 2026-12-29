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

const _convBuf = Memory.alloc(8);
const _ptrOut = Memory.alloc(Process.pointerSize);

function copyPtr(v) {
  if (!v) return NULL;
  if (v instanceof NativePointer) {
    try { return ptr(v.toString()); } catch (e) { return NULL; }
  }
  try {
    _convBuf.writeS64(int64(String(v)));
    return ptr(_convBuf.readPointer().toString());
  } catch (e) {
    try { return ptr(String(v)); } catch (e2) { return NULL; }
  }
}

function ptrToJLong(p) {
  const np = copyPtr(p);
  if (np.isNull()) return int64(0);
  if (Process.pointerSize === 8) {
    _convBuf.writePointer(np);
    return _convBuf.readS64();
  }
  return int64(np.toUInt32());
}

function ptrKey(v) {
  const p = copyPtr(v);
  return p.isNull() ? '' : p.toString();
}

const NEG_ONE_PTR = copyPtr(-1);

// Standard JNINativeInterface_ / JNIInvokeInterface_ vtable helpers.
let g_jvm = NULL;
const _jniCache = {};
let _jniTable = NULL;

function jniFn(env, idx, ret, argTypes) {
  const table = env.readPointer();
  if (!_jniTable.equals(table)) {
    _jniTable = copyPtr(table);
    for (const k in _jniCache) delete _jniCache[k];
  }
  let fn = _jniCache[idx];
  if (!fn) {
    fn = new NativeFunction(table.add(idx * Process.pointerSize).readPointer(), ret, argTypes);
    _jniCache[idx] = fn;
  }
  return fn;
}

function clearJniException(env) {
  const ExceptionCheck = jniFn(env, 228, 'uint8', ['pointer']);
  if (ExceptionCheck(env)) {
    const ExceptionClear = jniFn(env, 17, 'void', ['pointer']);
    ExceptionClear(env);
    return true;
  }
  return false;
}

function captureJavaVM(env) {
  if (!g_jvm.isNull() || !env || env.isNull()) return;
  try {
    const GetJavaVM = jniFn(env, 219, 'int', ['pointer', 'pointer']);
    _ptrOut.writePointer(NULL);
    if (GetJavaVM(env, _ptrOut) === 0) {
      g_jvm = copyPtr(_ptrOut.readPointer());
    }
  } catch (e) {}
}

function getThreadJniEnv() {
  if (g_jvm.isNull()) {
    const fnGetVms = Module.findExportByName('libart.so', 'JNI_GetCreatedJavaVMs')
      || Module.findExportByName(null, 'JNI_GetCreatedJavaVMs');
    if (fnGetVms) {
      try {
        const countOut = Memory.alloc(4);
        const GetVMs = new NativeFunction(fnGetVms, 'int', ['pointer', 'int', 'pointer']);
        _ptrOut.writePointer(NULL);
        if (GetVMs(_ptrOut, 1, countOut) === 0) {
          g_jvm = copyPtr(_ptrOut.readPointer());
        }
      } catch (e) {}
    }
  }
  if (g_jvm.isNull()) return NULL;
  const vmTable = g_jvm.readPointer();
  const GetEnv = new NativeFunction(
    vmTable.add(6 * Process.pointerSize).readPointer(), 'int', ['pointer', 'pointer', 'int']
  );
  _ptrOut.writePointer(NULL);
  if (GetEnv(g_jvm, _ptrOut, JNI_VERSION_1_6) === 0) {
    return copyPtr(_ptrOut.readPointer());
  }
  const AttachAsDaemon = new NativeFunction(
    vmTable.add(7 * Process.pointerSize).readPointer(), 'int', ['pointer', 'pointer', 'pointer']
  );
  _ptrOut.writePointer(NULL);
  if (AttachAsDaemon(g_jvm, _ptrOut, NULL) === 0) {
    return copyPtr(_ptrOut.readPointer());
  }
  return NULL;
}

function newGlobalRef(env, obj) {
  if (!env || env.isNull() || !obj || obj.isNull()) return NULL;
  const NewGlobalRef = jniFn(env, 21, 'pointer', ['pointer', 'pointer']);
  const ref = copyPtr(NewGlobalRef(env, obj));
  clearJniException(env);
  return ref;
}

function deleteGlobalRef(env, gref) {
  if (!env || env.isNull() || !gref || gref.isNull()) return;
  const DeleteGlobalRef = jniFn(env, 22, 'void', ['pointer', 'pointer']);
  DeleteGlobalRef(env, gref);
  clearJniException(env);
}

function deleteLocalRef(env, lref) {
  if (!env || env.isNull() || !lref || lref.isNull()) return;
  const DeleteLocalRef = jniFn(env, 23, 'void', ['pointer', 'pointer']);
  DeleteLocalRef(env, lref);
}

function isSameObject(env, a, b) {
  if (!env || env.isNull()) return false;
  const IsSameObject = jniFn(env, 24, 'uint8', ['pointer', 'pointer', 'pointer']);
  return IsSameObject(env, a || NULL, b || NULL) !== 0;
}

function withJString(env, str, fn) {
  const s = String(str === undefined || str === null ? '' : str);
  const buf = Memory.allocUtf16String(s);
  const NewString = jniFn(env, 163, 'pointer', ['pointer', 'pointer', 'int']);
  const jstr = copyPtr(NewString(env, buf, s.length));
  if (clearJniException(env) || jstr.isNull()) return undefined;
  try {
    return fn(jstr);
  } finally {
    deleteLocalRef(env, jstr);
  }
}

function readJString(env, jstr) {
  if (!env || env.isNull() || !jstr || jstr.isNull()) return '';
  const GetStringLength = jniFn(env, 164, 'int', ['pointer', 'pointer']);
  const len = GetStringLength(env, jstr);
  if (clearJniException(env) || len <= 0) return '';
  const GetStringChars = jniFn(env, 165, 'pointer', ['pointer', 'pointer', 'pointer']);
  const ReleaseStringChars = jniFn(env, 166, 'void', ['pointer', 'pointer', 'pointer']);
  const chars = GetStringChars(env, jstr, NULL);
  if (clearJniException(env) || chars.isNull()) return '';
  try {
    return chars.readUtf16String(len);
  } finally {
    ReleaseStringChars(env, jstr, chars);
    clearJniException(env);
  }
}

// Persistent C strings for JNI field/method lookups.
const _strEnableInspector = Memory.allocUtf8String('enableInspector');
const _strBoolSig = Memory.allocUtf8String('Z');
const _strOnInspectorMsg = Memory.allocUtf8String('onInspectorMsg');
const _strOnInspectorMsgSig = Memory.allocUtf8String('(ILjava/lang/String;)V');

const inspectorMids = {};
let inspectorMidCount = 0;
let inspectorTapInstalled = false;

function captureInspectorMid(env, thiz) {
  if (!env || env.isNull() || !thiz || thiz.isNull()) return;
  const GetObjectClass = jniFn(env, 31, 'pointer', ['pointer', 'pointer']);
  const GetMethodID = jniFn(env, 33, 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
  const cls = GetObjectClass(env, thiz);
  if (clearJniException(env) || cls.isNull()) return;
  try {
    const mid = GetMethodID(env, cls, _strOnInspectorMsg, _strOnInspectorMsgSig);
    if (clearJniException(env) || mid.isNull()) return;
    const key = mid.toString();
    if (!inspectorMids[key]) {
      inspectorMids[key] = true;
      inspectorMidCount++;
    }
  } finally {
    deleteLocalRef(env, cls);
  }
}

function forceEnableInspector(env, params) {
  if (!env || env.isNull() || !params || params.isNull()) return false;
  const GetObjectClass = jniFn(env, 31, 'pointer', ['pointer', 'pointer']);
  const GetFieldID = jniFn(env, 94, 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
  const SetBooleanField = jniFn(env, 105, 'void', ['pointer', 'pointer', 'pointer', 'uint8']);

  const cls = GetObjectClass(env, params);
  if (clearJniException(env) || cls.isNull()) return false;
  try {
    const fid = GetFieldID(env, cls, _strEnableInspector, _strBoolSig);
    if (clearJniException(env) || fid.isNull()) return false;
    SetBooleanField(env, params, fid, 1);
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

const candidates = [];
const byHandle = {};

const subctxs = [];
const byKey = {};
const subCount = {};
const notifiedPtrs = {};
const notifiedIso = {};
const startedIso = {};
let active = null;

let fnNativeStartInspector = null;
let fnNativeNotifyCtx = null;
let fnNativeSendMsg = null;
let fnV8GetIsolatePtr = null;

function installInspectorMsgTap(env) {
  if (inspectorTapInstalled || !env || env.isNull()) return inspectorTapInstalled;
  const table = env.readPointer();
  const addrCallVoidV = table.add(62 * Process.pointerSize).readPointer();
  const addrCallVoidA = table.add(63 * Process.pointerSize).readPointer();

  if (addrCallVoidV && !addrCallVoidV.isNull()) {
    Interceptor.attach(addrCallVoidV, {
      onEnter(args) {
        if (!inspectorMidCount || !inspectorMids[args[2].toString()]) return;
        const e = args[0];
        if (active && !active.thizRef.isNull() && !isSameObject(e, args[1], active.thizRef)) return;
        const parsed = readVaIntAndPtr(args[3]);
        if (!parsed) return;
        const msg = readJString(e, parsed.jstr);
        send({ __cdp: true, ctx: parsed.id, msg: msg });
        this.doFlush = true;
        this.env = copyPtr(e);
      },
      onLeave() {
        if (this.doFlush) {
          try { flush(this.env); } catch (e) {}
        }
      },
    });
    inspectorTapInstalled = true;
  }

  if (addrCallVoidA && !addrCallVoidA.isNull() && !addrCallVoidA.equals(addrCallVoidV)) {
    try {
      Interceptor.attach(addrCallVoidA, {
        onEnter(args) {
          if (!inspectorMidCount || !inspectorMids[args[2].toString()]) return;
          const e = args[0];
          if (active && !active.thizRef.isNull() && !isSameObject(e, args[1], active.thizRef)) return;
          const jvals = args[3];
          if (jvals.isNull()) return;
          const id = jvals.readS32();
          const jstr = jvals.add(8).readPointer();
          const msg = readJString(e, jstr);
          send({ __cdp: true, ctx: id, msg: msg });
          this.doFlush = true;
          this.env = copyPtr(e);
        },
        onLeave() {
          if (this.doFlush) {
            try { flush(this.env); } catch (e) {}
          }
        },
      });
    } catch (e) {}
  }

  return inspectorTapInstalled;
}

function upsertByHandle(handleVal, opts) {
  const hPtr = copyPtr(handleVal);
  const hKey = ptrKey(hPtr);
  if (!hKey) return null;
  opts = opts || {};

  let idx = byHandle[hKey];
  let c;
  if (idx === undefined) {
    idx = candidates.length;
    byHandle[hKey] = idx;
    c = {
      idx: idx,
      thizRef: NULL,
      handle: hPtr,
      handleKey: hKey,
      isolate: NULL,
      isoKey: '',
      mainCtx: NULL,
      mainCtxKey: '',
      bound: false,
      inspectorEnabled: false,
      destroyed: false,
    };
    candidates.push(c);
  } else {
    c = candidates[idx];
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
  if (opts.inspectorEnabled) c.inspectorEnabled = true;
  return c;
}

function markDestroyed(env, handleVal) {
  const hKey = ptrKey(handleVal);
  if (!hKey) return;
  const idx = byHandle[hKey];
  if (idx === undefined) return;
  const c = candidates[idx];
  c.destroyed = true;
  c.bound = false;
  if (!c.thizRef.isNull() && env && !env.isNull()) {
    try { deleteGlobalRef(env, c.thizRef); } catch (e) {}
    c.thizRef = NULL;
  }
  if (active === c) active = null;
}

function recordCtx(isoVal, ctxVal) {
  const iso = copyPtr(isoVal);
  const ctx = copyPtr(ctxVal);
  const isoKey = ptrKey(iso);
  const ctxKey = ptrKey(ctx);
  if (!isoKey || !ctxKey) return null;
  const key = isoKey + ':' + ctxKey;
  if (byKey[key]) return byKey[key];
  const rec = { key: key, iso: iso, isoKey: isoKey, ctx: ctx, ctxKey: ctxKey, name: null };
  subctxs.push(rec);
  byKey[key] = rec;
  return rec;
}

function removeCtx(isoVal, ctxVal) {
  const isoKey = ptrKey(isoVal);
  const ctxKey = ptrKey(ctxVal);
  if (!isoKey || !ctxKey) return;
  const key = isoKey + ':' + ctxKey;
  delete byKey[key];
  delete notifiedPtrs[key];
  for (let i = subctxs.length - 1; i >= 0; i--) {
    if (subctxs[i].key === key) subctxs.splice(i, 1);
  }
}

function pendingSubctxsFor(c) {
  if (!c || !c.isoKey) return [];
  const mainKey = c.mainCtxKey;
  const out = [];
  for (let i = 0; i < subctxs.length; i++) {
    const s = subctxs[i];
    if (s.isoKey !== c.isoKey) continue;
    if (mainKey && s.ctxKey === mainKey) continue;
    out.push(s);
  }
  return out;
}

function notifyOneContext(env, c, s) {
  if (!c || c.destroyed || c.handle.isNull() || !fnNativeNotifyCtx || !env || env.isNull()) {
    return false;
  }
  if (!s.name) {
    subCount[s.isoKey] = (subCount[s.isoKey] || 0) + 1;
    s.name = 'SubContext-' + subCount[s.isoKey];
  }
  let ok = false;
  withJString(env, s.name, function (jName) {
    fnNativeNotifyCtx(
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

let _flushing = false;
function flush(envHint) {
  if (_flushing) return 0;
  const c = active;
  if (!c || c.destroyed || !c.isoKey || !startedIso[c.isoKey]) return 0;
  const mainKey = c.mainCtxKey;
  let count = 0;
  _flushing = true;
  try {
    const env = (envHint && !envHint.isNull()) ? envHint : getThreadJniEnv();
    if (!env || env.isNull()) return 0;
    for (let i = 0; i < subctxs.length; i++) {
      const s = subctxs[i];
      if (s.isoKey !== c.isoKey) continue;
      if (mainKey && s.ctxKey === mainKey) continue;
      if (notifiedPtrs[s.key]) continue;
      notifiedPtrs[s.key] = true;
      try {
        if (notifyOneContext(env, c, s)) {
          notifiedPtrs[s.key] = s.name;
          notifiedIso[c.isoKey] = s.name;
          count++;
        } else {
          delete notifiedPtrs[s.key];
        }
      } catch (e) {
        delete notifiedPtrs[s.key];
      }
    }
  } finally {
    _flushing = false;
  }
  return count;
}

function resolveIsolateFromV8Runtime(env, thiz, rtPtr) {
  const rt = copyPtr(rtPtr);
  if (rt.isNull()) return NULL;
  if (fnV8GetIsolatePtr && env && !env.isNull()) {
    try {
      const isoJ = fnV8GetIsolatePtr(env, thiz || NULL, ptrToJLong(rt));
      const iso = copyPtr(isoJ);
      if (!iso.isNull() && !iso.equals(NEG_ONE_PTR)) return iso;
    } catch (e) {}
  }
  try { return copyPtr(rt.readPointer()); } catch (e) { return NULL; }
}

let mmv8Hooked = false;
function tryHookMmv8() {
  if (mmv8Hooked) return true;
  const mod = Process.findModuleByName(MMJ2V8_LIB);
  if (!mod) return false;
  const addrCreateCtx = mod.findExportByName(SYM_V8_CREATE_CTX);
  if (!addrCreateCtx) return false;
  const addrGetIso = mod.findExportByName(SYM_V8_GET_ISO);
  if (addrGetIso) {
    fnV8GetIsolatePtr = new NativeFunction(addrGetIso, 'int64', ['pointer', 'pointer', 'int64']);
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
      if (rec && startedIso[rec.isoKey]) {
        try { flush(this.env); } catch (e) {}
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
        } catch (e) {}
      },
    });
  }

  mmv8Hooked = true;
  return true;
}

let nativeHooked = false;
function tryHookWxa() {
  if (nativeHooked) return true;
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
    fnNativeStartInspector = new NativeFunction(addrStart, 'void', ['pointer', 'pointer', 'int64', 'int']);
  }
  if (addrNotifyCtx) {
    fnNativeNotifyCtx = new NativeFunction(
      addrNotifyCtx, 'void', ['pointer', 'pointer', 'int64', 'int64', 'int64', 'pointer']
    );
  }
  if (addrSendMsg) {
    fnNativeSendMsg = new NativeFunction(addrSendMsg, 'void', ['pointer', 'pointer', 'int64', 'int', 'pointer']);
  }

  Interceptor.attach(addrCreate, {
    onEnter(args) {
      const env = copyPtr(args[0]);
      this.env = env;
      this.enabled = false;
      this.thizRef = NULL;
      try {
        captureJavaVM(env);
        captureInspectorMid(env, args[1]);
        this.enabled = forceEnableInspector(env, args[2]);
        this.thizRef = newGlobalRef(env, args[1]);
      } catch (e) {}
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
        inspectorEnabled: this.enabled,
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
          const existingIdx = byHandle[ptrKey(this.handle)];
          if (existingIdx === undefined || candidates[existingIdx].thizRef.isNull()) {
            this.thizRef = newGlobalRef(env, args[1]);
          }
        } catch (e) {}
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
        try { markDestroyed(args[0], args[2]); } catch (e) {}
      },
    });
  }

  nativeHooked = true;
  return true;
}

(function boot() {
  tryHookMmv8();
  tryHookWxa();
  if (mmv8Hooked && nativeHooked) return;

  const dlListeners = [];
  let timer = null;

  function checkAllDone() {
    if (mmv8Hooked && nativeHooked) {
      while (dlListeners.length > 0) {
        const l = dlListeners.pop();
        try { l.detach(); } catch (e) {}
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
  ['android_dlopen_ext', 'dlopen'].forEach(function (sym) {
    const dl = Module.findExportByName(null, sym);
    if (!dl) return;
    const key = dl.toString();
    if (seenDlAddrs[key]) return;
    seenDlAddrs[key] = true;
    try {
      dlListeners.push(Interceptor.attach(dl, {
        onEnter(args) {
          try { this.path = args[0].readCString(); } catch (e) { this.path = null; }
        },
        onLeave() {
          const p = this.path;
          if (!p) return;
          if (!mmv8Hooked && p.indexOf('mmj2v8') !== -1) tryHookMmv8();
          if (!nativeHooked && p.indexOf('wxa-runtime-binding') !== -1) tryHookWxa();
          checkAllDone();
        },
      }));
    } catch (e) {}
  });

  let ticks = 0;
  timer = setInterval(function () {
    if (!mmv8Hooked) tryHookMmv8();
    if (!nativeHooked) tryHookWxa();
    if (checkAllDone() || ++ticks > 60) {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    }
  }, 500);
})();

rpc.exports = {
  renotify: function (idx) {
    const c = candidates[idx];
    if (!c || c.destroyed || c.handle.isNull()) return { pending: 0, names: [] };
    active = c;
    if (c.isoKey) startedIso[c.isoKey] = true;
    try {
      const env = getThreadJniEnv();
      if (!env.isNull()) installInspectorMsgTap(env);
    } catch (e) {}
    const pending = pendingSubctxsFor(c);
    return {
      pending: pending.length,
      names: pending.map(function (s) { return s.name || s.ctxKey; }),
    };
  },
  info: function () {
    return candidates.map(function (c, i) {
      const ctxName = (c.isoKey && notifiedIso[c.isoKey]) || null;
      const subCountForIso = pendingSubctxsFor(c).length;
      return {
        i: i,
        handle: c.handleKey || '0x0',
        isolate: c.isoKey || '0',
        mainCtx: c.mainCtxKey || '0',
        bound: !!(c.bound && !c.destroyed && !c.handle.isNull() && c.isoKey),
        inspectorEnabled: !!c.inspectorEnabled,
        destroyed: !!c.destroyed,
        notified: !!ctxName,
        ctxName: ctxName,
        subctxCount: subCountForIso,
      };
    });
  },
  start: function (idx) {
    const c = candidates[idx];
    if (!c) return 'no-candidate';
    if (c.destroyed || c.handle.isNull()) return 'destroyed';
    if (!fnNativeStartInspector) return 'fail:no-start-fn';
    try {
      const env = getThreadJniEnv();
      if (env.isNull()) return 'fail:no-jni-env';
      installInspectorMsgTap(env);
      active = c;
      if (c.isoKey) startedIso[c.isoKey] = true;
      fnNativeStartInspector(env, c.thizRef, ptrToJLong(c.handle), LOGIC_CTX);
      clearJniException(env);
      // Do NOT call `flush()` on the RPC thread: `JSRuntimeLooper` holds `v8::Locker`
      // permanently, so `nativeNotifyContextCreated` must only run on the JS thread
      // (triggered automatically inside `onInspectorMsg` and `_1createContext.onLeave`).
      return 'started';
    } catch (e) {
      return 'fail:' + e;
    }
  },
  send: function (idx, msg) {
    const c = candidates[idx];
    if (!c) return 'no-candidate';
    if (c.destroyed || c.handle.isNull()) return 'destroyed';
    if (!fnNativeSendMsg) return 'fail:no-send-fn';
    try {
      const env = getThreadJniEnv();
      if (env.isNull()) return 'fail:no-jni-env';
      installInspectorMsgTap(env);
      let out = 'fail:jstring';
      withJString(env, msg, function (jMsg) {
        fnNativeSendMsg(env, c.thizRef, ptrToJLong(c.handle), LOGIC_CTX, jMsg);
        clearJniException(env);
        out = 'sent';
      });
      return out;
    } catch (e) {
      return 'fail:' + e;
    }
  },
};
