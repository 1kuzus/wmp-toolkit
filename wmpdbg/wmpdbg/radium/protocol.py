import zlib

CATEGORY_CHROME_DEVTOOLS = "chromeDevtools"
CATEGORY_CHROME_DEVTOOLS_RESULT = "chromeDevtoolsResult"
_COMPRESS_ZLIB = 1

_WIRE_VARINT = 0
_WIRE_I64 = 1
_WIRE_LEN = 2
_WIRE_I32 = 5


def _read_varint(buf, pos):
    result = shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, pos
        shift += 7


def _put_varint(out, value):
    if value < 0:
        value &= (1 << 64) - 1
    while True:
        chunk = value & 0x7F
        value >>= 7
        out.append(chunk | 0x80 if value else chunk)
        if not value:
            return


def _put_tag(out, field, wire):
    _put_varint(out, (field << 3) | wire)


def _put_varint_field(out, field, value):
    _put_tag(out, field, _WIRE_VARINT)
    _put_varint(out, value)


def _put_bytes_field(out, field, raw):
    _put_tag(out, field, _WIRE_LEN)
    _put_varint(out, len(raw))
    out += raw


def _split_fields(buf):
    fields = {}
    pos, end = 0, len(buf)
    while pos < end:
        tag, pos = _read_varint(buf, pos)
        field, wire = tag >> 3, tag & 7
        if wire == _WIRE_VARINT:
            value, pos = _read_varint(buf, pos)
        elif wire == _WIRE_LEN:
            length, pos = _read_varint(buf, pos)
            value = buf[pos:pos + length]
            pos += length
        elif wire == _WIRE_I64:
            value = buf[pos:pos + 8]
            pos += 8
        elif wire == _WIRE_I32:
            value = buf[pos:pos + 4]
            pos += 4
        else:
            raise ValueError(f"unsupported wire type {wire}")
        fields.setdefault(field, []).append(value)
    return fields


def _as_str(value):
    return value.decode("utf-8", "replace") if isinstance(value, (bytes, bytearray)) else ""


def encode_chrome_devtools(payload, op_id=0, jscontext_id="", seq=0):
    inner = bytearray()
    if op_id:
        _put_varint_field(inner, 1, op_id)
    _put_bytes_field(inner, 2, payload.encode("utf-8"))
    _put_bytes_field(inner, 3, (jscontext_id or "").encode("utf-8"))

    msg = bytearray()
    _put_varint_field(msg, 1, seq)
    _put_bytes_field(msg, 3, CATEGORY_CHROME_DEVTOOLS.encode("utf-8"))
    _put_bytes_field(msg, 4, bytes(inner))
    _put_varint_field(msg, 5, 0)
    return bytes(msg)


def decode_debug_message(raw):
    fields = _split_fields(raw)
    category = _as_str(fields.get(3, [b""])[0])
    data = fields.get(4, [b""])[0]
    data = bytes(data) if isinstance(data, (bytes, bytearray)) else b""
    compress = fields.get(5, [0])[0]
    if data and isinstance(compress, int) and (compress & _COMPRESS_ZLIB):
        data = zlib.decompress(data)
    return category, data


def decode_chrome_devtools(inner):
    fields = _split_fields(inner)
    return _as_str(fields.get(2, [b""])[0]), _as_str(fields.get(3, [b""])[0])
