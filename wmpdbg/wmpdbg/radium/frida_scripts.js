'use strict';

const CFG = @@CONFIG@@;

const SCENE_WHITELIST = [
  1005, 1007, 1008, 1011, 1012, 1027, 1035, 1037, 1053, 1074,
  1145, 1168, 1178, 1256, 1260, 1302, 1308,
];

function log(msg) { send(msg); }

function findModule(name) {
  if (!name) return null;
  const matches = Process.enumerateModules().filter(m => m.name === name);
  if (matches.length === 0) return Process.findModuleByName(name);
  matches.sort((a, b) => b.size - a.size);
  return matches[0];
}

function walkChain(basePtr, chain) {
  let p = basePtr;
  for (let i = 0; i < chain.length - 1; i++) {
    p = p.add(chain[i]).readPointer();
    if (p.isNull()) return null;
  }
  return p;
}

// libc++ std::string (macOS arm64/x86_64):
//   short (SSO): bytes [0..22] inline chars, byte [23] = length (0..22, bit 7 = 0)
//   long:        { char* data, size_t size, size_t cap | (1<<63) } (byte [23] < 0)
function readLibcxxString(strPtr) {
  const last = strPtr.add(23).readS8();
  if (last < 0) {
    const dataPtr = strPtr.readPointer();
    const len = strPtr.add(8).readU64().toNumber();
    return dataPtr.isNull() ? '' : (dataPtr.readUtf8String(len) || '');
  }
  return strPtr.readUtf8String(last & 0x7f) || '';
}

function writeLibcxxStringShort(strPtr, value) {
  if (value.length > 22) {
    throw new Error('string too long for libc++ SSO: ' + value);
  }
  strPtr.writeByteArray(new Array(24).fill(0));
  strPtr.writeUtf8String(value);
  strPtr.add(23).writeU8(value.length);
}

function patchCdpFilterLegacy(base, offset) {
  const outptr = CFG.filterMode === 'outptr';
  Interceptor.attach(base.add(offset), {
    onEnter(args) {
      if (outptr) this.arg0 = args[0];
    },
    onLeave(retval) {
      let obj;
      if (outptr) {
        if (!this.arg0 || this.arg0.isNull()) return;
        obj = this.arg0.readPointer();
      } else {
        obj = retval;
      }
      if (!obj || obj.isNull()) return;
      const state = obj.add(8);
      if (state.readU32() === 6) state.writeU32(0);
    },
  });
}

// Modern macOS arm64 (>= WeChat 4.2.x):
//   std::string SendToClientFilter(this /*x0*/, const uint8_t* cbor /*x1*/, size_t len /*x2*/)
//   (returns std::string via indirect sret pointer in x8).
// Hardened builds drop non-dictionary results by returning "{}".
// Replace the filter entry with a direct sret thunk to ConvertCBORToJSON(x1, x2, x8).
function patchCdpFilterSret(base, offset, cborToJsonOffset) {
  if (Process.arch !== 'arm64') {
    throw new Error('CBORToJSONOffset sret patch requires arm64, got ' + Process.arch);
  }
  const addr = base.add(offset);
  const cborToJson = base.add(cborToJsonOffset);
  const diff = int64(cborToJson.toString()).sub(int64(addr.toString()));
  const inBlRange = diff.compare(int64(-0x7fffffc)) >= 0 && diff.compare(int64(0x7fffffc)) <= 0;

  Memory.patchCode(addr, 64, code => {
    const writer = new Arm64Writer(code, { pc: addr });
    writer.putPushRegReg('x29', 'x30');
    writer.putMovRegReg('x29', 'sp');
    // Initialize *x8 as an empty libc++ short string (24 zero bytes) before appending JSON.
    writer.putStpRegRegRegOffset('xzr', 'xzr', 'x8', 0, 'signed-offset');
    writer.putStrRegRegOffset('xzr', 'x8', 16);
    writer.putMovRegReg('x0', 'x1');
    writer.putMovRegReg('x1', 'x2');
    writer.putMovRegReg('x2', 'x8');
    if (inBlRange) {
      writer.putBlImm(cborToJson);
    } else {
      writer.putLdrRegAddress('x16', cborToJson);
      writer.putBlrReg('x16');
    }
    writer.putPopRegReg('x29', 'x30');
    writer.putRet();
    writer.flush();
  });
}

