import os
from pathlib import Path

from wmpdbg.radium.detect import (
    elf_build_tag,
    mac_app,
    mac_build,
    newest_windows_build,
    radium_roots,
    resolve_linux_appex,
)

_MAC_FRAMEWORK_ROOTS = (
    "Contents/MacOS/WeChatAppEx.app/Contents/Resources/WeChatAppEx Framework.framework/Versions",
    "Contents/MacOS/WeChatAppEx.app/Contents/Frameworks/WeChatAppEx Framework.framework/Versions",
)


def _mac_framework(app):
    candidates = []
    seen = set()
    for rel_root in _MAC_FRAMEWORK_ROOTS:
        versions_dir = app / rel_root
        if not versions_dir.is_dir():
            continue
        ver_dirs = [versions_dir / v for v in ("Current", "C", "A")]
        try:
            ver_dirs.extend(sorted(versions_dir.iterdir()))
        except OSError:
            pass
        for vdir in ver_dirs:
            cand = vdir / "WeChatAppEx Framework"
            if not cand.is_file():
                continue
            try:
                resolved = cand.resolve()
                size = resolved.stat().st_size
            except OSError:
                continue
            if resolved in seen:
                continue
            seen.add(resolved)
            candidates.append((size, str(resolved)))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    return candidates[0][1]


def locate_mac():
    app = mac_app()
    return {"build": mac_build(app), "binary": _mac_framework(app)}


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
    roots = radium_roots()
    build = str(build) if build else newest_windows_build(roots)
    return {"build": build, "binary": _find_flue(roots, build)}


def locate_linux(build=None):
    binary = resolve_linux_appex()
    resolved_build = str(build) if build else (elf_build_tag(binary) if binary is not None else None)
    return {"build": resolved_build, "binary": str(binary) if binary is not None else None}
