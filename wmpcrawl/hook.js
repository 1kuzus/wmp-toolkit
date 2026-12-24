/**
 * 微信 8.0.65
 *
 * triggerSearch(searchId, keyword, offset) — 搜索 (异步)
 *   ow4.n0.c(ti4.t0.class).Aa() → d0
 *   d0.b(Map) → l1, ti4.q1.$new(l1) → q1
 *   dh0.j1.d().g(q1) → 派发 CGI，hook q1.onGYNetEnd 拦截响应
 *
 * fetchPkg — 包下载 (同步)
 *   appbrand.appcache.t.$new(ne, appId).q() → 同步返回响应
 *   请求: fs4.ne → [fs4.k63 → fs4.wg5]
 *   响应: fs4.oe → [fs4.l63 → CDN URL]
 *
 * fetchAppinfo — 元信息 (同步, cmd 1151 wxaattr/wxaattrsync)
 *   v21.z0.$new("", appId, true).q() → 同步返回 fs4.y27
 *
 * fetchBatchAppinfo — 批量元信息 (同步, cmd 1192 wxaattr/batchwxaattrsync)
 *   v21.x0.$new("") → .C(hg) 替换请求体 → .q() → 同步返回 fs4.ig
 *   请求: fs4.hg → [fs4.z27 (appId)]
 *   响应: fs4.ig → [fs4.a37 (username) → [fs4.x27]]
 */
"use strict";

var HOOK_DELAY_MS = 2000;

// === 搜索相关混淆名 ===
var SEARCH = {
    Q1:       "ti4.q1",
    L1:       "ti4.l1",
    L2:       "ti4.l2",
    T0_IFACE: "ti4.t0",
    T0_IMPL:  "com.tencent.mm.plugin.websearch.t0",
    D0:       "com.tencent.mm.plugin.websearch.d0",
    J1:       "dh0.j1",
    N0:       "ow4.n0",
    N1:       "com.tencent.mm.modelbase.n1",
    RESP_FIELD: "p",
    JSON_FIELD: "f",
    GET_S1:     "d",
    GET_D0:     "Aa",
    BUILD_L1:   "b",
    DISPATCH:   "g",
    SESSION_ID: "f",
};

// === 包下载相关类名 ===
var PKG = {
    T_CLS:   "com.tencent.mm.plugin.appbrand.appcache.t",
    NE_CLS:  "fs4.ne",
    K63_CLS: "fs4.k63",
    WG5_CLS: "fs4.wg5",
    G30_CLS: "fs4.g30",
    OE_CLS:  "fs4.oe",
    L63_CLS: "fs4.l63",
    F_CLS:   "com.tencent.mm.modelbase.f",
};

// === 运行时状态 ===
var gFactory = null;

var gQ1Class = null;
var gS1 = null;
var gD0 = null;
var pendingSearches = {};

var gTCls = null;
var gNeCls = null;
var gK63Cls = null;
var gWg5Cls = null;
var gG30Cls = null;
var gOeCls = null;
var gL63Cls = null;

var gZ0Cls = null;    // v21.z0
var gY27Cls = null;   // fs4.y27 response

var gX0Cls = null;       // v21.x0
var gHgCls = null;       // fs4.hg request
var gZ27Cls = null;      // fs4.z27 request item
var gIgCls = null;       // fs4.ig response
var gA37Cls = null;      // fs4.a37 response item
var gX27Cls = null;      // fs4.x27 attr item
var gPbBytesCls = null;  // com.tencent.mm.protobuf.g (protobuf bytes)

// === 常用类缓存（避免热路径重复 Java.use / gFactory.use 堆积 JNI GlobalRef） ===
var gFCls = null;
var gLinkedListCls = null;
var gSystemCls = null;
var gHashMapCls = null;
var gUuidCls = null;
var gL2Cls = null;
var gN1Cls = null;

function runGc() {
    try {
        if (typeof gc === "function") gc();
    } catch (_) {}
}

function runSyncRpc(tag, fn) {
    var result = { error: "not executed" };
    try {
        Java.performNow(function () {
            try {
                result = fn();
            } catch (e) {
                console.log(tag + " error: " + (e.stack || e));
                result = { error: String(e) };
            }
        });
    } finally {
        runGc();
    }
    return result;
}

