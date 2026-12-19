import struct

import capstone
from capstone import x86 as _x86

_LOADSTART_ANCHORS = (
    b"virtual void applet::AppletIndexContainer::OnLoadStart",
    b"[Perf] AppletIndexContainer::OnLoadStart",
    b"[perf] AppletIndexContainer::OnLoadStart",
)
_ANCHOR_FILTER = b"SendToClientFilter"
_ANCHOR_DEVTOOLS_CC = b"devtools_web_socket_server.cc"
_SCENE_CONST = 0x44D
_ASCII_9421 = b"9421"

_DIR_EXCEPTION = 3


def _find_offsets(data, needle):
    hits, i = [], 0
    while True:
        i = data.find(needle, i)
        if i < 0:
            return hits
        hits.append(i)
        i += 1


def _u16(data, off):
    return struct.unpack_from("<H", data, off)[0]


def _u32(data, off):
    return struct.unpack_from("<I", data, off)[0]


def _parse_pe(data):
    if data[:2] != b"MZ":
        raise ValueError("not a PE (missing MZ)")
    e_lfanew = _u32(data, 0x3C)
    if data[e_lfanew:e_lfanew + 4] != b"PE\x00\x00":
        raise ValueError("not a PE (missing PE signature)")
    coff = e_lfanew + 4
    nsects = _u16(data, coff + 2)
    opt_size = _u16(data, coff + 16)
    opt = coff + 20
    if _u16(data, opt) != 0x20B:
        raise ValueError("only PE32+ (x64) is supported")
    num_dirs = _u32(data, opt + 108)
    dirs = opt + 112
    sects_off = opt + opt_size

    sections = []
    text_rva = text_size = 0
    for i in range(nsects):
        s = sects_off + i * 40
        name = data[s:s + 8].split(b"\x00")[0]
        vsize = _u32(data, s + 8)
        va = _u32(data, s + 12)
        raw = _u32(data, s + 20)
        sections.append((va, vsize, raw))
        if name == b".text" or (name.startswith(b".text") and not text_rva):
            text_rva, text_size = va, vsize
    if not text_rva:
        raise ValueError("no .text section")

    exc_rva = exc_size = 0
    if num_dirs > _DIR_EXCEPTION:
        exc_rva = _u32(data, dirs + _DIR_EXCEPTION * 8)
        exc_size = _u32(data, dirs + _DIR_EXCEPTION * 8 + 4)
    return sections, text_rva, text_size, exc_rva, exc_size


def _rva_to_off(sections, rva):
    for va, vsize, raw in sections:
        if va <= rva < va + max(vsize, 1):
            return raw + (rva - va)
    return None


def _off_to_rva(sections, foff):
    for va, vsize, raw in sections:
        if raw <= foff < raw + max(vsize, 1):
            return va + (foff - raw)
    return None


def _pdata_functions(data, sections, exc_rva, exc_size):
    if not exc_rva or exc_size < 12:
        return []
    off = _rva_to_off(sections, exc_rva)
    if off is None:
        return []
    funcs = []
    for i in range(exc_size // 12):
        begin = _u32(data, off + i * 12)
        end = _u32(data, off + i * 12 + 4)
        if begin and end > begin:
            funcs.append((begin, end))
    funcs.sort()
    return funcs


def _containing(funcs, rva):
    lo, hi = 0, len(funcs)
    while lo < hi:
        mid = (lo + hi) // 2
        begin, end = funcs[mid]
        if rva < begin:
            hi = mid
        elif rva >= end:
            lo = mid + 1
        else:
            return begin, end
    return None


def _pick_function(funcs, sites):
    counts = {}
    for s in sites:
        fn = _containing(funcs, s)
        if fn:
            counts[fn] = counts.get(fn, 0) + 1
    if not counts:
        return None
    return max(counts, key=lambda fn: (counts[fn], -fn[0]))


def _lea_xrefs(data, sections, text_rva, text_size, targets):
    text_off = _rva_to_off(sections, text_rva)
    if text_off is None:
        return {}
    raw = data[text_off:text_off + text_size]
    xrefs = {t: [] for t in targets}
    n = len(raw)
    i = 0
    while i < n - 6:
        j = raw.find(b"\x8d", i + 1)
        if j < 0 or j + 5 >= n:
            break
        if raw[j - 1] in (0x48, 0x4C) and (raw[j + 1] & 0xC7) == 0x05:
            disp = struct.unpack_from("<i", raw, j + 2)[0]
            dest = (text_rva + (j - 1) + 7 + disp) & 0xFFFFFFFF
            if dest in targets:
                xrefs[dest].append(text_rva + (j - 1))
            i = j + 6
            continue
        i = j + 1
    return xrefs


_CS = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_64)
_CS.detail = True

