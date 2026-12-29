/**
 * triggerSearch(searchId, keyword, offset) — 搜索 (异步)
 *   ServiceManager.c(WebSearchServiceInterface).getSearchLogic() → searchLogic
 *   searchLogic.buildQueryModel(Map) → queryModel, NetSceneWebSearch.$new(queryModel) → netScene
 *   MMKernel.getNetSceneQueue().dispatch(netScene) → 派发 CGI，hook netScene.onGYNetEnd 拦截响应
 *
 * fetchPkg — 包下载 (同步, cmd 1713 wxaapp/batchgetwxadownloadurl)
 *   CgiBatchGetPkgDownloadInfo.$new(req, appId)[cgiSyncMethod]() → 同步返回响应
 *   请求: BatchGetWxaDownloadUrlRequest → [GetDownloadUrlReqItem → RequestPackageInfo]
 *   响应: BatchGetWxaDownloadUrlResponse → [GetDownloadUrlRespItem → CDN URL]
 *
 * fetchAppInfo — 元信息 (同步, cmd 1151 wxaattr/wxaattrsync)
 *   CgiWxaAttrSync.$new("", appId, true)[cgiSyncMethod]() → 同步返回 WxaAttrSyncResponse
 *
 * fetchBatchAppInfo — 批量元信息 (同步, cmd 1192 wxaattr/batchwxaattrsync)
 *   CgiBatchWxaAttrSync.$new("") → [setReqMethod](req) 替换请求体 → [cgiSyncMethod]() → 同步返回 BatchWxaAttrSyncResponse
 *   请求: BatchWxaAttrSyncRequest → [WxaAttrSyncSingleReqInfo (appId)]
 *   响应: BatchWxaAttrSyncResponse → [WxaAttrSyncSingleRespInfo (username) → [WxaAttrKeyValue]]
 */
'use strict';

if (typeof SYMBOLS === 'undefined' || !SYMBOLS) {
  throw new Error('SYMBOLS not injected by server.py');
}

const HOOK_DELAY_MS = 2000;

const COMMON = SYMBOLS.common;
const SEARCH = SYMBOLS.search;
const PKG = SYMBOLS.pkg;
const APPINFO = SYMBOLS.appinfo;
const BATCH_APPINFO = SYMBOLS.batchappinfo;

// 运行时状态
let gFactory = null;

let gSearchNetSceneCls = null;
let gNetSceneQueue = null;
let gSearchLogic = null;
const gPendingSearches = {};

let gPkgCgiCls = null;
let gPkgReqCls = null;
let gPkgReqItemCls = null;
let gPkgInfoCls = null;
let gReqSourceCls = null;
let gPkgRespCls = null;
let gPkgRespItemCls = null;

let gAppInfoCgiCls = null;
let gAppInfoRespCls = null;

let gBatchAppInfoCgiCls = null;
let gBatchAppInfoReqCls = null;
let gBatchAppInfoReqItemCls = null;
let gBatchAppInfoRespCls = null;
let gBatchAppInfoRespItemCls = null;
let gAttrItemCls = null;
let gProtoBytesCls = null;

// 常用类缓存（避免热路径重复 Java.use / gFactory.use 堆积 JNI GlobalRef）
let gCgiBackCls = null;
let gLinkedListCls = null;
let gSystemCls = null;
let gHashMapCls = null;
let gUuidCls = null;
let gSearchHelperCls = null;
let gNetSceneBaseCls = null;

function runGc() {
  try {
    if (typeof gc === 'function') gc();
  } catch (_) {}
}

function runSyncRpc(tag, fn) {
  let result = { error: 'not executed' };
  try {
    Java.performNow(() => {
      try {
        result = fn();
      } catch (e) {
        console.log(`${tag} error: ${e.stack || e}`);
        result = { error: String(e) };
      }
    });
  } finally {
    runGc();
  }
  return result;
}

function normalizeAppIds(raw) {
  const list = Array.isArray(raw) ? raw : [raw];
  const appIds = [];
  for (let i = 0; i < list.length; i++) {
    const s = String(list[i] || '').trim();
    if (s) appIds.push(s);
  }
  return appIds;
}

