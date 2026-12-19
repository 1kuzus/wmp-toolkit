import bisect
import struct
from array import array

_ANCHOR_FILTER = b"SendToClientFilter"
_ANCHOR_INDEX_CC = b"applet_index_container.cc"
_ANCHOR_LOADSTART_NAME = b"OnLoadStart"

_SCENE_CONST = 0x44D
_FILTER_DROP_STATE = 6
_FILTER_STATE_OFF = 8


def _find_offsets(data, needle):
    hits, i = [], 0
    while True:
        i = data.find(needle, i)
        if i < 0:
            return hits
        hits.append(i)
        i += 1


class _Image:
    def __init__(self, data):
        if data[:4] != b"\xcf\xfa\xed\xfe":
            raise ValueError("not a thin 64-bit Mach-O (run lipo -thin arm64)")
        self.data = data
        self.segments = []
        text = None
        ncmds = struct.unpack_from("<I", data, 16)[0]
        cursor = 32
        for _ in range(ncmds):
            cmd, cmdsize = struct.unpack_from("<II", data, cursor)
            if cmd == 0x19:
                vmaddr, vmsize = struct.unpack_from("<QQ", data, cursor + 24)
                fileoff, filesize = struct.unpack_from("<QQ", data, cursor + 40)
                self.segments.append((vmaddr, vmsize, fileoff, filesize))
                nsects = struct.unpack_from("<I", data, cursor + 64)[0]
                sect = cursor + 72
                for _s in range(nsects):
                    name = data[sect:sect + 16].split(b"\x00")[0]
                    addr, size = struct.unpack_from("<QQ", data, sect + 32)
                    foff = struct.unpack_from("<I", data, sect + 48)[0]
                    if name == b"__text":
                        text = (addr, size, foff)
                    sect += 80
            cursor += cmdsize
        if text is None:
            raise ValueError("no __text section")
        self.text_va, self.text_size, self.text_off = text
        self.code = memoryview(data)[self.text_off:self.text_off + self.text_size].cast("I")
        self.ninsn = len(self.code)

    def va_to_off(self, va):
        for vmaddr, vmsize, fileoff, filesize in self.segments:
            if vmaddr <= va < vmaddr + filesize:
                return fileoff + (va - vmaddr)
        return None

    def off_to_va(self, off):
        for vmaddr, vmsize, fileoff, filesize in self.segments:
            if fileoff <= off < fileoff + filesize:
                return vmaddr + (off - fileoff)
        return None

    def in_text(self, va):
        return self.text_va <= va < self.text_va + self.text_size

    def at(self, va):
        return self.code[(va - self.text_va) >> 2]

    def cstring_start_va(self, needle):
        out = []
        for h in _find_offsets(self.data, needle):
            start = self.data.rfind(b"\x00", 0, h) + 1
            va = self.off_to_va(start)
            if va is not None and va not in out:
                out.append(va)
        return out

    def cstring_at(self, va):
        off = self.va_to_off(va)
        end = self.data.find(b"\x00", off)
        return self.data[off:end if end >= 0 else off]


def _is_prologue(w):
    if (w & 0xFF0003FF) == 0xD10003FF:
        return True
    if (w & 0xFFC003E0) == 0xA98003E0 and (w >> 21) & 1:
        return True
    if w in (0xD503237F, 0xD503233F, 0xD50323BF, 0xD50323FF):
        return True
    return False


def _is_terminator(w):
    if w == 0xD65F03C0:
        return True
    if (w & 0xFC000000) == 0x14000000:
        return True
    if (w & 0xFFFFFC1F) == 0xD61F0000:
        return True
    if (w & 0xFFE0001F) == 0xD4200000:
        return True
    return False


def _bl_target(w, pc):
    if (w & 0xFC000000) != 0x94000000:
        return None
    imm = w & 0x03FFFFFF
    if imm & 0x02000000:
        imm |= ~0x03FFFFFF
    return pc + imm * 4


def _ldr_uimm(w):
    if (w & 0xFFC00000) == 0xF9400000:
        return "X", w & 0x1F, (w >> 5) & 0x1F, ((w >> 10) & 0xFFF) * 8
    if (w & 0xFFC00000) == 0xB9400000:
        return "W", w & 0x1F, (w >> 5) & 0x1F, ((w >> 10) & 0xFFF) * 4
    return None


def _is_cmp_w_imm(w, imm12):
    return (w & 0xFFC0001F) == 0x7100001F and ((w >> 10) & 0xFFF) == imm12


def _is_mov_reg(w):
    if (w & 0xFFE0FFE0) == 0xAA0003E0:
        return w & 0x1F, (w >> 16) & 0x1F
    return None


