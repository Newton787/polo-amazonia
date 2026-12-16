"""Publish and restore immutable CAMS snapshots in monthly GitHub releases."""

import argparse
import datetime as dt
import gzip
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.build_cams_layer import write_json
from scripts.process_cams import HOURLY_NAME, PRODUCT_NAME, recent_history_dates

TAG = re.compile(r"^polo-cams-\d{4}-\d{2}$")
MANIFEST = re.compile(r"^cams-(?:horario-)?indice-(\d{8}T\d{12}Z)-([0-9a-f]{64})\.json$")
HOURLY_ASSET = re.compile(
    r"^(cams-horario-indice-\d{8}T\d{12}Z-[0-9a-f]{64}|"
    r"pm25_instantaneo_horario-[0-9a-f]{64}|pm25_24h_horario-[0-9a-f]{64})\.json$"
)
PREFIXES = {"pm25": "pm25_diario", "smoke": "frequencia_fumaca",
            "instant": "pm25_instantaneo", "hourly_pm25": "pm25_24h"}


def gh(*args):
    return subprocess.run(["gh", *map(str, args)], check=True, text=True,
                          stdout=subprocess.PIPE).stdout


def release_list():
    return json.loads(gh("release", "list", "--limit", "1000", "--json", "tagName,isDraft"))


def release_info(tag):
    return json.loads(gh("release", "view", tag, "--json", "assets,isDraft"))


def referenced_files(index):
    if index.get("version") != 1 or not isinstance(index.get("products"), dict):
        raise ValueError("Índice CAMS inválido.")
    if set(index["products"]) != set(PREFIXES) or not isinstance(index.get("hourly_files"), list):
        raise ValueError("Índice CAMS sem produtos ou histórico completos.")
    products = []
    for key, prefix in PREFIXES.items():
        name = index["products"][key]
        match = PRODUCT_NAME.fullmatch(name)
        allowed = {prefix, f"{prefix}_horario"} if key in {"instant", "hourly_pm25"} else {prefix}
        if not match or match.group(1) not in allowed:
            raise ValueError(f"Nome inválido para produto CAMS {key}.")
        products.append((Path(name), match.group(2), False))
    hours = []
    dates = set()
    for name in index["hourly_files"]:
        match = HOURLY_NAME.fullmatch(name)
        if not match or match.group(1) in dates:
            raise ValueError("Histórico CAMS inválido ou duplicado.")
        dates.add(match.group(1))
        hours.append((Path("horas") / Path(name).name, match.group(2), True))
    if not hours:
        raise ValueError("Histórico horário CAMS vazio.")
    return products, hours