// ClassLoader 查找（Tinker 优先）
function findClassLoader(callback) {
  let found = false;
  let fallback = null;
  Java.enumerateClassLoaders({
    onMatch(loader) {
      if (found) return;
      try { loader.loadClass(SEARCH.netSceneClass); } catch (_) { return; }
      if (loader.toString().indexOf('tinker') >= 0) {
        found = true;
        callback(loader);
      } else if (!fallback) {
        fallback = loader;
      }
    },
    onComplete() {
      if (!found && fallback) {
        found = true;
        callback(fallback);
      } else if (!found) {
        console.log('[hook] classes not found, retry in 5s');
        setTimeout(() => {
          Java.perform(() => { findClassLoader(callback); });
        }, 5000);
      }
    },
  });
}

// 搜索模块初始化
function initSearch() {
  gSearchNetSceneCls = gFactory.use(SEARCH.netSceneClass);
  gHashMapCls = Java.use('java.util.HashMap');
  gUuidCls = Java.use('java.util.UUID');
  gSearchHelperCls = gFactory.use(SEARCH.helperClass);
  gNetSceneBaseCls = gFactory.use(SEARCH.netSceneBaseClass);
  gNetSceneQueue = gFactory.use(SEARCH.kernelClass)[SEARCH.getNetSceneQueueMethod]();
  const serviceRaw = gFactory.use(SEARCH.serviceManagerClass).c(gFactory.use(SEARCH.serviceInterface).class);
  const serviceInst = Java.cast(serviceRaw, gFactory.use(SEARCH.serviceImplClass));
  gSearchLogic = Java.cast(serviceInst[SEARCH.getSearchLogicMethod](), gFactory.use(SEARCH.searchLogicClass));
  if (!gNetSceneQueue || !gSearchLogic) {
    throw new Error(`netSceneQueue=${Boolean(gNetSceneQueue)} searchLogic=${Boolean(gSearchLogic)}`);
  }
  installResponseHook();
}

// 包下载模块初始化
function initPkg() {
  gPkgCgiCls = gFactory.use(PKG.cgiClass);
  gPkgReqCls = gFactory.use(PKG.reqClass);
  gPkgReqItemCls = gFactory.use(PKG.reqItemClass);
  gPkgInfoCls = gFactory.use(PKG.pkgInfoClass);
  gReqSourceCls = gFactory.use(PKG.reqSourceClass);
  gPkgRespCls = gFactory.use(PKG.respClass);
  gPkgRespItemCls = gFactory.use(PKG.respItemClass);
}

// appinfo 模块初始化
function initAppInfo() {
  gAppInfoCgiCls = gFactory.use(APPINFO.cgiClass);
  gAppInfoRespCls = gFactory.use(APPINFO.respClass);
}

// 批量 appinfo 模块初始化
function initBatchAppInfo() {
  gBatchAppInfoCgiCls = gFactory.use(BATCH_APPINFO.cgiClass);
  gBatchAppInfoReqCls = gFactory.use(BATCH_APPINFO.reqClass);
  gBatchAppInfoReqItemCls = gFactory.use(BATCH_APPINFO.reqItemClass);
  gBatchAppInfoRespCls = gFactory.use(BATCH_APPINFO.respClass);
  gBatchAppInfoRespItemCls = gFactory.use(BATCH_APPINFO.respItemClass);
  gProtoBytesCls = gFactory.use(COMMON.protoBytesClass);
}

// 统一初始化入口
function initialize(loader) {
  gFactory = Java.ClassFactory.get(loader);
  gCgiBackCls = gFactory.use(COMMON.cgiBackClass);
  gLinkedListCls = Java.use('java.util.LinkedList');
  gSystemCls = Java.use('java.lang.System');
  gAttrItemCls = gFactory.use(APPINFO.attrItemClass);
  const errors = {};
  const modules = [
    ['search', initSearch],
    ['pkg', initPkg],
    ['appinfo', initAppInfo],
    ['batchappinfo', initBatchAppInfo],
  ];
  for (let i = 0; i < modules.length; i++) {
    try {
      modules[i][1]();
    } catch (e) {
      errors[modules[i][0]] = String(e.stack || e);
    }
  }
  send({ type: 'init', ok: Object.keys(errors).length === 0, errors });
}

