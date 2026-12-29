ANCHOR_FILTER = b"SendToClientFilter"
ANCHOR_DROP_NON_DICT = b"drop non-dictionary DevTools message"
ANCHOR_FILTER_APPLET = b"devtools_message_filter_applet_webview.cc"
ANCHOR_FILTER_BASE = b"devtools_message_filter.cc"
ANCHOR_CAST_TO_JSON = b"CastToJson"
ANCHOR_DEVTOOLS_WS = b"devtools_web_socket_server.cc"
ANCHOR_INDEX_CC = b"applet_index_container.cc"
ANCHOR_LOADSTART_NAME = b"OnLoadStart"
ANCHOR_OSR_CC = b"_osr.cc"
ANCHOR_9421 = b"9421"

LOADSTART_ANCHORS = (
    b"virtual void applet::AppletIndexContainer::OnLoadStart",
    b"[Perf] AppletIndexContainer::OnLoadStart",
    b"[perf] AppletIndexContainer::OnLoadStart",
    b"AppletIndexContainer::OnLoadStart",
)

SCENE_CONST = 0x44D
EMPTY_JSON_IMM16 = 0x7D7B  # "{}" little-endian


def find_offsets(data, needle):
    hits, i = [], 0
    while True:
        i = data.find(needle, i)
        if i < 0:
            return hits
        hits.append(i)
        i += 1


class BinaryImage:
    preset_entries = ()

    def in_text(self, va):
        return self.text_va <= va < self.text_va + self.text_size

    def cstring_at(self, va):
        off = self.va_to_off(va)
        if off is None:
            return b""
        end = self.data.find(b"\x00", off)
        return self.data[off:end if end >= 0 else off]

    def cstring_start_va(self, needle):
        out = []
        for h in find_offsets(self.data, needle):
            start = self.data.rfind(b"\x00", 0, h) + 1
            va = self.off_to_va(start)
            if va is not None and va not in out:
                out.append(va)
        return out
