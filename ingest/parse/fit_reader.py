"""Reads the messages a parser wants from a FIT file, many times faster than fitdecode alone.

Most of a watch's file is messages we never read, and most of the rest is samples: a few plain
numbers each. fitdecode decodes every field of every message in Python, which made parsing nearly
all of a rebuild. Here a pass over the file's outline (its message definitions, whose field sizes
give the length of every data message) skips the first group and unpacks the second directly.
Everything else (sessions, laps, enums, arrays, developer fields) is copied into a small FIT file
for fitdecode. The scales, offsets and names are fitdecode's own, from its profile.

A file that isn't one intact FIT file goes to fitdecode whole, which reports what is wrong with it.
"""
import io
import struct
from collections.abc import Iterator, Mapping, Set
from datetime import datetime, timezone

import fitdecode
from fitdecode import profile, types
from fitdecode.processors import FIT_DATETIME_MIN, FIT_UTC_REFERENCE

# Integer base types: number in the file -> (struct format, size, the value that means "no value")
_INTEGERS = {
    0x01: ("b", 1, 0x7F), 0x02: ("B", 1, 0xFF), 0x0A: ("B", 1, 0),
    0x83: ("h", 2, 0x7FFF), 0x84: ("H", 2, 0xFFFF), 0x8B: ("H", 2, 0),
    0x85: ("i", 4, 0x7FFFFFFF), 0x86: ("I", 4, 0xFFFFFFFF), 0x8C: ("I", 4, 0),
}
_INTEGER_TYPES = frozenset({"sint8", "uint8", "uint8z", "sint16", "uint16", "uint16z", "sint32", "uint32", "uint32z"})
# Always kept: they describe the developer fields a message left to fitdecode may hold
_DEVELOPER = frozenset({profile.MESG_NUM_DEVELOPER_DATA_ID, profile.MESG_NUM_FIELD_DESCRIPTION})


class Row:
    """A message of plain numbers, read like a fitdecode data message."""
    __slots__ = ("name", "values")

    def __init__(self, name: str, values: dict):
        self.name = name
        self.values = values

    def get_value(self, field: str, *, fallback=None):
        return self.values.get(field, fallback)


def read_fit(data: bytes, wanted: Mapping[str, Set[str] | None],
             others: Set[str] = frozenset()) -> Iterator["Row | fitdecode.FitDataMessage"]:
    """The data messages in ``data`` that ``wanted`` names, in file order, with at least the fields it
    gives for each (None: all of them, decoded by fitdecode). ``others`` are the fields wanted from
    every other message fitdecode knows by name. Unwanted messages may come along too."""
    try:
        outline = _outline(data, wanted, others)
    except (IndexError, KeyError, struct.error):
        outline = None
    if outline is None:
        rows, reader = None, fitdecode.FitReader(io.BytesIO(data))
    else:
        # _outline checked the whole file's checksum, and the small file has none
        rows, reader = outline[0], fitdecode.FitReader(io.BytesIO(outline[1]), check_crc=fitdecode.CrcCheck.DISABLED)
    with reader as frames:
        decoded = (f for f in frames if isinstance(f, fitdecode.FitDataMessage))
        if rows is None:
            yield from decoded
        else:
            for row in rows:
                yield next(decoded) if row is None else row


def _crc_table() -> list[int]:
    """What two bytes, read as one little-endian number, do to the checksum."""
    one = []
    for n in range(256):
        for _ in range(8):
            n = (n >> 1) ^ 0xA001 if n & 1 else n >> 1
        one.append(n)
    first = [(n >> 8) ^ one[n & 0xFF] for n in range(1 << 16)]
    return [(n >> 8) ^ one[n & 0xFF] for n in first]


_CRC = _crc_table()


def crc16(data: bytes) -> int:
    """The FIT checksum (CRC-16/ARC), two bytes at a time."""
    crc, table = 0, _CRC
    for pair in struct.unpack_from(f"<{len(data) // 2}H", data):
        crc = table[crc ^ pair]
    if len(data) % 2:
        crc ^= data[-1]
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