// 搜索响应 Hook
function installResponseHook() {
  gSearchNetSceneCls.onGYNetEnd.implementation = function (netId, errType, errCode, errMsg, rr, cookie) {
    const hash = gSystemCls.identityHashCode(this);
    const searchId = gPendingSearches[hash];
    if (!searchId) {
      this.onGYNetEnd(netId, errType, errCode, errMsg, rr, cookie);
      return;
    }
    delete gPendingSearches[hash];
    this.onGYNetEnd(netId, errType, errCode, errMsg, rr, cookie);

    if (errType !== 0 || errCode !== 0) {
      send({
        type: 'searchResult',
        searchId,
        error: `CGI err=${errType}/${errCode} ${errMsg}`,
      });
      return;
    }
    try {
      const respField = this.getClass().getDeclaredField(SEARCH.respField);
      respField.setAccessible(true);
      const resp = respField.get(this);
      if (!resp) {
        send({ type: 'searchResult', searchId, error: 'response null' });
        return;
      }
      const jsonField = resp.getClass().getDeclaredField(SEARCH.jsonField);
      jsonField.setAccessible(true);
      const jsonStr = jsonField.get(resp);
      if (!jsonStr) {
        send({ type: 'searchResult', searchId, error: 'json null' });
        return;
      }
      send({ type: 'searchResult', searchId, json: String(jsonStr) });
    } catch (e) {
      send({ type: 'searchResult', searchId, error: String(e) });
    }
  };
}

// Frida UTF-8 修复
function fixUtf8(garbled) {
  const bytes = [];
  for (let idx = 0; idx < garbled.length; idx++) {
    const c = garbled.charCodeAt(idx);
    if (c > 255) return garbled;
    bytes.push(c);
  }
  let result = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) {
      result += String.fromCharCode(b);
      i++;
    } else if (b < 0xE0) {
      result += String.fromCharCode(((b & 0x1F) << 6) | (bytes[i + 1] & 0x3F));
      i += 2;
    } else if (b < 0xF0) {
      result += String.fromCharCode(((b & 0x0F) << 12) | ((bytes[i + 1] & 0x3F) << 6) | (bytes[i + 2] & 0x3F));
      i += 3;
    } else {
      let cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3F) << 12) | ((bytes[i + 2] & 0x3F) << 6) | (bytes[i + 3] & 0x3F);
      cp -= 0x10000;
      result += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      i += 4;
    }
  }
  return result;
}

// 搜索：派发 CGI (异步，结果由 installResponseHook 经 send 回传)
function doTriggerSearch(keywordRaw, offset, searchId) {
  try {
    const keyword = fixUtf8(keywordRaw);
    const map = gHashMapCls.$new();
    map.put('query', keyword);
    map.put('offset', String(offset));
    map.put('scene', '20');
    map.put('sessionId', gSearchHelperCls[SEARCH.sessionIdMethod](20));
    map.put('type', '262208');
    map.put('isHomePage', 'false');
    map.put('sceneActionType', '1');
    map.put('webview_instance_id', '-1');
    map.put('isWeAppMore', '0');
    map.put('searchId', gUuidCls.randomUUID().toString());
    map.put('requestId', '');
    map.put('subSessionId', '');

    const queryModel = gSearchLogic[SEARCH.buildQueryModelMethod](map);
    const netScene = gSearchNetSceneCls.$new(queryModel);
    const idHash = gSystemCls.identityHashCode(netScene);
    gPendingSearches[idHash] = searchId;

    const netSceneBase = Java.cast(netScene, gNetSceneBaseCls);
    const ok = gNetSceneQueue[SEARCH.dispatchMethod](netSceneBase);
    if (!ok) {
      delete gPendingSearches[idHash];
      send({ type: 'searchResult', searchId, error: 'dispatch returned false' });
    }
  } catch (e) {
    console.log(`[search] error: ${e.stack || e}`);
    send({ type: 'searchResult', searchId, error: String(e) });
  }
}

// 公共响应工具
function reflectGet(obj, name) {
  const f = obj.getClass().getDeclaredField(name);
  f.setAccessible(true);
  return f.get(obj);
}

// 从 modelbase.f 中取出响应 protobuf (字段 d) 并 cast 为 cls
function unwrapResp(resultObj, cls) {
  let d = null;
  try {
    d = Java.cast(resultObj, gCgiBackCls).d.value;
  } catch (_) {}
  if (!d) {
    try { d = reflectGet(resultObj, 'd'); } catch (_) {}
  }
  if (!d) return null;
  try { return Java.cast(d, cls); } catch (_) { return null; }
}

