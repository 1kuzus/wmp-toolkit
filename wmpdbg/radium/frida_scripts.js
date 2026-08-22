'use strict';

const CFG = @@CONFIG@@;

const SCENE_WHITELIST = [
  1005, 1007, 1008, 1012, 1027, 1035, 1053, 1074,
  1145, 1168, 1178, 1256, 1260, 1302, 1308,
];

function log(msg) { send(msg); }

function patchCdpFilter(base, offset) {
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

function patchLoadStart(base, offset) {
  const reg = CFG.debugReg;
  Interceptor.attach(base.add(offset), {
    onEnter() {
      this.context[reg] = (this.context[reg] & ~0xff) | 0x1;
    },
  });
}

function patchScene(base, offset, chain) {
  Interceptor.attach(base.add(offset), {
    onEnter(args) {
      try {
        let p = args[0];
        for (let i = 0; i < chain.length - 1; i++) {
          p = p.add(chain[i]).readPointer();
          if (p.isNull()) return;
        }
        const scenePtr = p.add(chain[chain.length - 1]);
        const scene = scenePtr.readInt();
        if (SCENE_WHITELIST.includes(scene)) {
          log('scene ' + scene + ' -> 1101');
          scenePtr.writeInt(1101);
        }
      } catch (e) { log('scene error: ' + e); }
    },
  });
}

(function main() {
  const name = CFG.module;
  const mod = name ? Process.findModuleByName(name) : null;
  if (!mod) {
    log('module not found: ' + (name || '(missing CFG.module)'));
    return;
  }
  patchCdpFilter(mod.base, ptr(CFG.CDPFilterHookOffset));
  patchLoadStart(mod.base, ptr(CFG.LoadStartHookOffset));
  if (CFG.SceneGateOffset && CFG.SceneChain) {
    patchScene(mod.base, ptr(CFG.SceneGateOffset), CFG.SceneChain);
  }
  log('patches installed on ' + name);
})();
