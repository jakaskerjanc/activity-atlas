import pytest

from ingest import db, engine
from ingest.archive import LocalArchive
from ingest.parse.dispatch import parse_bytes
from ingest.records import SourceRecord
from ingest.tests.factories import NOW, fixture_bytes, fresh, src
from ingest import matcher


def _strava(arch, pid, name, data):
    return SourceRecord("strava", pid, NOW, {"Activity ID": pid, "Activity Date": f"Aug {pid}, 2026, 6:30:00 AM",
                                              "Activity Name": "Run", "Activity Type": "Run"},
                        arch.put_blob(data) if data else None, name, {"kind": "strava_export"})


@pytest.mark.parametrize("many", [50, 1], ids=["in this process", "in worker processes"])
def test_apply_records_reads_each_file_and_warns_on_an_unreadable_one(tmp_path, monkeypatch, many):
    monkeypatch.setattr(engine, "_MANY_FILES", many)
    arch = LocalArchive(str(tmp_path))
    records = [_strava(arch, "1", "1.gpx", fixture_bytes("sample.gpx")), _strava(arch, "2", "2.fit", b"garbage"),
               _strava(arch, "3", None, None), _strava(arch, "4", "4.tcx", fixture_bytes("sample.tcx"))]
    conn = fresh()
    with pytest.warns(UserWarning, match="unreadable activity file 2.fit"):
        assert engine.apply_records(conn, arch, records, now=NOW)["insert"] == 4
    samples = dict(conn.execute("SELECT s.provider_activity_id, f.sample_count FROM activity_sources s "
                                "LEFT JOIN streams f USING (file_sha256)").fetchall())
    assert samples == {pid: len(parse_bytes(name, fixture_bytes(name)).streams["time"]) if name else None
                       for pid, name in (("1", "sample.gpx"), ("2", None), ("3", None), ("4", "sample.tcx"))}


def test_apply_records_counts_and_raw_files(tmp_path):
    arch = LocalArchive(str(tmp_path))
    sha = arch.put_blob(fixture_bytes("sample.gpx"))
    rec = SourceRecord("strava", "1", NOW, {"Activity ID": "1", "Activity Date": "Aug 1, 2026, 6:30:00 AM",
                                             "Activity Name": "Run", "Activity Type": "Run"},
                       sha, "1.gpx", {"kind": "strava_export"})
    conn = fresh()
    assert engine.apply_records(conn, arch, [rec], now=NOW) == {"insert": 1, "update": 0, "merge": 0}
    row = conn.execute("SELECT * FROM raw_files WHERE sha256=?", (sha,)).fetchone()
    assert (row["kind"], row["provider"], row["provider_ref"], row["original_name"]) == ("activity_file", "strava", "1", "1.gpx")
    assert engine.apply_records(conn, arch, [rec], now=NOW) == {"insert": 0, "update": 1, "merge": 0}


def test_mark_missing_deleted_only_in_range():
    conn = fresh()
    for pid, day in (("1", "2026-08-01"), ("2", "2026-08-02"), ("3", "2026-08-05")):
        matcher.reconcile(conn, src("strava", pid, day=day), now=NOW)
    n = engine.mark_missing_deleted(conn, "strava", {"1"}, "2026-08-01T00:00:00+00:00",
                                    "2026-08-03T00:00:00+00:00", now=NOW)
    assert n == 1
    deleted = [r[0] for r in conn.execute("SELECT provider_activity_id FROM activity_sources WHERE deleted_at IS NOT NULL")]
    assert deleted == ["2"]