function readCgiError(resultObj) {
  let errType = 0;
  let errCode = 0;
  let errMsg = '';
  try {
    const cgiBack = Java.cast(resultObj, gCgiBackCls);
    if (cgiBack.a.value !== null && cgiBack.a.value !== undefined) errType = parseInt(String(cgiBack.a.value), 10);
    if (cgiBack.b.value !== null && cgiBack.b.value !== undefined) errCode = parseInt(String(cgiBack.b.value), 10);
    if (cgiBack.c.value !== null && cgiBack.c.value !== undefined) errMsg = String(cgiBack.c.value);
  } catch (_) {
    try {
      const et = reflectGet(resultObj, 'a');
      if (et !== null) errType = parseInt(String(et), 10);
    } catch (_) {}
    try {
      const ec = reflectGet(resultObj, 'b');
      if (ec !== null) errCode = parseInt(String(ec), 10);
    } catch (_) {}
    try {
      const em = reflectGet(resultObj, 'c');
      if (em !== null) errMsg = String(em);
    } catch (_) {}
  }
  if (errType !== 0 || errCode !== 0) {
    return {
      error: `CGI err=${errType}/${errCode}${errMsg ? ` ${errMsg}` : ''}`,
      cgiErrType: errType,
      cgiErrCode: errCode,
    };
  }
  return null;
}

// 包下载：构建请求 & 解析响应
function buildPkgRequest(appIds, opts) {
  opts = opts || {};
  const pkgType = (opts.packageType !== undefined && opts.packageType !== null) ? opts.packageType : 0;
  const modName = (opts.module !== undefined && opts.module !== null && opts.module !== '')
    ? String(opts.module) : null;
  const encrypt = (opts.encrypt !== undefined && opts.encrypt !== null) ? opts.encrypt : 0;
  const version = (opts.version !== undefined && opts.version !== null) ? opts.version : 0;

  const req = gPkgReqCls.$new();
  let list = req.d.value;
  if (list === null) {
    list = gLinkedListCls.$new();
    req.d.value = list;
  }

  for (let i = 0; i < appIds.length; i++) {
    const pkgInfo = gPkgInfoCls.$new();
    pkgInfo.d.value = appIds[i];
    if (modName !== null) {
      pkgInfo.f.value = modName;
    }
    pkgInfo.g.value = pkgType;
    pkgInfo.h.value = 0;

    const reqItem = gPkgReqItemCls.$new();
    reqItem.d.value = pkgInfo;
    reqItem.f.value = encrypt;
    reqItem.g.value = version;
    reqItem.h.value = (version === 0);
    reqItem.i.value = false;

    list.add(reqItem);
  }

  req.e.value = 0;

  const reqSource = gReqSourceCls.$new();
  reqSource.f.value = 1;
  req.f.value = reqSource;
  return req;
}

function findPkgRespInResult(resultObj) {
  const direct = unwrapResp(resultObj, gPkgRespCls);
  if (direct) return direct;
  const fields = resultObj.getClass().getDeclaredFields();
  for (let i = 0; i < fields.length; i++) {
    fields[i].setAccessible(true);
    try {
      const val = fields[i].get(resultObj);
      if (val === null) continue;
      return Java.cast(val, gPkgRespCls);
    } catch (_) {}
  }
  return null;
}

function extractPkgResult(resultObj) {
  if (!resultObj) return { error: 'CGI returned null', packages: [] };

  const cgiErr = readCgiError(resultObj);
  if (cgiErr) {
    cgiErr.packages = [];
    return cgiErr;
  }

  const resp = findPkgRespInResult(resultObj);
  if (!resp) return { error: 'could not locate response object', packages: [] };

  let list;
  try { list = resp.d.value; } catch (_) {
    list = reflectGet(resp, 'd');
  }
  if (!list) {
    return { packages: [] };
  }

  const packages = [];
  const size = list.size();
  for (let i = 0; i < size; i++) {
    const item = Java.cast(list.get(i), gPkgRespItemCls);
    const pkg = {};
    try { pkg.errCode = item.d.value; } catch (_) {}
    try { const u = item.e.value; if (u) pkg.url = String(u); } catch (_) {}
    try { const m = item.f.value; if (m) pkg.md5 = String(m); } catch (_) {}
    // g = URL 过期时间 (如 10800s), h = 真实小程序版本号 (app_version)
    try { pkg.version = item.h.value; } catch (_) {}
    try { pkg.expireTime = item.g.value; } catch (_) {}
    try {
      const pkgInfo = item.n.value;
      if (pkgInfo) {
        const pkgInfoCast = Java.cast(pkgInfo, gPkgInfoCls);
        const aid = pkgInfoCast.d.value; if (aid) pkg.appId = String(aid);
        const mod = pkgInfoCast.f.value; if (mod) pkg.module = String(mod);
        pkg.packageType = pkgInfoCast.g.value;
      }
    } catch (_) {}
    packages.push(pkg);
  }
  return { packages };
}