def verify_files(root, files):
    for relative, expected, compressed in files:
        path = root / relative
        digest = hashlib.sha256()
        opener = gzip.open if compressed else open
        with opener(path, "rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError(f"Arquivo CAMS corrompido: {relative}.")


def prune_hourly_assets(tag, assets, index, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    cutoff = now - dt.timedelta(days=7)
    groups = {"cams-horario-indice-": [], "pm25_instantaneo_horario-": [], "pm25_24h_horario-": []}
    for asset in assets:
        name = asset["name"]
        if HOURLY_ASSET.fullmatch(name):
            created = dt.datetime.fromisoformat(asset["createdAt"].replace("Z", "+00:00"))
            if created.utcoffset() is None:
                raise ValueError(f"Data inválida do arquivo CAMS: {name}.")
            group = next(prefix for prefix in groups if name.startswith(prefix))
            groups[group].append((created, name))
    protected = set(index["products"].values())
    for items in groups.values():
        protected.update(name for _, name in sorted(items, reverse=True)[:8])
        for created, name in items:
            if created < cutoff and name not in protected:
                gh("release", "delete-asset", tag, name, "--yes")


def publish(root, target, reuse_history=False):
    index = json.loads((root / "indice.json").read_text(encoding="utf-8"))
    products, hours = referenced_files(index)
    releases = {item["tagName"]: item for item in release_list()}
    if reuse_history:
        tags = sorted((tag for tag, item in releases.items() if not item["isDraft"] and TAG.fullmatch(tag)), reverse=True)
        if not tags:
            raise ValueError("Nenhuma release CAMS disponível para reutilizar o histórico.")
        tag = tags[0]
    else:
        tag = dt.datetime.now(dt.timezone.utc).strftime("polo-cams-%Y-%m")
    verify_files(root, products + [(path, digest, compressed) for path, digest, compressed in hours
                                  if not reuse_history or (root / path).exists()])
    if tag not in releases:
        gh("release", "create", tag, "--draft", "--latest=false", "--target", target,
           "--title", f"Histórico CAMS {tag[-7:]}",
           "--notes", "Snapshots incrementais CAMS; não altera a release operacional mais recente.")
    info = release_info(tag)
    if reuse_history:
        prune_hourly_assets(tag, info["assets"], index)
    existing = {asset["name"] for asset in info["assets"]}
    if reuse_history:
        missing = [relative.name for relative, _, _ in hours if relative.name not in existing]
        if missing:
            raise ValueError(f"Histórico CAMS ausente na release {tag}: {', '.join(missing)}.")
    pending = [root / relative for relative, _, _ in products + hours if relative.name not in existing]
    if pending:
        gh("release", "upload", tag, *pending)
    content = json.dumps(index, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    timestamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    prefix = "cams-horario-indice" if reuse_history else "cams-indice"
    name = f"{prefix}-{timestamp}-{hashlib.sha256(content).hexdigest()}.json"
    with tempfile.TemporaryDirectory() as folder:
        manifest = Path(folder) / name
        manifest.write_bytes(content)
        gh("release", "upload", tag, manifest)
    if info["isDraft"]:
        gh("release", "edit", tag, "--draft=false", "--latest=false")
    print(f"Snapshot CAMS publicado em {tag}: {name}.")


def restore(root, public_only, recent_hours=False, as_of=None):
    if public_only and recent_hours:
        raise ValueError("Escolha entre produtos públicos e histórico recente.")
    tags = sorted((item["tagName"] for item in release_list()
                   if not item["isDraft"] and TAG.fullmatch(item["tagName"])), reverse=True)
    if not tags:
        raise ValueError("Nenhuma release de histórico CAMS publicada.")
    tag = tags[0]
    assets = release_info(tag)["assets"]
    manifests = [asset for asset in assets if MANIFEST.fullmatch(asset["name"])]
    if not manifests:
        raise ValueError(f"Release {tag} sem índice CAMS publicado.")
    manifest = max(manifests, key=lambda asset: (asset["createdAt"], asset["name"]))["name"]
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        gh("release", "download", tag, "--pattern", manifest, "--dir", temp)
        content = (temp / manifest).read_bytes()
        if hashlib.sha256(content).hexdigest() != MANIFEST.fullmatch(manifest).group(2):
            raise ValueError("Índice CAMS da release corrompido.")
        index = json.loads(content)
        products, hours = referenced_files(index)
        if recent_hours:
            dates = recent_history_dates(as_of or dt.datetime.now(dt.timezone.utc))
            hours = [item for item in hours if dt.date.fromisoformat(HOURLY_NAME.fullmatch(item[0].as_posix()).group(1)) in dates]
        for directory, files in ((root, products), (root / "horas", [] if public_only else hours)):
            if not files:
                continue
            directory.mkdir(parents=True, exist_ok=True)
            args = []
            for relative, _, _ in files:
                if not (root / relative).exists():
                    args.extend(["--pattern", relative.name])
            if args:
                gh("release", "download", tag, *args, "--dir", directory)
            verify_files(root, files)
        write_json(root / "indice.json", index)
    print(f"Snapshot CAMS restaurado de {tag}: {manifest}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    upload = sub.add_parser("publish")
    upload.add_argument("--input-dir", type=Path, required=True)
    upload.add_argument("--target", required=True)
    upload.add_argument("--reuse-history", action="store_true")
    download = sub.add_parser("restore")
    download.add_argument("--output-dir", type=Path, required=True)
    download.add_argument("--public-only", action="store_true")
    download.add_argument("--recent-hours", action="store_true")
    args = parser.parse_args()
    if args.action == "publish":
        publish(args.input_dir, args.target, args.reuse_history)
    else:
        restore(args.output_dir, args.public_only, args.recent_hours)


if __name__ == "__main__":
    main()