// === ClassLoader 查找（Tinker 优先） ===
function findClassLoader(callback) {
    var found = false;
    var fallback = null;
    Java.enumerateClassLoaders({
        onMatch: function (loader) {
            if (found) return;
            try { loader.loadClass(SEARCH.Q1); } catch (_) { return; }
            if (loader.toString().indexOf("tinker") >= 0) {
                found = true;
                callback(loader);
            } else if (!fallback) {
                fallback = loader;
            }
        },
        onComplete: function () {
            if (!found && fallback) {
                found = true;
                callback(fallback);
            } else if (!found) {
                console.log("[hook] classes not found, retry in 5s");
                setTimeout(function () {
                    Java.perform(function () { findClassLoader(callback); });
                }, 5000);
            }
        }
    });
}

// === 搜索模块初始化 ===
function initSearch() {
    gQ1Class = gFactory.use(SEARCH.Q1);
    gHashMapCls = Java.use("java.util.HashMap");
    gUuidCls = Java.use("java.util.UUID");
    gL2Cls = gFactory.use(SEARCH.L2);
    gN1Cls = gFactory.use(SEARCH.N1);
    gS1 = gFactory.use(SEARCH.J1)[SEARCH.GET_S1]();
    var t0Raw = gFactory.use(SEARCH.N0).c(gFactory.use(SEARCH.T0_IFACE).class);
    var t0Inst = Java.cast(t0Raw, gFactory.use(SEARCH.T0_IMPL));
    gD0 = Java.cast(t0Inst[SEARCH.GET_D0](), gFactory.use(SEARCH.D0));
    if (!gS1 || !gD0) {
        throw new Error("gS1=" + Boolean(gS1) + " gD0=" + Boolean(gD0));
    }
    installResponseHook();
}

// === 包下载模块初始化 ===
function initPkg() {
    gTCls   = gFactory.use(PKG.T_CLS);
    gNeCls  = gFactory.use(PKG.NE_CLS);
    gK63Cls = gFactory.use(PKG.K63_CLS);
    gWg5Cls = gFactory.use(PKG.WG5_CLS);
    gG30Cls = gFactory.use(PKG.G30_CLS);
    gOeCls  = gFactory.use(PKG.OE_CLS);
    gL63Cls = gFactory.use(PKG.L63_CLS);
}

// === appinfo 模块初始化 ===
function initAppinfo() {
    gZ0Cls  = gFactory.use("v21.z0");
    gY27Cls = gFactory.use("fs4.y27");
}

// === 批量 appinfo 模块初始化 ===
function initBatchAppinfo() {
    gX0Cls      = gFactory.use("v21.x0");
    gHgCls      = gFactory.use("fs4.hg");
    gZ27Cls     = gFactory.use("fs4.z27");
    gIgCls      = gFactory.use("fs4.ig");
    gA37Cls     = gFactory.use("fs4.a37");
    gPbBytesCls = gFactory.use("com.tencent.mm.protobuf.g");
}

// === 统一初始化入口 ===
function initialize(loader) {
    gFactory = Java.ClassFactory.get(loader);
    gFCls = gFactory.use(PKG.F_CLS);
    gLinkedListCls = Java.use("java.util.LinkedList");
    gSystemCls = Java.use("java.lang.System");
    gX27Cls = gFactory.use("fs4.x27");
    var errors = {};
    var modules = [
        ["search", initSearch],
        ["pkg", initPkg],
        ["appinfo", initAppinfo],
        ["batchappinfo", initBatchAppinfo],
    ];
    for (var i = 0; i < modules.length; i++) {
        try {
            modules[i][1]();
        } catch (e) {
            errors[modules[i][0]] = String(e.stack || e);
        }
    }
    send({ type: "init", ok: Object.keys(errors).length === 0, errors: errors });
}

// === 搜索响应 Hook ===
function installResponseHook() {
    gQ1Class.onGYNetEnd.implementation = function (netId, errType, errCode, errMsg, v0, bArr) {
        var hash = gSystemCls.identityHashCode(this);
        var searchId = pendingSearches[hash];
        if (!searchId) {
            this.onGYNetEnd(netId, errType, errCode, errMsg, v0, bArr);
            return;
        }
        delete pendingSearches[hash];
        this.onGYNetEnd(netId, errType, errCode, errMsg, v0, bArr);

        if (errType !== 0 || errCode !== 0) {
            send({ type: "searchResult", searchId: searchId,
                   error: "CGI err=" + errType + "/" + errCode + " " + errMsg });
            return;
        }
        try {
            var pField = this.getClass().getDeclaredField(SEARCH.RESP_FIELD);
            pField.setAccessible(true);
            var resp = pField.get(this);
            if (!resp) { send({ type: "searchResult", searchId: searchId, error: "response null" }); return; }
            var fField = resp.getClass().getDeclaredField(SEARCH.JSON_FIELD);
            fField.setAccessible(true);
            var jsonStr = fField.get(resp);
            if (!jsonStr) { send({ type: "searchResult", searchId: searchId, error: "json null" }); return; }
            send({ type: "searchResult", searchId: searchId, json: String(jsonStr) });
        } catch (e) {
            send({ type: "searchResult", searchId: searchId, error: String(e) });
        }
    };
}

