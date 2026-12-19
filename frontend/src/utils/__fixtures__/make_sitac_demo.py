# Run from backend/: .venv/Scripts/python ../frontend/src/utils/__fixtures__/make_sitac_demo.py ../frontend/src/utils/__fixtures__
"""Writes the fixture of the local reader's test: a small demo recording's export, and what the backend reads of it."""
import json, sys, tempfile
from pathlib import Path
sys.path.insert(0, ".")
from app.services import sitac_archive, sitac_demo, sitac_radio, sitac_store
from app.api.sitac_replay import _transmissions

out = Path(sys.argv[1])
start = 1_766_000_000.0
folder = Path(tempfile.mkdtemp()) / "rec"
d = sitac_demo.write(folder, start, minutes=4, pause_at_minute=1.5, pause_minutes=1, chunk_seconds=60)
(folder / "radio").mkdir()
(folder / "radio" / "blue-00.ogg").write_bytes(b"OggS" + bytes(64))
index = [{k: t.get(k) for k in sitac_radio.TRANSMISSION_FIELDS} for t in d.transmissions]
(folder / sitac_radio.TRANSMISSIONS).write_text(json.dumps(index), encoding="utf-8")
sitac_store.write_manifest(folder, {"server": {"name": "Privé 1", "dcsbot_name": "VEAF Privé 1"}, "views": list(sitac_store.VIEWS),
    "mission": {"name": "Démo", "theatre": "Caucasus"}, "origin": "recorder", "by": "Zip",
    "radio": [{"side": "blue", "file": "radio/blue-00.ogg", "since": sitac_store.iso(start), "until": sitac_store.iso(d.last)}]})
(out / "sitac-demo.zip").write_bytes(b"".join(sitac_archive.iter_zip(folder)))
found = sitac_store.scan(folder)
windows = []
for view in sitac_store.VIEWS:
    for since, until in ((start + 5, start + 25), (start + 80, start + 100), (start + 150.5, start + 175)):
        w = sitac_store.window(folder, view, since, until)
        w.pop("presence")
        w["lines"] = [l for l in w["lines"] if l.get("type") != "presence"]
        windows.append({"view": view, "since": since, "until": until, **w})
expected = {
    "first": found["first"], "last": found["last"], "mission": found["mission"],
    "segments": sitac_store.flight_segments(found["first"], found["last"], found["gaps"]),
    "marks": found["marks"],
    "transmissions": [t.model_dump() for t in _transmissions(index)],
    "windows": windows,
}
(out / "sitac-demo.expected.json").write_text(json.dumps(expected, ensure_ascii=False), encoding="utf-8")