def _outline(data: bytes, wanted, others) -> tuple[list[Row | None], bytes] | None:
    """The wanted messages, None standing for each one left to fitdecode, and the FIT file that holds
    those. None when ``data`` isn't one intact FIT file, or uses compressed timestamps (each of
    those builds on the messages before it)."""
    size, body_size, magic = struct.unpack_from("<B3xI4s", data)
    end = size + body_size
    if magic != b".FIT" or size not in (12, 14) or len(data) != end + 2:
        return None
    if crc16(data[:end]) != int.from_bytes(data[end:], "little"):
        return None
    rows: list[Row | None] = []
    body: list[bytes] = []
    # local message number -> (length of a data message, how to read it: None skips it, True leaves it to fitdecode)
    local: dict[int, tuple] = {}
    developer_names: dict[bytes, str | None] = {}    # field number + developer index -> the field's name
    described: dict[int, list[tuple[int, int, int]]] = {}    # local numbers of field_description -> its fields
    pos = size
    while pos < end:
        head = data[pos]
        if head & 0x80:
            return None
        if not head & 0x40:
            length, read = local[head & 0x0F]
            if read is True:
                rows.append(None)
                body.append(data[pos:pos + length])
                if described and head & 0x0F in described:
                    number, name = _developer_field(data[pos + 1:pos + length], described[head & 0x0F])
                    developer_names[number] = name
            elif read is not None:
                rows.append(read(data, pos + 1))
            pos += length
            continue
        endian = ">" if data[pos + 2] else "<"
        kind, count = struct.unpack_from(f"{endian}HB", data, pos + 3)
        stop = pos + 6 + 3 * count
        fields = [tuple(data[i:i + 3]) for i in range(pos + 6, stop, 3)]
        length = 1 + sum(f[1] for f in fields)
        developer = []
        if head & 0x20:
            n = data[stop]
            developer = [data[i:i + 3] for i in range(stop + 1, stop + 1 + 3 * n, 3)]
            length += sum(f[1] for f in developer)
            stop += 1 + 3 * n
        if any(f[1] == 0 for f in fields):
            return None
        # a developer field nothing described has no name: fitdecode warns about it
        names = [developer_names.get(bytes((f[0], f[2]))) for f in developer]
        read = _reading(kind, fields, endian, names, wanted, others)
        local[head & 0x0F] = (length, read)
        described.pop(head & 0x0F, None)
        if kind == profile.MESG_NUM_FIELD_DESCRIPTION:
            described[head & 0x0F] = fields
        if read is True:
            body.append(data[pos:stop])
        pos = stop
    if pos != end:
        return None
    small = b"".join(body)
    header = data[:4] + struct.pack("<I", len(small)) + data[8:12] + bytes(size - 12)
    return rows, header + small + bytes(2)


def _developer_field(message: bytes, fields: list[tuple[int, int, int]]) -> tuple[bytes, str | None]:
    """What a field_description names: (field number + developer index, name)."""
    values, at = {}, 0
    for number, size, _ in fields:
        values[number] = message[at:at + size]
        at += size
    return values[1] + values[0], types.parse_string(values[3])


def _reading(kind: int, fields: list[tuple[int, int, int]], endian: str, developer: list[str | None], wanted, others):
    """How to read the data messages of one definition: None (skip), True (fitdecode) or a function.
    ``developer`` are the names of its developer fields, which follow the others."""
    if kind in _DEVELOPER:
        return True
    message = profile.MESSAGE_TYPES.get(kind)
    if message is None:
        return None
    names = wanted.get(message.name, others)
    if names is None:
        return True
    if not names:
        return None
    if any(name is None or name in names for name in developer):
        return True
    fmt, columns = endian, []
    for number, size, base in fields:
        field = message.fields.get(number)
        made = [c.name for c in field.components or ()] if field else []
        if field is None or (field.name not in names and not names & set(made)):
            fmt += f"{size}x"
            continue
        code, width, missing = _INTEGERS.get(base, ("", 0, 0))
        date = field.type.name == "date_time"
        if size != width or field.subfields or not (date or field.type.name in _INTEGER_TYPES):
            return True
        # altitude and speed also stand for enhanced_altitude and enhanced_speed: one component, the same number
        if any(c.accumulate or c.bit_offset or c.bits != 8 * size or (c.scale, c.offset) != (field.scale, field.offset)
               for c in field.components or ()):
            return True
        fmt += code
        columns.append(((*made, field.name), missing, field.scale, field.offset, date))
    return _row_reader(message.name, struct.Struct(fmt).unpack_from, columns) if columns else None


def _row_reader(name: str, unpack, columns: list[tuple]):
    def read(data: bytes, pos: int) -> Row:
        values: dict = {}
        for raw, (names, missing, scale, offset, date) in zip(unpack(data, pos), columns):
            if raw == missing:
                raw = None
            elif date:
                if raw >= FIT_DATETIME_MIN:
                    raw = datetime.fromtimestamp(FIT_UTC_REFERENCE + raw, timezone.utc)
            else:
                if scale:
                    raw = raw / scale
                if offset:
                    raw = raw - offset
            for n in names:
                if n not in values:     # a repeated name keeps its first value, as fitdecode does
                    values[n] = raw
        return Row(name, values)
    return read
