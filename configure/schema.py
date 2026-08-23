RADIUM_KEYS = ("LoadStartHookOffset", "SceneGateOffset", "SceneChain", "CDPFilterHookOffset")

TARGET_OSNAME = {"mac": "macos", "windows": "windows", "linux": "linux"}


def _present(entry, key):
    value = entry.get(key)
    return not (value is None or value == "" or value == [])


def missing(entry):
    if not isinstance(entry, dict):
        return list(RADIUM_KEYS)
    return [k for k in RADIUM_KEYS if not _present(entry, k)]


def apply(config, osname, build, offsets):
    public = {k: v for k, v in offsets.items() if not str(k).startswith("__")}
    block = config.setdefault("radium", {}).setdefault(osname, {})
    current = block.get(str(build))
    if not isinstance(current, dict):
        current = {}
    current.update(public)
    block[str(build)] = current
    return config