_GPR_NAMES = (
    ("rax", "eax", "ax", "al", "ah"),
    ("rcx", "ecx", "cx", "cl", "ch"),
    ("rdx", "edx", "dx", "dl", "dh"),
    ("rbx", "ebx", "bx", "bl", "bh"),
    ("rsp", "esp", "sp", "spl"),
    ("rbp", "ebp", "bp", "bpl"),
    ("rsi", "esi", "si", "sil"),
    ("rdi", "edi", "di", "dil"),
    ("r8", "r8d", "r8w", "r8b"),
    ("r9", "r9d", "r9w", "r9b"),
    ("r10", "r10d", "r10w", "r10b"),
    ("r11", "r11d", "r11w", "r11b"),
    ("r12", "r12d", "r12w", "r12b"),
    ("r13", "r13d", "r13w", "r13b"),
    ("r14", "r14d", "r14w", "r14b"),
    ("r15", "r15d", "r15w", "r15b"),
)
_GPR_INDEX = {name: i for i, names in enumerate(_GPR_NAMES) for name in names}


def _reg_idx(insn, reg):
    if reg == 0:
        return None
    return _GPR_INDEX.get(insn.reg_name(reg))


def _mem_base_idx(insn, mem):
    if mem.index != 0 and mem.scale != 0:
        return None
    if mem.base == 0:
        return None
    return _GPR_INDEX.get(insn.reg_name(mem.base))


def _disasm(data, sections, begin, end):
    if end <= begin:
        return []
    off = _rva_to_off(sections, begin)
    if off is None:
        return []
    return list(_CS.disasm(bytes(data[off:off + (end - begin)]), begin))


def _first_call(data, sections, begin, end):
    for insn in _disasm(data, sections, begin, min(end, begin + 0x200)):
        if insn.id == _x86.X86_INS_CALL and insn.operands and insn.operands[0].type == _x86.X86_OP_IMM:
            return insn.operands[0].imm & 0xFFFFFFFF
    return None


def _rel32_calls(data, sections, begin, end):
    out = []
    for insn in _disasm(data, sections, begin, end):
        if insn.id == _x86.X86_INS_CALL and insn.operands and insn.operands[0].type == _x86.X86_OP_IMM:
            out.append(insn.operands[0].imm & 0xFFFFFFFF)
    return out


def _naked_end(data, sections, rva, limit=0x80):
    for insn in _disasm(data, sections, rva, rva + limit):
        if insn.id == _x86.X86_INS_RET:
            return insn.address + insn.size
        if insn.id == _x86.X86_INS_INT3 and insn.address > rva:
            return insn.address
    return rva + limit


def _span(data, sections, funcs, rva):
    fn = _containing(funcs, rva)
    if fn:
        return fn
    return rva, _naked_end(data, sections, rva)


def _cstring_start_rvas(data, sections, needle):
    rvas = []
    for off in _find_offsets(data, needle):
        start = off
        while start > 0 and data[start - 1] != 0:
            start -= 1
        r = _off_to_rva(sections, start)
        if r is not None:
            rvas.append(r)
        r2 = _off_to_rva(sections, off)
        if r2 is not None:
            rvas.append(r2)
    return sorted(set(rvas))


def _load_thunk_disp(data, sections, rva):
    insns = _disasm(data, sections, rva, rva + 16)
    if len(insns) < 2:
        return None
    mov, ret = insns[0], insns[1]
    if mov.id != _x86.X86_INS_MOV or ret.id != _x86.X86_INS_RET or ret.size != 1:
        return None
    ops = mov.operands
    if len(ops) != 2 or ops[0].type != _x86.X86_OP_REG or ops[1].type != _x86.X86_OP_MEM:
        return None
    m = ops[1].mem
    if mov.reg_name(ops[0].reg) != "rax" or m.index != 0 or mov.reg_name(m.base) != "rcx":
        return None
    return m.disp


