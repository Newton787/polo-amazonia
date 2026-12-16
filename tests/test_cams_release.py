import gzip
import datetime as dt
import hashlib
import json
from pathlib import Path

import pytest

from scripts import cams_release
from scripts.process_cams import store_product


def create_snapshot(root):
    root.mkdir()
    products = {}
    for key, prefix in cams_release.PREFIXES.items():
        products[key] = store_product(root, prefix, {"version": 1, "key": key})
    raw = b'{"version":1,"frames":[]}'
    digest = hashlib.sha256(raw).hexdigest()
    name = f"horas/2026-12-01-{digest}.json.gz"
    (root / "horas").mkdir()
    (root / name).write_bytes(gzip.compress(raw))
    index = {"version": 1, "products": products, "hourly_files": [name]}
    (root / "indice.json").write_text(json.dumps(index), encoding="utf-8")
    return index


def test_release_snapshot_publication_and_restore(tmp_path, monkeypatch):
    root = tmp_path / "source"
    index = create_snapshot(root)
    releases = {}

    def fake_gh(*args):
        command = args[1]
        if command == "list":
            return json.dumps([{"tagName": tag, "isDraft": release["draft"]}
                               for tag, release in releases.items()])
        tag = str(args[2])
        if command == "create":
            releases[tag] = {"draft": True, "assets": {}}
        elif command == "view":
            release = releases[tag]
            return json.dumps({"isDraft": release["draft"], "assets": [
                {"name": name, "createdAt": f"{position:04}"}
                for position, name in enumerate(release["assets"])]})
        elif command == "upload":
            for path in args[3:]:
                path = Path(path)
                assert path.name not in releases[tag]["assets"]
                releases[tag]["assets"][path.name] = path.read_bytes()
        elif command == "edit":
            releases[tag]["draft"] = False
        elif command == "download":
            dest = Path(args[args.index("--dir") + 1])
            patterns = [args[i + 1] for i, arg in enumerate(args) if arg == "--pattern"]
            for name in patterns:
                (dest / name).write_bytes(releases[tag]["assets"][name])
        else:
            raise AssertionError(args)
        return ""

    monkeypatch.setattr(cams_release, "gh", fake_gh)
    cams_release.publish(root, "main")
    tag = next(iter(releases))
    assert not releases[tag]["draft"]
    assert len(releases[tag]["assets"]) == 6
    cams_release.publish(root, "main")
    assert len(releases[tag]["assets"]) == 7

    public = tmp_path / "public"
    cams_release.restore(public, public_only=True)
    assert json.loads((public / "indice.json").read_text(encoding="utf-8")) == index
    assert not (public / "horas").exists()
    complete = tmp_path / "complete"
    cams_release.restore(complete, public_only=False)
    assert (complete / index["hourly_files"][0]).exists()
    cams_release.restore(complete, public_only=False)
    recent = tmp_path / "recent"
    cams_release.restore(recent, public_only=False, recent_hours=True,
                         as_of=dt.datetime(2026, 12, 2, tzinfo=dt.timezone.utc))
    assert (recent / index["hourly_files"][0]).exists()
    cams_release.publish(recent, "main", reuse_history=True)
    restored_hourly = tmp_path / "restored-hourly"
    cams_release.restore(restored_hourly, public_only=True)
    assert json.loads((restored_hourly / "indice.json").read_text(encoding="utf-8")) == index
    stale = tmp_path / "stale"
    cams_release.restore(stale, public_only=False, recent_hours=True,
                         as_of=dt.datetime(2026, 12, 10, tzinfo=dt.timezone.utc))
    assert not (stale / index["hourly_files"][0]).exists()
    assert json.loads((stale / "indice.json").read_text(encoding="utf-8")) == index

    asset = index["products"]["pm25"]
    releases[tag]["assets"][asset] = b"corrupted"
    with pytest.raises(ValueError, match="corrompido"):
        cams_release.restore(tmp_path / "corrupted", public_only=True)


def test_invalid_snapshot_is_rejected(tmp_path):
    root = tmp_path / "source"
    index = create_snapshot(root)
    index["hourly_files"] = ["horas/../../outside.json.gz"]
    with pytest.raises(ValueError, match="inválido"):
        cams_release.referenced_files(index)


def test_hourly_publication_reuses_existing_history_across_months(tmp_path, monkeypatch):
    root = tmp_path / "source"
    index = create_snapshot(root)
    (root / index["hourly_files"][0]).unlink()
    tag = "polo-cams-2026-12"
    assets = {Path(name).name for name in index["hourly_files"]} | set(index["products"].values())
    monkeypatch.setattr(cams_release, "release_list", lambda: [{"tagName": tag, "isDraft": False}])
    monkeypatch.setattr(cams_release, "release_info", lambda _: {
        "isDraft": False, "assets": [{"name": name} for name in assets],
    })
    calls = []
    monkeypatch.setattr(cams_release, "gh", lambda *args: calls.append(args))
    cams_release.publish(root, "main", reuse_history=True)
    assert len(calls) == 1 and calls[0][:3] == ("release", "upload", tag)
    assets.remove(Path(index["hourly_files"][0]).name)
    with pytest.raises(ValueError, match="Histórico CAMS ausente"):
        cams_release.publish(root, "main", reuse_history=True)


def test_recent_history_dates_cover_manaus_midnight():
    dates = cams_release.recent_history_dates(dt.datetime(2026, 1, 2, 3, 59, tzinfo=dt.timezone.utc))
    assert dates == {dt.date(2025, 12, 30), dt.date(2025, 12, 31),
                     dt.date(2026, 1, 1), dt.date(2026, 1, 2)}


def test_hourly_cleanup_preserves_daily_assets_and_recent_snapshots(monkeypatch):
    assets = []
    for day in range(1, 11):
        digest = f"{day:064x}"
        date = f"2026-01-{day:02d}T00:00:00Z"
        assets.extend([
            {"name": f"pm25_instantaneo_horario-{digest}.json", "createdAt": date},
            {"name": f"pm25_24h_horario-{digest}.json", "createdAt": date},
            {"name": f"cams-horario-indice-202601{day:02d}T000000000000Z-{digest}.json", "createdAt": date},
        ])
    assets.append({"name": f"pm25_24h-{'a' * 64}.json", "createdAt": "2026-01-01T00:00:00Z"})
    protected = assets[0]["name"]
    calls = []
    monkeypatch.setattr(cams_release, "gh", lambda *args: calls.append(args))
    cams_release.prune_hourly_assets("polo-cams-2026-01", assets, {"products": {"instant": protected}},
                                    now=dt.datetime(2026, 2, 1, tzinfo=dt.timezone.utc))
    deleted = {call[3] for call in calls}
    assert len(deleted) == 5
    assert protected not in deleted and assets[-1]["name"] not in deleted
    assert all(call[:3] == ("release", "delete-asset", "polo-cams-2026-01") for call in calls)
