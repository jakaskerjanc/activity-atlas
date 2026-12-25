"""read_fit gives what fitdecode gives, on the fixtures and on small files built for each special case."""
import io
import os
import struct
import warnings

import fitdecode
import pytest

from ingest.parse import fit, monitoring
from ingest.parse.fit_reader import Row, crc16, read_fit

FIX = os.path.join(os.path.dirname(__file__), "fixtures")
RECORD_FIELDS = fit._WANTED["record"]
T0 = 1_100_000_000          # a FIT time (seconds since 1989-12-31)


def plain(data: bytes):
    with fitdecode.FitReader(io.BytesIO(data)) as fr:
        return [f for f in fr if isinstance(f, fitdecode.FitDataMessage)]


def values(messages, name, fields):
    return [{f: m.get_value(f, fallback="absent") for f in fields} for m in messages if m.name == name]


def definition(local, kind, fields, developer=(), endian="<"):
    """fields: (number, size, base type); developer: (number, size, developer index)."""
    head = bytes([0x40 | (0x20 if developer else 0) | local, 0, endian == ">"])
    out = head + struct.pack(f"{endian}HB", kind, len(fields)) + b"".join(bytes(f) for f in fields)
    return out + (bytes([len(developer)]) + b"".join(bytes(f) for f in developer) if developer else b"")


def fit_file(*parts: bytes) -> bytes:
    body = b"".join(parts)
    data = struct.pack("<BBHI4sH", 14, 0x20, 2100, len(body), b".FIT", 0) + body
    return data + struct.pack("<H", crc16(data))


TIME, HR, ALTITUDE, HIGH_ALTITUDE = (253, 4, 0x86), (3, 1, 0x02), (2, 2, 0x84), (78, 4, 0x86)


def assert_same(data, fields=("timestamp", "heart_rate", "altitude", "enhanced_altitude"), kind="record"):
    got = list(read_fit(data, {"record": RECORD_FIELDS}))
    assert values(got, kind, fields) == values(plain(data), kind, fields) != []
    return got


def test_crc16_check_value():
    assert crc16(b"123456789") == 0xBB3D        # CRC-16/ARC's published check value


@pytest.mark.parametrize("length", [1, 2, 255, 256])
def test_crc16_matches_fitdecode(length):
    data = bytes((7 * i + 3) % 256 for i in range(length))
    assert crc16(data) == fitdecode.utils.compute_crc(data)


@pytest.mark.parametrize("name, wanted, others", [
    ("outdoor.fit", fit._WANTED, frozenset()), ("indoor.fit", fit._WANTED, frozenset()),
    ("monitoring.fit", monitoring._WANTED, frozenset({"timestamp"}))])
def test_fixtures_read_as_fitdecode_reads_them(name, wanted, others):
    with open(os.path.join(FIX, name), "rb") as f:
        data = f.read()
    got, expected = list(read_fit(data, wanted, others)), plain(data)
    assert any(isinstance(m, Row) for m in got)
    for kind, fields in wanted.items():
        if fields is None:
            fields = {f.name for m in expected if m.name == kind for f in m.fields}
        assert values(got, kind, fields) == values(expected, kind, fields)
    if others:      # the clock of a monitoring file: every message's timestamp, in file order
        times = [[t for m in ms if (t := m.get_value("timestamp", fallback=None)) is not None]
                 for ms in (got, expected)]
        assert times[0] == times[1]


def test_missing_values_and_scales():
    got = assert_same(fit_file(definition(0, 20, [TIME, HR, ALTITUDE]),
                               b"\0" + struct.pack("<IBH", T0, 150, 3000),
                               b"\0" + struct.pack("<IBH", T0 + 1, 0xFF, 0xFFFF)))
    assert all(isinstance(m, Row) for m in got)
    assert [m.get_value("enhanced_altitude") for m in got] == [100.0, None]
    assert got[1].get_value("heart_rate", fallback=7) is None and got[1].get_value("power", fallback=7) == 7


@pytest.mark.parametrize("fields, fmt, sample", [
    ([TIME, ALTITUDE, HIGH_ALTITUDE], "<IHI", (T0, 0xFFFF, 3500)),
    ([TIME, HIGH_ALTITUDE, ALTITUDE], "<IIH", (T0, 3500, 3000))])
def test_the_first_field_of_a_name_wins(fields, fmt, sample):
    assert_same(fit_file(definition(0, 20, fields), b"\0" + struct.pack(fmt, *sample)))


def test_big_endian_and_a_reused_local_number():
    assert_same(fit_file(definition(0, 20, [TIME, HR], endian=">"), b"\0" + struct.pack(">IB", T0, 120),
                         definition(0, 233, [(0, 4, 0x0D)]), b"\0abcd",
                         definition(0, 20, [HR, TIME]), b"\0" + struct.pack("<BI", 121, T0 + 1)))


@pytest.mark.parametrize("name, direct", [("Leg Spring", True), ("heart_rate", False)])
def test_developer_fields(name, direct):
    """An app's field is skipped, unless it has the name of one we read: fitdecode then sorts them out."""
    label = name.encode().ljust(16, b"\0")
    data = fit_file(definition(1, 207, [(3, 1, 0x02)]), b"\1\0",
                    definition(2, 206, [(0, 1, 0x02), (1, 1, 0x02), (2, 1, 0x02), (3, 16, 0x07)]),
                    b"\2" + bytes([0, 5, 0x02]) + label,
                    definition(0, 20, [TIME], developer=[(5, 1, 0)]), b"\0" + struct.pack("<IB", T0, 99))
    got = [m for m in assert_same(data) if m.name == "record"]
    assert [isinstance(m, Row) for m in got] == [direct]
    assert got[0].get_value("heart_rate", fallback=None) == (None if direct else 99)


def test_compressed_timestamps_go_to_fitdecode():
    data = fit_file(definition(0, 20, [TIME, HR]), b"\0" + struct.pack("<IB", T0, 120),
                    definition(1, 20, [HR]), bytes([0x80 | 1 << 5 | (T0 + 3) % 32, 121]))
    got = assert_same(data)
    assert not any(isinstance(m, Row) for m in got) and len(got) == 2


def test_a_bad_checksum_still_warns_and_a_cut_file_still_fails():
    data = fit_file(definition(0, 20, [TIME, HR]), b"\0" + struct.pack("<IB", T0, 120))
    with pytest.warns(UserWarning, match="mismatching CRC"):
        assert len(list(read_fit(data[:-2] + b"\0\0", {"record": RECORD_FIELDS}))) == 1
    with pytest.raises(fitdecode.FitError):
        list(read_fit(data[:-4], {"record": RECORD_FIELDS}))
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        assert len(list(read_fit(data, {"record": RECORD_FIELDS}))) == 1