// === Frida UTF-8 修复 ===
function fixUtf8(garbled) {
    var bytes = [];
    for (var i = 0; i < garbled.length; i++) {
        var c = garbled.charCodeAt(i);
        if (c > 255) return garbled;
        bytes.push(c);
    }
    var result = "";
    var i = 0;
    while (i < bytes.length) {
        var b = bytes[i];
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
            var cp = ((b & 0x07) << 18) | ((bytes[i + 1] & 0x3F) << 12) | ((bytes[i + 2] & 0x3F) << 6) | (bytes[i + 3] & 0x3F);
            cp -= 0x10000;
            result += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
            i += 4;
        }
    }
    return result;
}

// === 搜索：派发 CGI (异步，结果由 installResponseHook 经 send 回传) ===
function doTriggerSearch(keywordRaw, offset, searchId) {
    try {
        var keyword = fixUtf8(keywordRaw);
        var map = gHashMapCls.$new();
        map.put("query",               keyword);
        map.put("offset",              String(offset));
        map.put("scene",               "20");
        map.put("sessionId",           gL2Cls[SEARCH.SESSION_ID](20));
        map.put("type",                "262208");
        map.put("isHomePage",          "false");
        map.put("sceneActionType",     "1");
        map.put("webview_instance_id", "-1");
        map.put("isWeAppMore",         "0");
        map.put("searchId",            gUuidCls.randomUUID().toString());
        map.put("requestId",           "");
        map.put("subSessionId",        "");

        var l1 = gD0[SEARCH.BUILD_L1](map);
        var q1 = gQ1Class.$new(l1);
        var idHash = gSystemCls.identityHashCode(q1);
        pendingSearches[idHash] = searchId;

        var q1AsN1 = Java.cast(q1, gN1Cls);
        var ok = gS1[SEARCH.DISPATCH](q1AsN1);
        if (!ok) {
            delete pendingSearches[idHash];
            send({ type: "searchResult", searchId: searchId, error: "dispatch returned false" });
        }
    } catch (e) {
        console.log("[search] error: " + (e.stack || e));
        send({ type: "searchResult", searchId: searchId, error: String(e) });
    }
}

// === 包下载：构建请求 ===
function buildPkgRequest(appIds, opts) {
    var ids = Array.isArray(appIds) ? appIds : [appIds];
    opts = opts || {};
    var pkgType = (opts.packageType !== undefined && opts.packageType !== null) ? opts.packageType : 0;
    var modName = (opts.module !== undefined && opts.module !== null && opts.module !== "")
        ? String(opts.module) : null;
    var encrypt = (opts.encrypt !== undefined && opts.encrypt !== null) ? opts.encrypt : 0;
    var version = (opts.version !== undefined && opts.version !== null) ? opts.version : 0;

    var ne = gNeCls.$new();
    var list = ne.d.value;
    if (list === null) {
        list = gLinkedListCls.$new();
        ne.d.value = list;
    }

    for (var i = 0; i < ids.length; i++) {
        var wg5 = gWg5Cls.$new();
        wg5.d.value = String(ids[i]);
        if (modName !== null) {
            wg5.f.value = modName;
        }
        wg5.g.value = pkgType;
        wg5.h.value = 0;

        var k63 = gK63Cls.$new();
        k63.d.value = wg5;
        k63.f.value = encrypt;
        k63.g.value = version;
        k63.h.value = (version === 0);
        k63.i.value = false;

        list.add(k63);
    }

    ne.e.value = 0;

    var g30 = gG30Cls.$new();
    g30.f.value = 1;
    ne.f.value = g30;
    return ne;
}

// === 包下载：解析响应 ===
function reflectGet(obj, name) {
    var f = obj.getClass().getDeclaredField(name);
    f.setAccessible(true);
    return f.get(obj);
}