def _scene_step(insn, slots, found, data, sections, follow_thunks):
    iid = insn.id
    ops = insn.operands
    if iid == _x86.X86_INS_MOV and len(ops) == 2:
        dst, src = ops[0], ops[1]
        if dst.type == _x86.X86_OP_REG and src.type == _x86.X86_OP_REG:
            s, d = _reg_idx(insn, src.reg), _reg_idx(insn, dst.reg)
            if d is not None:
                if s is not None and s in slots:
                    slots[d] = list(slots[s])
                elif d in slots:
                    del slots[d]
        elif dst.type == _x86.X86_OP_REG and src.type == _x86.X86_OP_MEM:
            d, b = _reg_idx(insn, dst.reg), _mem_base_idx(insn, src.mem)
            if d is not None and b is not None:
                if b in slots:
                    slots[d] = list(slots[b]) + [src.mem.disp]
                elif d in slots:
                    del slots[d]
    elif iid == _x86.X86_INS_LEA and len(ops) == 2:
        dst, mem = ops[0], ops[1].mem
        d, b = _reg_idx(insn, dst.reg), _mem_base_idx(insn, mem)
        if d is not None and b is not None and mem.disp == 0:
            if b in slots:
                slots[d] = list(slots[b])
            elif d in slots:
                del slots[d]
    elif (iid == _x86.X86_INS_CMP and len(ops) == 2
          and ops[1].type == _x86.X86_OP_IMM and ops[1].imm == _SCENE_CONST):
        op0 = ops[0]
        if op0.type == _x86.X86_OP_REG:
            r = _reg_idx(insn, op0.reg)
            if r is not None and slots.get(r):
                found.append(list(slots[r]))
        elif op0.type == _x86.X86_OP_MEM:
            b = _mem_base_idx(insn, op0.mem)
            if b is not None and b in slots:
                found.append(list(slots[b]) + [op0.mem.disp])
    elif (follow_thunks and iid == _x86.X86_INS_CALL
          and ops and ops[0].type == _x86.X86_OP_IMM):
        td = _load_thunk_disp(data, sections, ops[0].imm & 0xFFFFFFFF)
        if td is not None and 1 in slots:
            slots[0] = list(slots[1]) + [td]


def _scene_chain_from(data, sections, funcs, entry, follow_thunks):
    fn = _containing(funcs, entry)
    if fn and fn[0] == entry:
        begin, end = fn
    else:
        begin = entry
        end = _naked_end(data, sections, entry)
        if fn:
            end = min(end, fn[1])

    slots = {1: []}
    found = []
    for n, insn in enumerate(_disasm(data, sections, begin, end)):
        if n >= 256:
            break
        _scene_step(insn, slots, found, data, sections, follow_thunks)

    uniq = {tuple(c) for c in found if c}
    if len(uniq) != 1:
        return None
    chain = [int(x) for x in next(iter(uniq))]
    if any(x < 0 or x > 0x10000 for x in chain):
        return None
    return chain


def _reachable_entries(data, sections, funcs, start, max_depth):
    seen = {start}
    layer = [start]
    for _ in range(max_depth):
        nxt = []
        for e in layer:
            begin, end = _span(data, sections, funcs, e)
            for t in _rel32_calls(data, sections, begin, end):
                if t not in seen:
                    seen.add(t)
                    nxt.append(t)
        layer = nxt
        if not layer:
            break
    return seen


def _fn_has_bytes(data, sections, funcs, entry, needle):
    begin, end = _span(data, sections, funcs, entry)
    off = _rva_to_off(sections, begin)
    if off is None:
        return False
    return needle in data[off:off + (end - begin)]


def _find_reconnect(data, sections, funcs, onload, cc_sites):
    lea_fns = set()
    for s in cc_sites:
        fn = _containing(funcs, s)
        if fn:
            lea_fns.add(fn[0])

    def _disambiguate(hit):
        if len(hit) == 1:
            return hit[0]
        tagged = [e for e in hit if _fn_has_bytes(data, sections, funcs, e, _ASCII_9421)]
        if len(tagged) == 1:
            return tagged[0]
        raise RuntimeError("reconnect function ambiguous among " + ", ".join(hex(x) for x in hit))

    for depth in (1, 3):
        reach = _reachable_entries(data, sections, funcs, onload, depth)
        hit = sorted(reach & lea_fns)
        if hit:
            return _disambiguate(hit)

    reach = _reachable_entries(data, sections, funcs, onload, 3)
    hit = [e for e in sorted(reach) if e != onload and _fn_has_bytes(data, sections, funcs, e, _ASCII_9421)]
    if len(hit) == 1:
        return hit[0]
    raise RuntimeError(
        "no reconnect function: OnLoadStart does not reach a devtools_web_socket_server.cc / '9421' site"
    )


