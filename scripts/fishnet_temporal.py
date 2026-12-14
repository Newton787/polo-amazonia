"""Importa contagens por instante para a comparação local dos hexágonos."""

import argparse
from contextlib import closing
from datetime import date
import hashlib
import logging
from pathlib import Path
import sqlite3

import pandas as pd
import shapely

if __package__:
    from .etl_fishnet_anomalia import (
        DEFAULT_CHUNK_SIZE, TARGET_CRS, aggregate_csv_files, discover_csv_inputs,
        load_territory, resolve_csv_columns,
    )
    from .incremental_fishnet import file_hash
else:
    from etl_fishnet_anomalia import (
        DEFAULT_CHUNK_SIZE, TARGET_CRS, aggregate_csv_files, discover_csv_inputs,
        load_territory, resolve_csv_columns,
    )
    from incremental_fishnet import file_hash


CELL_SIDE_M = 25000
SCHEMA_VERSION = "3"


def open_database(path, boundary):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sources (
          start TEXT PRIMARY KEY, end TEXT NOT NULL, name TEXT NOT NULL,
          sha256 TEXT NOT NULL, partial INTEGER NOT NULL CHECK(partial IN (0, 1))
        );
        CREATE TABLE IF NOT EXISTS timed_counts (
          source_start TEXT NOT NULL REFERENCES sources(start),
          local_day INTEGER NOT NULL, time_us INTEGER NOT NULL,
          q INTEGER NOT NULL, r INTEGER NOT NULL, count INTEGER NOT NULL CHECK(count > 0),
          PRIMARY KEY (source_start, local_day, time_us, q, r)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS timed_date ON timed_counts(local_day, time_us);
        CREATE TABLE IF NOT EXISTS partial_coverage (
          source_start TEXT PRIMARY KEY REFERENCES sources(start),
          through_utc TEXT
        );
    """)
    expected = {
        "schema_version": SCHEMA_VERSION,
        "boundary_sha256": hashlib.sha256(shapely.normalize(boundary).wkb).hexdigest(),
        "grid_crs": TARGET_CRS,
        "cell_side_m": str(CELL_SIDE_M),
        "assignment": "direct",
        "timezone": "America/Manaus",
        "sensor_policy": "NPP-375 before 2021; NOAA-20 from 2021; 10:00-22:00",
    }
    existing = dict(db.execute("SELECT key, value FROM metadata"))
    if existing and existing != expected:
        db.close()
        raise ValueError("A base temporal usa outra configuração ou território.")
    if not existing:
        with db:
            db.executemany("INSERT INTO metadata VALUES (?, ?)", expected.items())
    return db


def import_inputs(db, inputs, boundary, chunk_size=DEFAULT_CHUNK_SIZE,
                  replace_daily=False, trim_final_utc_day=False, partial=False):
    if partial and (len(inputs) != 1 or inputs[0].coverage_start_utc != inputs[0].coverage_end_utc):
        raise ValueError("Uma fonte parcial precisa corresponder a um único dia UTC.")
    for item in inputs:
        trim = trim_final_utc_day and item == inputs[-1]
        end = item.coverage_end_utc.fromordinal(
            item.coverage_end_utc.toordinal() - int(trim)
        )
        if end < item.coverage_start_utc:
            raise ValueError("Não é possível remover o último dia dessa fonte.")
        start_text, end_text = item.coverage_start_utc.isoformat(), end.isoformat()
        checksum = file_hash(item.path)
        previous = db.execute(
            "SELECT end, sha256, partial FROM sources WHERE start = ?", (start_text,)
        ).fetchone()
        if previous == (end_text, checksum, int(partial)):
            continue
        if previous and (not replace_daily or start_text != end_text or previous[0] != end_text):
            raise ValueError(f"Fonte temporal alterada ou sobreposta: {item.path.name}.")
        overlap = db.execute(
            "SELECT name FROM sources WHERE start <= ? AND end >= ? AND start != ? LIMIT 1",
            (end_text, start_text, start_text),
        ).fetchone()
        if overlap:
            raise ValueError(f"Fonte temporal sobreposta: {item.path.name} e {overlap[0]}.")
        logging.info("Importando horários de %s", item.path.name)
        periods = {
            year: (date(year, 1, 1), date(year, 12, 31))
            for year in range(item.coverage_start_utc.year - 1, item.coverage_end_utc.year + 1)
        }
        counts, _ = aggregate_csv_files(
            [item], periods, boundary, chunk_size=chunk_size,
            through_utc=end if trim else None, group_by_time=True, hex_side_m=CELL_SIDE_M,
        )
        through = None
        if partial:
            column = resolve_csv_columns(pd.read_csv(item.path, nrows=0).columns)["datetime"]
            for chunk in pd.read_csv(item.path, usecols=[column], chunksize=chunk_size):
                timestamps = pd.to_datetime(chunk[column], errors="coerce", utc=True)
                if timestamps.isna().any():
                    raise ValueError(f"{item.path.name}: horário inválido na fonte parcial.")
                latest = timestamps.max()
                if pd.notna(latest) and (through is None or latest > through):
                    through = latest
        if file_hash(item.path) != checksum:
            raise ValueError(f"A fonte mudou durante a importação: {item.path.name}.")
        with db:
            if previous:
                db.execute("DELETE FROM timed_counts WHERE source_start = ?", (start_text,))
                db.execute("DELETE FROM partial_coverage WHERE source_start = ?", (start_text,))
                db.execute("DELETE FROM sources WHERE start = ?", (start_text,))
            db.execute("INSERT INTO sources VALUES (?, ?, ?, ?, ?)",
                       (start_text, end_text, item.path.name, checksum, int(partial)))
            db.executemany(
                "INSERT INTO timed_counts VALUES (?, ?, ?, ?, ?, ?)",
                ((start_text, *key, count) for key, count in counts.items()),
            )
            if partial:
                db.execute("INSERT INTO partial_coverage VALUES (?, ?)",
                           (start_text, through.isoformat() if through is not None else None))
        logging.info("Importada %s: %s registros agregados.", item.path.name, len(counts))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--territory", required=True, type=Path)
    parser.add_argument("--input-dir", required=True, type=Path)
    parser.add_argument("--chunk-size", type=int, default=DEFAULT_CHUNK_SIZE)
    parser.add_argument("--replace-daily", action="store_true")
    parser.add_argument("--trim-final-utc-day", action="store_true")
    parser.add_argument("--partial", action="store_true")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    boundary = load_territory(args.territory)
    with closing(open_database(args.database, boundary)) as db:
        import_inputs(
            db, discover_csv_inputs(args.input_dir), boundary,
            chunk_size=args.chunk_size, replace_daily=args.replace_daily,
            trim_final_utc_day=args.trim_final_utc_day, partial=args.partial,
        )


if __name__ == "__main__":
    main()
