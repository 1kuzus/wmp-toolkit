import json
import re
import subprocess
import threading
import time
from pathlib import Path

import frida

from wmpdbg.core.log import get_logger
from wmpdbg.core.provider import Provider

log = get_logger("android")


def _adb(*args, timeout=5):
    try:
        r = subprocess.run(["adb", *args], capture_output=True, timeout=timeout)
    except Exception:
        return ""
    return (r.stdout or b"").decode("utf-8", errors="replace")


class AndroidInspectorProvider(Provider):
    passthrough = False

    def __init__(self, config=None, process=None):
        self.process = process
        script = Path(__file__).resolve().parent / "frida_scripts.js"
        self._agent_src = script.read_text(encoding="utf-8")

        self._device = None
        self._cdp_out = None
        self._sessions = {}
        self._injecting = set()
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._gating = False

        self._chosen_pid = None
        self._script = None
        self._idx = 0
        self._probe_tap = None

    def start(self, cdp_out):
        self._cdp_out = cdp_out
        self._device = frida.get_usb_device(timeout=10)

        pid = self._wechat_pid()
        if pid:
            log.info("WeChat detected (pid=%s)", pid)
        else:
            log.warning("WeChat not detected yet; open and log into WeChat, then open the mini-program")

        self._device.on("spawn-added", self._on_spawn)
        self._device.enable_spawn_gating()
        self._gating = True
        threading.Thread(target=self._pending_watchdog, daemon=True).start()
        log.info("spawn-gating on")

        self._kill_stale_appbrands()
        log.info("ready; open the target mini-program now")

        threading.Thread(target=self._selection_worker, daemon=True).start()

    def _wechat_pid(self):
        try:
            for a in self._device.enumerate_applications():
                if a.identifier == "com.tencent.mm" and getattr(a, "pid", 0):
                    return a.pid
        except Exception:
            pass
        try:
            for p in self._device.enumerate_processes():
                name = p.name or ""
                if name == "com.tencent.mm" or name.startswith("com.tencent.mm:"):
                    return p.pid
        except Exception:
            pass
        return None

    def _selection_worker(self):
        if self._select_binding():
            self._disable_gating()
            self._flush_contexts()
            log.info("Android inspector ready")

    def _kill_stale_appbrands(self):
        for pid, name in self._list_appbrand_pids():
            try:
                _adb("shell", f"su -c 'kill -9 {pid}'")
                log.info("killed stale %s pid=%s", name, pid)
            except Exception:
                pass
        time.sleep(0.5)

    @staticmethod
    def _list_appbrand_pids():
        try:
            out = _adb("shell", "ps -A -o PID,NAME")
        except Exception:
            return []
        pids = []
        for line in (out or "").splitlines():
            parts = line.split()
            if len(parts) >= 2 and ":appbrand" in parts[-1] and parts[0].isdigit():
                pids.append((parts[0], parts[-1]))
        return pids

    def _on_spawn(self, spawn):
        ident, pid = spawn.identifier or "", spawn.pid
        if ":appbrand" not in ident:
            self._safe_resume(pid)
            return
        with self._lock:
            if pid in self._sessions or pid in self._injecting:
                return
            self._injecting.add(pid)
        threading.Thread(target=self._inject_appbrand, args=(pid, ident), daemon=True).start()

    def _inject_appbrand(self, pid, ident):
        log.info("injecting %s (pid=%s)", ident, pid)
        try:
            session = self._device.attach(pid)
            script = session.create_script(self._agent_src)
            script.on("message", lambda message, _data, p=pid: self._on_message(message, p))
            script.load()
            with self._lock:
                self._sessions[pid] = {"session": session, "script": script, "ident": ident}
        except Exception as e:
            log.error("inject pid=%s failed: %s", pid, e)
        finally:
            with self._lock:
                self._injecting.discard(pid)
            self._safe_resume(pid)

    def _pending_watchdog(self):
        while not self._stop.is_set() and self._gating:
            try:
                for sp in list(self._device.enumerate_pending_spawn()):
                    self._on_spawn(sp)
            except Exception:
                pass
            time.sleep(0.15)

    def _safe_resume(self, pid):
        try:
            self._device.resume(pid)
        except Exception:
            pass

    def _disable_gating(self):
        if not self._gating:
            return
        try:
            self._device.disable_spawn_gating()
            for sp in self._device.enumerate_pending_spawn():
                self._safe_resume(sp.pid)
        except Exception:
            pass
        self._gating = False

    _appbrand_proc = re.compile(r"(com\.tencent\.mm:appbrand\d+)")
    _appbrand_ui = re.compile(r"AppBrandUI(\d+)")
    _resumed_line = re.compile(
        r"(?:topResumedActivity\s*=|mResumedActivity\s*:|ResumedActivity\s*:|^\s*Resumed\s*:|"
        r"mFocusedApp\s*=|mCurrentFocus\s*=|VisibleActivityProcess\s*:)\s*.{0,500}",
        re.M,
    )

    def _foreground_appbrand(self):
        try:
            out = _adb("shell", "dumpsys activity activities")
        except Exception:
            return None
        return self._parse_foreground_appbrand(out)

    @classmethod
    def _parse_foreground_appbrand(cls, out):
        if not out:
            return None
        for m in cls._resumed_line.finditer(out):
            blob = m.group(0)
            proc = cls._appbrand_proc.search(blob)
            if proc:
                return proc.group(1)
            ui = cls._appbrand_ui.search(blob)
            if ui:
                return f"com.tencent.mm:appbrand{int(ui.group(1))}"
        m = re.search(r"topResumedActivity=[\s\S]{0,4000}?processName=(com\.tencent\.mm:appbrand\d+)", out)
        return m.group(1) if m else None

    def _target_appbrand(self):
        if not self.process:
            return self._foreground_appbrand()
        with self._lock:
            for pid, st in self._sessions.items():
                if str(pid) == str(self.process) or str(self.process) in (st.get("ident") or ""):
                    return st.get("ident")
        return str(self.process) if ":appbrand" in str(self.process) else None

    def _bound_isolates(self, target):
        rows = []
        with self._lock:
            items = list(self._sessions.items())
        for pid, st in items:
            ident = st.get("ident") or ""
            if target and ident != target:
                continue
            info = self._rpc(st["script"], "info", timeout=2.5).get("value") or []
            for c in info:
                if c.get("bound") and str(c.get("isolate") or "0") not in ("0", ""):
                    rows.append((pid, c["i"], ident))
        return rows

    def _select_binding(self):
        tried = set()
        target_cache = None
        last_log = 0.0
        while not self._stop.is_set():
            if target_cache is None:
                fg = self._target_appbrand()
                if fg:
                    target_cache = fg
                    log.info("target process: %s", target_cache)
            target = target_cache
            if target is None:
                now = time.time()
                if now - last_log > 5.0:
                    log.info("waiting for foreground appbrand (sessions=%d; pass --process <pid> to skip)", len(self._sessions))
                    last_log = now
                time.sleep(0.5)
                continue

            for pid, idx, ident in self._bound_isolates(target):
                if (pid, idx) in tried:
                    continue
                tried.add((pid, idx))
                script = self._sessions[pid]["script"]
                if self._rpc(script, "start", idx, timeout=8.0).get("timeout"):
                    log.warning("startInspector hung on pid=%s idx=%s; skipping", pid, idx)
                    continue
                self._rpc(script, "renotify", idx, timeout=6.0)
                time.sleep(1.5)
                contexts = self._probe_contexts(pid, idx, timeout=3.0)
                if not contexts:
                    continue
                self._chosen_pid = pid
                self._script = script
                self._idx = idx
                named = [(c.get("id"), c.get("name")) for c in contexts]
                log.info("selected pid=%s (%s) idx=%s; %d context(s) %s", pid, ident, idx, len(contexts), named)
                return True

            now = time.time()
            if now - last_log > 5.0:
                log.info("waiting for a mini-program to open (target=%s, sessions=%d)", target, len(self._sessions))
                last_log = now
            time.sleep(0.5)
        return False

    def _probe_contexts(self, pid, idx, timeout=3.0):
        script = self._sessions[pid]["script"]
        contexts = []
        done = threading.Event()

        def tap(p, ctx, msg):
            if p != pid:
                return
            try:
                obj = json.loads(msg)
            except Exception:
                return
            if obj.get("method") == "Runtime.executionContextCreated":
                c = (obj.get("params") or {}).get("context") or {}
                if c.get("id") is not None and all(x.get("id") != c.get("id") for x in contexts):
                    contexts.append(c)
            if obj.get("id") == 900001:
                done.set()

        self._probe_tap = tap
        try:
            self._rpc(script, "send", idx, json.dumps({"id": 900000, "method": "Runtime.enable"}), timeout=3.0)
            self._rpc(
                script, "send", idx,
                json.dumps({"id": 900001, "method": "Runtime.evaluate",
                            "params": {"expression": "1", "contextId": 1, "returnByValue": True}}),
                timeout=3.0,
            )
            done.wait(timeout)
            time.sleep(1.5)
        finally:
            self._probe_tap = None
        return contexts

    def _on_message(self, message, pid):
        if message.get("type") == "error":
            log.error("agent(pid=%s): %s", pid, message.get("description"))
            return
        if message.get("type") != "send":
            return
        payload = message.get("payload") or {}
        if not isinstance(payload, dict):
            return
        if payload.get("__cdp"):
            ctx, msg = str(payload.get("ctx", 0)), payload.get("msg", "")
            tap = self._probe_tap
            if tap is not None:
                tap(pid, ctx, msg)
            elif pid == self._chosen_pid and self._cdp_out:
                self._cdp_out(ctx, msg)

    def _rpc(self, script, method, *args, timeout=5.0):
        result = {}

        def run():
            try:
                result["value"] = getattr(script.exports_sync, method)(*args)
            except Exception as e:
                result["error"] = e

        t = threading.Thread(target=run, daemon=True)
        t.start()
        t.join(timeout)
        if t.is_alive():
            result["timeout"] = True
        return result

    def send(self, context_key, cdp_json_str):
        self._send_all([cdp_json_str])

    def send_sequence(self, context_key, messages):
        self._send_all(messages)

    def _flush_contexts(self):
        if not self._script:
            return
        script, idx = self._script, self._idx

        def run():
            try:
                script.exports_sync.send(idx, json.dumps({"id": 990098, "method": "Runtime.disable"}))
                script.exports_sync.send(idx, json.dumps({"id": 990099, "method": "Runtime.enable"}))
            except Exception:
                pass

        threading.Thread(target=run, daemon=True, name="wmpdbg-flush").start()
        time.sleep(0.3)

    def _send_all(self, messages):
        if not self._script:
            return
        script, idx = self._script, self._idx

        def run():
            for m in messages:
                try:
                    script.exports_sync.send(idx, m)
                except Exception as e:
                    log.error("send failed: %s", e)

        threading.Thread(target=run, daemon=True, name="wmpdbg-android-send").start()

    def stop(self):
        self._stop.set()
        self._disable_gating()
        with self._lock:
            for st in self._sessions.values():
                try:
                    st["script"].unload()
                except Exception:
                    pass
                try:
                    st["session"].detach()
                except Exception:
                    pass
            self._sessions.clear()
        self._script = None
