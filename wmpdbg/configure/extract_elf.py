import bisect
import struct
from pathlib import Path

from configure.extract_macho import extract_arm64_image
from configure.extract_x64 import X64BinaryImage, extract_x64

_EM_X86_64 = 62
_EM_AARCH64 = 183
_PT_LOAD = 1
_PT_GNU_EH_FRAME = 0x6474E550


class _ElfImage(X64BinaryImage):
    addr_mask = 0xFFFFFFFFFFFFFFFF

    def __init__(self, data):
        if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
            raise ValueError("only 64-bit little-endian ELF is supported")
        self.data = data
        _etype, self.e_machine = struct.unpack_from("<HH", data, 16)
        if self.e_machine not in (_EM_X86_64, _EM_AARCH64):
            raise ValueError(f"unsupported ELF architecture (e_machine={self.e_machine})")

        e_phoff, e_shoff = struct.unpack_from("<QQ", data, 32)
        e_phentsize, e_phnum, e_shentsize, e_shnum, e_shstrndx = struct.unpack_from("<HHHHH", data, 54)

        self.loads = []
        pt_eh_frame = None
        for i in range(e_phnum):
            off = e_phoff + i * e_phentsize
            p_type, p_flags, p_offset, p_vaddr, _pa, p_filesz, p_memsz, _al = struct.unpack_from("<IIQQQQQQ", data, off)
            if p_type == _PT_LOAD:
                self.loads.append((p_vaddr, p_memsz, p_offset, p_filesz, p_flags))
            elif p_type == _PT_GNU_EH_FRAME and pt_eh_frame is None:
                pt_eh_frame = (p_vaddr, p_offset, p_filesz)
        if not self.loads:
            raise ValueError("ELF has no PT_LOAD segments")
        self.base_vaddr = min(pv for pv, *_ in self.loads)

        sections = {}
        if e_shoff and e_shnum and e_shstrndx < e_shnum:
            shstr_off, shstr_sz = struct.unpack_from("<QQ", data, e_shoff + e_shstrndx * e_shentsize + 24)
            shstr = data[shstr_off:shstr_off + shstr_sz]
            for i in range(e_shnum):
                b = e_shoff + i * e_shentsize
                nm_i, st, _sf, sa, so, ssz = struct.unpack_from("<IIQQQQ", data, b)
                if st == 8:  # SHT_NOBITS
                    continue
                end = shstr.find(b"\x00", nm_i)
                nm = shstr[nm_i:end if end >= 0 else nm_i].decode("latin1")
                sections[nm] = (sa, so, ssz)

        if ".text" in sections:
            tva, self.text_off, self.text_size = sections[".text"]
            self.text_va = tva - self.base_vaddr
        else:
            exec_seg = next((seg for seg in self.loads if seg[4] & 1), None)
            if exec_seg is None:
                raise ValueError("ELF has no executable segment")
            self.text_va = exec_seg[0] - self.base_vaddr
            self.text_off = exec_seg[2]
            self.text_size = exec_seg[3]

        self._func_starts, self._func_ends = self._parse_eh_frame_hdr(sections, pt_eh_frame)
        self.preset_entries = self._func_starts
        if self.e_machine == _EM_AARCH64:
            self.code = memoryview(data)[self.text_off:self.text_off + (self.text_size & ~3)].cast("I")
            self.ninsn = len(self.code)

    def va_to_off(self, rva):
        va = rva + self.base_vaddr
        for pv, _pm, po, pf, _fl in self.loads:
            if pv <= va < pv + pf:
                return po + (va - pv)
        return None

    def off_to_va(self, foff):
        for pv, _pm, po, pf, _fl in self.loads:
            if po <= foff < po + pf:
                return (pv - self.base_vaddr) + (foff - po)
        return None

    def at(self, rva):
        return self.code[(rva - self.text_va) >> 2]

    def _parse_eh_frame_hdr(self, sections, pt_eh_frame):
        hdr_info = sections.get(".eh_frame_hdr") or pt_eh_frame
        if not hdr_info:
            return [], {}

        hdr_va_abs, hdr_off, _hdr_sz = hdr_info
        hdr_rva = hdr_va_abs - self.base_vaddr
        ver, _eh_enc, cnt_enc, tbl_enc = struct.unpack_from("<BBBB", self.data, hdr_off)
        if ver != 1 or cnt_enc != 0x03 or tbl_enc != 0x3B:
            return [], {}
        _eh_rel, fde_count = struct.unpack_from("<iI", self.data, hdr_off + 4)
        tbl_off = hdr_off + 12
        if tbl_off + fde_count * 8 > len(self.data):
            return [], {}

        starts = []
        fde_rvas = []
        for init_rel, fde_rel in struct.iter_unpack("<ii", memoryview(self.data)[tbl_off:tbl_off + fde_count * 8]):
            starts.append(hdr_rva + init_rel)
            fde_rvas.append(hdr_rva + fde_rel)

        ends = {}
        n = len(starts)
        for idx in range(n):
            fstart = starts[idx]
            next_start = starts[idx + 1] if idx + 1 < n else fstart + 0x2000
            fo = self.va_to_off(fde_rvas[idx])
            fend = next_start
            if fo is not None and fo + 16 <= len(self.data):
                pc_range, = struct.unpack_from("<I", self.data, fo + 12)
                if 0 < pc_range <= (next_start - fstart + 0x100):
                    fend = fstart + pc_range
            ends[fstart] = fend
        return starts, ends

    def func_end(self, entry):
        return self._func_ends.get(entry)

    def containing_fn(self, rva):
        if not self._func_starts:
            return None
        i = bisect.bisect_right(self._func_starts, rva) - 1
        if i < 0:
            return None
        b = self._func_starts[i]
        e = self._func_ends.get(b, b + 0x2000)
        if b <= rva < e:
            return b, e
        return None


def extract_elf(binary):
    image = _ElfImage(Path(binary).read_bytes())
    if image.e_machine == _EM_AARCH64:
        return extract_arm64_image(image)
    return extract_x64(image, abi="sysv")