def _find_scene_gate(data, sections, funcs, text_rva, text_size, onload, xrefs):
    cc_rvas = _cstring_start_rvas(data, sections, _ANCHOR_DEVTOOLS_CC)
    cc_sites = []
    for r in cc_rvas:
        cc_sites.extend(xrefs.get(r, []))
    if not cc_sites and cc_rvas:
        extra = _lea_xrefs(data, sections, text_rva, text_size, set(cc_rvas))
        for r in cc_rvas:
            cc_sites.extend(extra.get(r, []))

    reconnect = _find_reconnect(data, sections, funcs, onload, cc_sites)
    rec_begin, rec_end = _span(data, sections, funcs, reconnect)
    callees = _rel32_calls(data, sections, rec_begin, rec_end)

    cands = []
    for t in callees:
        chain = _scene_chain_from(data, sections, funcs, t, follow_thunks=False)
        if not chain:
            continue
        b, e = _span(data, sections, funcs, t)
        cands.append((e - b, t, chain))

    if cands:
        cands.sort(key=lambda x: (x[0], x[1]))
        best_size = cands[0][0]
        top = [(t, ch) for sz, t, ch in cands if sz == best_size]
        chains = {tuple(ch) for _t, ch in top}
        if len(chains) != 1:
            raise RuntimeError(
                "scene gate ambiguous at reconnect callees: " + ", ".join(hex(t) for t, _ch in top)
            )
        return top[0][0], top[0][1]

    chain = _scene_chain_from(data, sections, funcs, reconnect, follow_thunks=True)
    if chain:
        return reconnect, chain
    chain = _scene_chain_from(data, sections, funcs, reconnect, follow_thunks=False)
    if chain:
        return reconnect, chain
    raise RuntimeError("no rcx-rooted cmp #1101 reachable from the reconnect function")


def extract_pe(binary):
    data = binary.read_bytes()
    sections, text_rva, text_size, exc_rva, exc_size = _parse_pe(data)
    funcs = _pdata_functions(data, sections, exc_rva, exc_size)

    load_offs = {n: _find_offsets(data, n) for n in _LOADSTART_ANCHORS}
    filt_offs = _find_offsets(data, _ANCHOR_FILTER)
    all_offs = [o for offs in load_offs.values() for o in offs] + filt_offs
    targets = {r for o in all_offs if (r := _off_to_rva(sections, o)) is not None}
    targets.update(_cstring_start_rvas(data, sections, _ANCHOR_DEVTOOLS_CC))
    if not targets:
        raise RuntimeError(
            "no anchor strings in flue.dll (OnLoadStart signature / SendToClientFilter); "
            "the build may have renamed them"
        )
    xrefs = _lea_xrefs(data, sections, text_rva, text_size, targets)

    def sites_for(offs):
        rvas = [r for o in offs if (r := _off_to_rva(sections, o)) is not None]
        return sorted({site for r in rvas for site in xrefs.get(r, [])})

    out = {}

    for needle in _LOADSTART_ANCHORS:
        sites = sites_for(load_offs[needle])
        if not sites:
            continue
        fn = _pick_function(funcs, sites) if funcs else None
        out["LoadStartHookOffset"] = hex(fn[0] if fn else sites[0])
        break

    filt_sites = sites_for(filt_offs)
    if filt_sites:
        fn = _pick_function(funcs, filt_sites) if funcs else None
        if fn:
            cdp = _first_call(data, sections, fn[0], fn[1])
            if cdp:
                out["CDPFilterHookOffset"] = hex(cdp)

    onload = int(out["LoadStartHookOffset"], 16) if "LoadStartHookOffset" in out else None
    if onload is not None:
        try:
            gate, chain = _find_scene_gate(data, sections, funcs, text_rva, text_size, onload, xrefs)
            out["SceneGateOffset"] = hex(gate)
            out["SceneChain"] = chain
        except RuntimeError:
            pass

    if not out:
        raise RuntimeError(
            "anchor strings found but no LEA xref resolved to a function; "
            "locate LoadStartHookOffset / CDPFilterHookOffset by hand"
        )
    return out