function findOeInResult(resultObj) {
    try {
        var wrapper = Java.cast(resultObj, gFCls);
        var d = wrapper.d.value;
        if (d) return Java.cast(d, gOeCls);
    } catch (_) {}
    try {
        var d = reflectGet(resultObj, "d");
        if (d) return Java.cast(d, gOeCls);
    } catch (_) {}
    var fields = resultObj.getClass().getDeclaredFields();
    for (var i = 0; i < fields.length; i++) {
        fields[i].setAccessible(true);
        try {
            var val = fields[i].get(resultObj);
            if (val === null) continue;
            return Java.cast(val, gOeCls);
        } catch (_) {}
    }
    return null;
}

function readCgiError(resultObj) {
    var errType = 0;
    var errCode = 0;
    var errMsg = "";
    try {
        var f = Java.cast(resultObj, gFCls);
        if (f.a.value !== null && f.a.value !== undefined) errType = parseInt(String(f.a.value), 10);
        if (f.b.value !== null && f.b.value !== undefined) errCode = parseInt(String(f.b.value), 10);
        if (f.c.value !== null && f.c.value !== undefined) errMsg = String(f.c.value);
    } catch (_) {
        try {
            var et = reflectGet(resultObj, "a");
            if (et !== null) errType = parseInt(String(et), 10);
        } catch (_) {}
        try {
            var ec = reflectGet(resultObj, "b");
            if (ec !== null) errCode = parseInt(String(ec), 10);
        } catch (_) {}
        try {
            var em = reflectGet(resultObj, "c");
            if (em !== null) errMsg = String(em);
        } catch (_) {}
    }
    if (errType !== 0 || errCode !== 0) {
        return {
            error: "CGI err=" + errType + "/" + errCode + (errMsg ? " " + errMsg : ""),
            cgiErrType: errType,
            cgiErrCode: errCode
        };
    }
    return null;
}

function extractPkgResult(resultObj) {
    if (!resultObj) return { error: "CGI returned null", packages: [] };

    var cgiErr = readCgiError(resultObj);
    if (cgiErr) {
        cgiErr.packages = [];
        return cgiErr;
    }

    var oe = findOeInResult(resultObj);
    if (!oe) return { error: "could not locate response object", packages: [] };

    var list;
    try { list = oe.d.value; } catch (_) {
        list = reflectGet(oe, "d");
    }
    if (!list) {
        return { packages: [] };
    }

    var packages = [];
    var size = list.size();
    for (var i = 0; i < size; i++) {
        var item = Java.cast(list.get(i), gL63Cls);
        var pkg = {};
        try { pkg.errCode = item.d.value; } catch (_) {}
        try { var u = item.e.value; if (u) pkg.url = String(u); } catch (_) {}
        try { var m = item.f.value; if (m) pkg.md5 = String(m); } catch (_) {}
        // l63.g = URL 过期时间 (如 10800s), l63.h = 真实小程序版本号 (app_version)
        try { pkg.version = item.h.value; } catch (_) {}
        try { pkg.expireTime = item.g.value; } catch (_) {}
        try {
            var w = item.n.value;
            if (w) {
                var wCast = Java.cast(w, gWg5Cls);
                var aid = wCast.d.value; if (aid) pkg.appId = String(aid);
                var mod = wCast.f.value; if (mod) pkg.module = String(mod);
                pkg.packageType = wCast.g.value;
            }
        } catch (_) {}
        packages.push(pkg);
    }
    return { packages: packages };
}

function doFetchPkg(appIds, opts) {
    var list = Array.isArray(appIds) ? appIds : [appIds];
    var ne = buildPkgRequest(list, opts);
    var cgi = gTCls.$new(ne, list.length === 1 ? String(list[0]) : "");
    var result = cgi.q();
    return extractPkgResult(result);
}

// === appinfo 公共：取响应体、解析属性列表 ===

// 从 modelbase.f 中取出响应 protobuf (字段 d) 并 cast 为 cls
function unwrapResp(resultObj, cls) {
    var d = null;
    try {
        d = Java.cast(resultObj, gFCls).d.value;
    } catch (_) {}
    if (!d) {
        try { d = reflectGet(resultObj, "d"); } catch (_) {}
    }
    if (!d) return null;
    try { return Java.cast(d, cls); } catch (_) { return null; }
}