function forceDebugReg(ctx) {
  const reg = CFG.debugReg;
  ctx[reg] = ptr(ctx[reg]).and(ptr('0xffffffffffffff00')).or(1);
}

function applySceneConfig(baseArg) {
  try {
    const chain = CFG.SceneChain;
    if (!chain || chain.length === 0) return;
    const cfgPtr = walkChain(baseArg, chain);
    if (!cfgPtr) return;

    const scenePtr = cfgPtr.add(chain[chain.length - 1]);
    const scene = scenePtr.readInt();
    if (!SCENE_WHITELIST.includes(scene)) return;

    log('scene ' + scene + ' -> 1101');
    scenePtr.writeInt(1101);

    if (CFG.RemoteDebugModeOffset !== undefined && CFG.RemoteDebugModeOffset !== null) {
      const modePtr = cfgPtr.add(CFG.RemoteDebugModeOffset);
      const prevMode = modePtr.readInt();
      if (prevMode !== 1) {
        log('remote_debug_mode ' + prevMode + ' -> 1');
        modePtr.writeInt(1);
      }
    }

    const wsUrl = 'ws://127.0.0.1:' + (CFG.reconnectPort || 9421);
    let wroteUrlPtr = null;
    if (CFG.WebSocketURLChain && CFG.WebSocketURLChain.length > 0) {
      const urlBase = walkChain(baseArg, CFG.WebSocketURLChain);
      if (urlBase) {
        wroteUrlPtr = urlBase.add(CFG.WebSocketURLChain[CFG.WebSocketURLChain.length - 1]);
        if (readLibcxxString(wroteUrlPtr) !== wsUrl) {
          log('ws_url -> ' + wsUrl);
          writeLibcxxStringShort(wroteUrlPtr, wsUrl);
        }
      }
    }

    if (CFG.DebugStringOffset !== undefined && CFG.DebugStringOffset !== null) {
      const dbgPtr = cfgPtr.add(CFG.DebugStringOffset);
      if ((!wroteUrlPtr || !dbgPtr.equals(wroteUrlPtr)) && !readLibcxxString(dbgPtr)) {
        log('debug_str -> ' + wsUrl);
        writeLibcxxStringShort(dbgPtr, wsUrl);
      }
    }
  } catch (e) {
    log('scene error: ' + e);
  }
}

function patchLoadStart(base, offset, withScene) {
  Interceptor.attach(base.add(offset), {
    onEnter(args) {
      forceDebugReg(this.context);
      if (withScene) applySceneConfig(args[0]);
    },
  });
}

function patchScene(base, offset) {
  Interceptor.attach(base.add(offset), {
    onEnter(args) {
      applySceneConfig(args[0]);
    },
  });
}

(function main() {
  const name = CFG.module;
  const mod = findModule(name);
  if (!mod) {
    log('module not found: ' + (name || '(missing CFG.module)'));
    return;
  }

  if (CFG.CBORToJSONOffset) {
    const cborOff = ptr(CFG.CBORToJSONOffset);
    const targets = [CFG.CDPFilterHookOffset].concat(CFG.CDPFilterExtraOffsets || []);
    const seen = {};
    for (let i = 0; i < targets.length; i++) {
      const key = String(targets[i]);
      if (!key || seen[key]) continue;
      seen[key] = true;
      patchCdpFilterSret(mod.base, ptr(key), cborOff);
    }
  } else {
    patchCdpFilterLegacy(mod.base, ptr(CFG.CDPFilterHookOffset));
  }

  const loadStartOff = ptr(CFG.LoadStartHookOffset);
  const sceneGateOff = CFG.SceneGateOffset ? ptr(CFG.SceneGateOffset) : null;
  const sameGate = Boolean(sceneGateOff && sceneGateOff.equals(loadStartOff));

  if (sameGate && CFG.SceneChain) {
    patchLoadStart(mod.base, loadStartOff, true);
  } else {
    patchLoadStart(mod.base, loadStartOff, false);
    if (sceneGateOff && CFG.SceneChain) {
      patchScene(mod.base, sceneGateOff);
    }
  }
  log('patches installed on ' + name + ' (' + mod.path + ')');
})();