function doFetchPkg(appIds, opts) {
  const req = buildPkgRequest(appIds, opts);
  const cgi = gPkgCgiCls.$new(req, appIds.length === 1 ? appIds[0] : '');
  const result = cgi[COMMON.cgiSyncMethod]();
  return extractPkgResult(result);
}

// appinfo 公共：解析属性列表
// 属性条目列表 (d=name, e=value) → [{name, value}]
function readAttrs(list) {
  const attrs = [];
  if (!list) return attrs;
  const size = list.size();
  for (let i = 0; i < size; i++) {
    const attrItem = Java.cast(list.get(i), gAttrItemCls);
    attrs.push({ name: String(attrItem.d.value || ''), value: String(attrItem.e.value || '') });
  }
  return attrs;
}

// appinfo CGI (cmd 1151 wxaattr/wxaattrsync)
function doFetchAppInfo(appId) {
  // CgiWxaAttrSync(username, appId, cleanUpdate) — username 传空，cleanUpdate=true 强制刷新
  const cgi = gAppInfoCgiCls.$new('', appId, true);
  const resultObj = cgi[COMMON.cgiSyncMethod]();
  if (!resultObj) return { error: 'CGI returned null' };

  const cgiErr = readCgiError(resultObj);
  if (cgiErr) return cgiErr;

  const resp = unwrapResp(resultObj, gAppInfoRespCls);
  if (!resp) return { error: 'could not locate appinfo response' };

  return { attrs: readAttrs(resp.e.value) };
}

// 批量 appinfo CGI (cmd 1192 wxaattr/batchwxaattrsync)
function doFetchBatchAppInfo(appIds) {
  // 请求体与 JsApiBatchGetContact 一致：单项只填 appId，
  // syncVersion 填空字节使服务端返回全量属性；scene=107 (WXA_PLUGIN_JSAPI)
  const req = gBatchAppInfoReqCls.$new();
  req.e.value = 107;
  const reqList = req.d.value;
  const emptyBytes = gProtoBytesCls.$new(Java.array('byte', []), 0, 0);
  for (let i = 0; i < appIds.length; i++) {
    const reqItem = gBatchAppInfoReqItemCls.$new();
    reqItem.f.value = appIds[i];
    reqItem.e.value = emptyBytes;
    reqList.add(reqItem);
  }

  // 两个构造器都不支持按 appId 组包，构造后调用 setReqMethod(req) 替换请求体
  const cgi = gBatchAppInfoCgiCls.$new('');
  cgi[BATCH_APPINFO.setReqMethod](req);
  const resultObj = cgi[COMMON.cgiSyncMethod]();
  if (!resultObj) return { error: 'CGI returned null' };

  const cgiErr = readCgiError(resultObj);
  if (cgiErr) return cgiErr;

  const resp = unwrapResp(resultObj, gBatchAppInfoRespCls);
  if (!resp) return { error: 'could not locate batchappinfo response' };

  const items = [];
  const list = resp.d.value;
  if (list) {
    const size = list.size();
    for (let j = 0; j < size; j++) {
      const respItem = Java.cast(list.get(j), gBatchAppInfoRespItemCls);
      items.push({ username: String(respItem.d.value || ''), attrs: readAttrs(respItem.f.value) });
    }
  }
  return { items };
}

// RPC 导出
rpc.exports = {
  triggerSearch(searchId, keyword, offset) {
    Java.performNow(() => {
      doTriggerSearch(keyword, offset || 0, searchId);
    });
    return { searchId };
  },

  fetchPkg(appIdRaw, opts) {
    const appIds = normalizeAppIds(appIdRaw);
    if (appIds.length === 0) return { error: 'appId is required' };

    return runSyncRpc('[pkg]', () => doFetchPkg(appIds, opts));
  },

  fetchAppInfo(appIdRaw) {
    const appId = String(appIdRaw || '').trim();
    if (!appId) return { error: 'appId is required' };

    return runSyncRpc('[appinfo]', () => doFetchAppInfo(appId));
  },

  fetchBatchAppInfo(appIdRaw) {
    const appIds = normalizeAppIds(appIdRaw);
    if (appIds.length === 0) return { error: 'appId is required' };

    return runSyncRpc('[batchappinfo]', () => doFetchBatchAppInfo(appIds));
  },
};

// 入口
Java.perform(() => {
  console.log(`hook loads in ${HOOK_DELAY_MS}ms...`);
  setTimeout(() => {
    Java.perform(() => { findClassLoader(initialize); });
  }, HOOK_DELAY_MS);
});
