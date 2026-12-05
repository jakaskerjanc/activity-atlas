"""Keep every test off the network and off the developer's real R2 settings."""
import copy
import io
import os

import pytest

from ingest import config
from ingest.parse import fit as _fit

# fitdecode is pure Python: parsing outdoor.fit costs ~1 s and the suite parses it
# dozens of times. Parsing is a pure function of the bytes, so memoise it for the
# session and hand every caller its own copy. Patched before any test module (or
# ingest module that does `from .parse.fit import parse_fit`) is imported.
_parse_fit, _parsed = _fit.parse_fit, {}


def _cached_parse_fit(fileobj, geometry: bool = True):
    data = fileobj.read()
    key = (data, geometry)
    if key not in _parsed:
        _parsed[key] = _parse_fit(io.BytesIO(data), geometry)
    return copy.deepcopy(_parsed[key])


_fit.parse_fit = _cached_parse_fit


@pytest.fixture(autouse=True)
def _isolate_r2_settings(request, monkeypatch, tmp_path_factory):
    # The opt-in live R2 test needs the real settings.
    if getattr(request.module, "USES_LIVE_R2", False):
        return
    for name in [n for n in os.environ if n.startswith("R2_")] + ["ARCHIVE_URL"]:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(config, "DOTENV_FILE", str(tmp_path_factory.getbasetemp() / "no-such-dotenv"))
