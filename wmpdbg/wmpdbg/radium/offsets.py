RADIUM_KEYS = ("LoadStartHookOffset", "SceneGateOffset", "SceneChain", "CDPFilterHookOffset")
TARGET_OSNAME = {"mac": "macos", "windows": "windows", "linux": "linux"}


def present(entry, key):
    value = entry.get(key)
    return not (value is None or value == "" or value == [])


def missing_keys(entry):
    if not isinstance(entry, dict):
        return list(RADIUM_KEYS)
    return [k for k in RADIUM_KEYS if not present(entry, k)]


def _entry(config, osname, build):
    block = ((config or {}).get("radium") or {}).get(osname) or {}
    found = block.get(str(build))
    return found if isinstance(found, dict) else None


def _load(config, build, osname):
    if not build:
        raise RuntimeError(f"cannot detect the WeChatAppEx build; set radium.{osname}.<build> in config.json")
    found = _entry(config, osname, build)
    absent = missing_keys(found)
    if absent:
        raise RuntimeError(f"config.json is missing radium.{osname}.{build} fields: {', '.join(absent)}")
    return {**found, "__build": build}


def load_mac(config, build):
    return _load(config, build, TARGET_OSNAME["mac"])


def load_windows(config, build):
    return _load(config, build, TARGET_OSNAME["windows"])


def load_linux(config, build):
    return _load(config, build, TARGET_OSNAME["linux"])
