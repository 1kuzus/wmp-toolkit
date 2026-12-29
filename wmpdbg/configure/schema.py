from wmpdbg.radium.offsets import (
    TARGET_OSNAME,
    missing_keys as missing,
)

__all__ = ["TARGET_OSNAME", "apply", "missing"]

_OPTIONAL_RADIUM_KEYS = (
    "CBORToJSONOffset",
    "CastToJsonOffset",
    "CDPFilterExtraOffsets",
    "GateMode",
    "RemoteDebugModeOffset",
    "WSStartOffset",
    "WebSocketURLChain",
    "WebSocketURLKind",
    "DebugStringOffset",
)


def apply(config, osname, build, offsets):
    public = {k: v for k, v in offsets.items() if not str(k).startswith("__")}
    block = config.setdefault("radium", {}).setdefault(osname, {})
    current = block.get(str(build))
    if not isinstance(current, dict):
        current = {}
    for k in _OPTIONAL_RADIUM_KEYS:
        if k not in public:
            current.pop(k, None)
    current.update(public)
    block[str(build)] = current
    return config