class _Scan:
    def __init__(self, image, anchor_pages):
        code = image.code
        n = image.ninsn
        base = image.text_va

        bl_site = array("q")
        bl_dst = array("q")
        cmp_scene = []
        entry_set = set()
        adrp_sites = []

        prev = 0
        text_end = base + image.text_size
        for i in range(n):
            w = code[i]
            top = w & 0xFC000000
            if top == 0x94000000:
                imm = w & 0x03FFFFFF
                if imm & 0x02000000:
                    imm |= ~0x03FFFFFF
                dst = base + i * 4 + imm * 4
                if base <= dst < text_end:
                    bl_site.append(base + i * 4)
                    bl_dst.append(dst)
                    entry_set.add(dst)
            elif (w & 0x9F000000) == 0x90000000:
                pc = base + i * 4
                imm = (((w >> 5) & 0x7FFFF) << 2) | ((w >> 29) & 3)
                if imm & (1 << 20):
                    imm |= ~((1 << 21) - 1)
                page = (pc & ~0xFFF) + (imm << 12)
                if page in anchor_pages:
                    adrp_sites.append((i, w & 0x1F, page))
            if _is_cmp_w_imm(w, _SCENE_CONST):
                cmp_scene.append(i)
            if _is_prologue(w) and i > 0 and _is_terminator(prev):
                entry_set.add(base + i * 4)
            prev = w

        self.image = image
        self.bl_site = bl_site
        self.bl_dst = bl_dst
        self.cmp_scene = cmp_scene
        self.adrp_sites = adrp_sites
        self.entries = sorted(entry_set)

    def entry_of(self, va):
        i = bisect.bisect_right(self.entries, va) - 1
        return self.entries[i] if i >= 0 else None

    def _next_entry(self, entry):
        i = bisect.bisect_right(self.entries, entry)
        return self.entries[i] if i < len(self.entries) else (self.image.text_va + self.image.text_size)

    def callees(self, entry):
        end = self._next_entry(entry)
        lo = bisect.bisect_left(self.bl_site, entry)
        hi = bisect.bisect_left(self.bl_site, end)
        return set(self.bl_dst[lo:hi])

    def bfs_down(self, root, max_depth):
        dist = {root: 0}
        frontier = [root]
        for depth in range(1, max_depth + 1):
            nxt = []
            for fn in frontier:
                for c in self.callees(fn):
                    if c not in dist:
                        dist[c] = depth
                        nxt.append(c)
            frontier = nxt
            if not frontier:
                break
        return dist

    def xrefs(self, targets):
        code = self.image.code
        base = self.image.text_va
        n = self.image.ninsn
        out = {t: [] for t in targets}
        for i, rd, page in self.adrp_sites:
            for j in range(1, 12):
                if i + j >= n:
                    break
                nxt = code[i + j]
                if (nxt & 0xFF000000) == 0x91000000 and ((nxt >> 5) & 0x1F) == rd:
                    imm12 = (nxt >> 10) & 0xFFF
                    shift = (nxt >> 22) & 1
                    dest = page + (imm12 << (12 if shift else 0))
                    if dest in out:
                        out[dest].append(base + i * 4)
                    break
                if (nxt & 0x9F000000) == 0x90000000 and (nxt & 0x1F) == rd:
                    break
        return out


def _pages_of(vas):
    return {va & ~0xFFF for va in vas}


def _find_onloadstart(image, scan):
    index_cc = [va for va in image.cstring_start_va(_ANCHOR_INDEX_CC)
                if b"_osr.cc" not in image.cstring_at(va)]
    load_name = image.cstring_start_va(_ANCHOR_LOADSTART_NAME)
    if not index_cc:
        raise RuntimeError("anchor string not found: applet_index_container.cc")
    if not load_name:
        raise RuntimeError("no cstring contains OnLoadStart")
    xr = scan.xrefs(set(index_cc) | set(load_name))

    def funcs(starts):
        d = {}
        for s in starts:
            for site in xr.get(s, []):
                e = scan.entry_of(site)
                if e is not None:
                    d.setdefault(e, []).append(site)
        return d

    both = sorted(set(funcs(index_cc)) & set(funcs(load_name)))
    if len(both) != 1:
        raise RuntimeError(
            "cannot uniquely identify AppletIndexContainer::OnLoadStart: "
            f"{len(both)} candidates ({', '.join(hex(x) for x in both[:8]) or 'none'})"
        )
    return both[0]