// fs4.x27 列表 (d=name, e=value) → [{name, value}]
function readAttrs(list) {
    var attrs = [];
    if (!list) return attrs;
    var size = list.size();
    for (var i = 0; i < size; i++) {
        var x27 = Java.cast(list.get(i), gX27Cls);
        attrs.push({ name: String(x27.d.value || ""), value: String(x27.e.value || "") });
    }
    return attrs;
}

// === appinfo CGI (cmd 1151 wxaattr/wxaattrsync) ===

function doFetchAppinfo(appId) {
    // z0(username, appId, cleanUpdate) — username 传空，cleanUpdate=true 强制刷新
    var cgi = gZ0Cls.$new("", appId, true);
    var resultObj = cgi.q();
    if (!resultObj) return { error: "CGI returned null" };

    var cgiErr = readCgiError(resultObj);
    if (cgiErr) return cgiErr;

    var y27 = unwrapResp(resultObj, gY27Cls);
    if (!y27) return { error: "could not locate y27 response" };

    return { appId: appId, attrs: readAttrs(y27.e.value) };
}

// === 批量 appinfo CGI (cmd 1192 wxaattr/batchwxaattrsync) ===

function doFetchBatchAppinfo(appIds) {
    // 请求体与 JsApiBatchGetContact (jsapi.x3) 一致：z27 只填 appId，
    // syncVersion 填空字节使服务端返回全量属性；scene=107 (WXA_PLUGIN_JSAPI)
    var hg = gHgCls.$new();
    hg.e.value = 107;
    var reqList = hg.d.value;
    var emptyBytes = gPbBytesCls.$new(Java.array("byte", []), 0, 0);
    for (var i = 0; i < appIds.length; i++) {
        var z27 = gZ27Cls.$new();
        z27.f.value = String(appIds[i]);
        z27.e.value = emptyBytes;
        reqList.add(z27);
    }

    // x0 的两个构造器都不支持按 appId 组包，构造后用 C(hg) 替换请求体
    var cgi = gX0Cls.$new("");
    cgi.C(hg);
    var resultObj = cgi.q();
    if (!resultObj) return { error: "CGI returned null" };

    var cgiErr = readCgiError(resultObj);
    if (cgiErr) return cgiErr;

    var ig = unwrapResp(resultObj, gIgCls);
    if (!ig) return { error: "could not locate ig response" };

    var items = [];
    var list = ig.d.value;
    if (list) {
        var size = list.size();
        for (var j = 0; j < size; j++) {
            var a37 = Java.cast(list.get(j), gA37Cls);
            items.push({ username: String(a37.d.value || ""), attrs: readAttrs(a37.f.value) });
        }
    }
    return { items: items };
}

// === RPC 导出 ===
rpc.exports = {
    triggerSearch: function (searchId, keyword, offset) {
        Java.performNow(function () {
            doTriggerSearch(keyword, offset || 0, searchId);
        });
        return { searchId: searchId };
    },

    fetchPkg: function (appIdRaw, opts) {
        var appIds = [];
        if (Array.isArray(appIdRaw)) {
            for (var i = 0; i < appIdRaw.length; i++) {
                var s = String(appIdRaw[i] || "").trim();
                if (s) appIds.push(s);
            }
        } else {
            var single = String(appIdRaw || "").trim();
            if (single) appIds.push(single);
        }
        if (appIds.length === 0) return { error: "appId is required" };

        return runSyncRpc("[pkg] fetchPkg", function () {
            return doFetchPkg(appIds, opts);
        });
    },

    fetchAppinfo: function (appIdRaw) {
        var appId = String(appIdRaw || "");
        if (!appId) return { error: "appId is required" };

        return runSyncRpc("[appinfo]", function () {
            return doFetchAppinfo(appId);
        });
    },

    fetchBatchAppinfo: function (appIdRaw) {
        var appIds = [];
        var raw = Array.isArray(appIdRaw) ? appIdRaw : [appIdRaw];
        for (var i = 0; i < raw.length; i++) {
            var s = String(raw[i] || "").trim();
            if (s) appIds.push(s);
        }
        if (appIds.length === 0) return { error: "appId is required" };

        return runSyncRpc("[batchappinfo]", function () {
            return doFetchBatchAppinfo(appIds);
        });
    }
};

// === 入口 ===
Java.perform(function () {
    console.log("hook loads in " + HOOK_DELAY_MS + "ms...");
    setTimeout(function () {
        Java.perform(function () { findClassLoader(initialize); });
    }, HOOK_DELAY_MS);
});
