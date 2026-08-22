import os
import re
import subprocess
from pathlib import Path

_MAC_APP_DEFAULT = Path("/Applications/WeChat.app")
_MAC_FRAMEWORK_REL = (
    "Contents/MacOS/WeChatAppEx.app/Contents/Frameworks/"
    "WeChatAppEx Framework.framework/Versions/{ver}/WeChatAppEx Framework"
)
_WIN_RADIUM_REL = ("Tencent", "xwechat", "xplugin", "Plugins", "RadiumWMPF")


def _mac_app():
    if _MAC_APP_DEFAULT.exists():
        return _MAC_APP_DEFAULT
    try:
        found = subprocess.check_output(
            ["mdfind", "kMDItemCFBundleIdentifier == 'com.tencent.xinWeChat'"], text=True
        ).strip().splitlines()
        if found:
            return Path(found[0])
    except Exception:
        pass
    return _MAC_APP_DEFAULT


def _mac_build(app):
    plist = app / "Contents/MacOS/WeChatAppEx.app/Contents/Info.plist"
    try:
        raw = subprocess.check_output(["defaults", "read", str(plist), "CFBundleVersion"], text=True).strip()
    except Exception:
        return None
    parts = re.findall(r"\d+", raw)
    if len(parts) >= 2:
        return parts[1]
    return parts[0] if parts else None


def _mac_framework(app):
    for ver in ("C", "A"):
        cand = app / _MAC_FRAMEWORK_REL.format(ver=ver)
        if cand.exists():
            return str(cand)
    return None


def locate_mac():
    app = _mac_app()
    return {"build": _mac_build(app), "binary": _mac_framework(app)}


def _radium_roots():
    roots = []
    for key in ("APPDATA", "LOCALAPPDATA"):
        base = os.environ.get(key)
        if base:
            roots.append(Path(base).joinpath(*_WIN_RADIUM_REL))
    return roots


def _has_flue(build_dir):
    return (build_dir / "flue.dll").is_file() or (build_dir / "extracted" / "runtime" / "flue.dll").is_file()


def _newest_build(roots):
    found = []
    for root in roots:
        if not root.is_dir():
            continue
        for d in root.iterdir():
            if d.name.isdigit() and _has_flue(d):
                found.append(d.name)
    return sorted(found, key=int, reverse=True)[0] if found else None


def _find_flue(roots, build):
    seen = set()
    for root in (r / str(build) if build else r for r in roots):
        if not root.is_dir() or root in seen:
            continue
        seen.add(root)
        for cand in (root / "flue.dll", root / "extracted" / "runtime" / "flue.dll"):
            if cand.is_file():
                return str(cand)
        for dirpath, _dirs, files in os.walk(root):
            if "flue.dll" in files:
                return str(Path(dirpath) / "flue.dll")
    return None


def locate_windows(build=None):
    roots = _radium_roots()
    build = str(build) if build else _newest_build(roots)
    return {"build": build, "binary": _find_flue(roots, build)}