def _scene_candidates(image, scan, back=8, max_depth=8):
    code = image.code
    base = image.text_va
    out = []
    for i in scan.cmp_scene:
        cmp_rn = (code[i] >> 5) & 0x1F
        final = None
        for k in range(1, back + 1):
            if i - k < 0:
                break
            d = _ldr_uimm(code[i - k])
            if d and d[0] == "W" and d[1] == cmp_rn:
                final = (i - k, d)
                break
        if not final:
            continue
        idx, (_, _rt, rn, off) = final
        chain = [off]
        cur_reg, cur_idx, root_reg = rn, idx, rn
        for _ in range(max_depth):
            step = None
            for k in range(1, back + 1):
                if cur_idx - k < 0:
                    break
                d = _ldr_uimm(code[cur_idx - k])
                if d and d[0] == "X" and d[1] == cur_reg:
                    step = (cur_idx - k, d)
                    break
            if not step:
                break
            cur_idx, (_, _rt2, rn2, off2) = step
            chain.append(off2)
            cur_reg = root_reg = rn2
        chain.reverse()
        cmp_va = base + i * 4
        entry = scan.entry_of(cmp_va)
        if entry is None:
            continue
        entry_i = (entry - base) >> 2
        root_ok = root_reg == 0 or _mov_from_x0(code, entry_i, cur_idx, root_reg)
        if root_ok:
            out.append((entry, chain))
    return out


def _mov_from_x0(code, i0, i1, reg):
    for j in range(i0, i1):
        mv = _is_mov_reg(code[j])
        if mv and mv[0] == reg and mv[1] == 0:
            return True
    return False


def _find_scene(image, scan, onload):
    cands = _scene_candidates(image, scan)
    dist = scan.bfs_down(onload, max_depth=8)
    reach = [(dist[e], e, chain) for e, chain in cands if e in dist]
    if not reach:
        raise RuntimeError("no scene gate reachable from OnLoadStart (x0 -> LDR chain -> cmp #1101)")
    reach.sort(key=lambda t: (t[0], t[1]))
    best_depth = reach[0][0]
    top = {e: chain for d, e, chain in reach if d == best_depth}
    if len(top) != 1:
        raise RuntimeError(
            f"scene gate ambiguous at depth {best_depth}: {', '.join(hex(e) for e in sorted(top))}"
        )
    entry, chain = next(iter(top.items()))
    return entry, chain


def _find_cdp_filter(image, scan, lookahead=8):
    names = image.cstring_start_va(_ANCHOR_FILTER)
    if not names:
        raise RuntimeError("anchor string not found: SendToClientFilter")
    xr = scan.xrefs(set(names))
    sites = sorted({s for n in names for s in xr.get(n, [])})
    found = set()
    for site in sites:
        entry = scan.entry_of(site)
        if entry is None:
            continue
        va = entry
        while va < site:
            t = _cdp_pattern_at(image, va, lookahead)
            if t is not None:
                found.add(t)
                break
            va += 4
    if len(found) != 1:
        raise RuntimeError(
            "cannot uniquely identify the SendToClientFilter callee "
            f"({len(found)} candidates): expected `BL; ldr w,[x0,#8]; cmp #6`"
        )
    return next(iter(found))


def _cdp_pattern_at(image, blva, lookahead):
    t = _bl_target(image.at(blva), blva)
    if t is None or not image.in_text(t):
        return None
    saved = {0}
    state_reg = None
    for k in range(1, lookahead + 1):
        w = image.at(blva + k * 4)
        mv = _is_mov_reg(w)
        if mv and mv[1] in saved:
            saved.add(mv[0])
        d = _ldr_uimm(w)
        if d and d[0] == "W" and d[2] in saved and d[3] == _FILTER_STATE_OFF:
            state_reg = d[1]
        if state_reg is not None and _is_cmp_w_imm(w, _FILTER_DROP_STATE) and ((w >> 5) & 0x1F) == state_reg:
            return t
    return None


def extract_arm64(binary):
    data = binary.read_bytes()
    image = _Image(data)

    anchor_vas = (
        image.cstring_start_va(_ANCHOR_INDEX_CC)
        + image.cstring_start_va(_ANCHOR_LOADSTART_NAME)
        + image.cstring_start_va(_ANCHOR_FILTER)
    )
    scan = _Scan(image, _pages_of(anchor_vas))

    onload = _find_onloadstart(image, scan)
    scene_entry, scene_chain = _find_scene(image, scan, onload)
    cdp = _find_cdp_filter(image, scan)

    return {
        "LoadStartHookOffset": hex(onload),
        "SceneGateOffset": hex(scene_entry),
        "CDPFilterHookOffset": hex(cdp),
        "SceneChain": scene_chain,
    }
