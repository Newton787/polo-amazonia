import gzip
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
