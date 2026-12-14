"""Reconstrói e atualiza a base temporal com arquivos anuais, mensais e diários do INPE."""

import argparse
import calendar
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import logging
from pathlib import Path
import shutil
import tempfile
from urllib.error import HTTPError
from urllib.request import urlopen
from zipfile import ZipFile

if __package__:
    from .etl_fishnet_anomalia import REFERENCE_FIRST_YEAR, CsvInput, load_territory
    from .fetch_bdqueimadas_daily import download_daily
    from .fishnet_temporal import import_inputs, open_database
    from .incremental_fishnet import import_inputs as import_daily_inputs, open_database as open_daily_database
else:
    from etl_fishnet_anomalia import REFERENCE_FIRST_YEAR, CsvInput, load_territory
    from fetch_bdqueimadas_daily import download_daily
    from fishnet_temporal import import_inputs, open_database
    from incremental_fishnet import import_inputs as import_daily_inputs, open_database as open_daily_database


MONTHLY_URL = "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/mensal/Brasil/"
ANNUAL_URL = "https://dataserver-coids.inpe.br/queimadas/queimadas/focos/csv/anual/Brasil_todos_sats/"
FIRST_YEAR = REFERENCE_FIRST_YEAR
RECHECK_DAYS = 3


def download_source(url, path, zipped=False):
    logging.info("Baixando %s", url)
    with urlopen(url, timeout=120) as response:
        allowed = ("application/zip", "application/x-zip-compressed", "application/octet-stream") if zipped else (
            "text/csv", "text/plain", "application/octet-stream"
        )
        if response.headers.get_content_type() not in allowed:
            raise ValueError(f"O INPE retornou conteúdo inesperado para {url}.")
        if zipped:
            with tempfile.TemporaryFile() as archive:
                shutil.copyfileobj(response, archive)
                archive.seek(0)
                with ZipFile(archive) as source:
                    members = [entry for entry in source.infolist()
                               if not entry.is_dir() and entry.filename.lower().endswith(".csv")]
                    if len(members) != 1:
                        raise ValueError(f"O arquivo {url} deve conter exatamente um CSV.")
                    with source.open(members[0]) as stream, path.open("wb") as target:
                        shutil.copyfileobj(stream, target)
        else:
            with path.open("wb") as target:
                shutil.copyfileobj(response, target)


def source_for_day(db, day):
    return db.execute(
        "SELECT start, end, partial FROM sources WHERE start <= ? AND end >= ?",
        (day.isoformat(), day.isoformat()),
    ).fetchone()


def sync(db, boundary, now, source_dir=None, daily_db=None):
    if now.tzinfo is None:
        raise ValueError("A atualização exige horário UTC com fuso.")
    today = now.astimezone(timezone.utc).date()
    if daily_db is not None and (
        db.execute("SELECT 1 FROM sources LIMIT 1").fetchone()
        or daily_db.execute("SELECT 1 FROM sources LIMIT 1").fetchone()
    ):
        raise ValueError("A reconstrução simultânea exige duas bases novas e vazias.")

    def ingest(item, replace_daily=False, partial=False):
        import_inputs(db, [item], boundary, replace_daily=replace_daily, partial=partial)
        if daily_db is not None and not partial:
            import_daily_inputs(daily_db, [item], boundary, replace_daily=replace_daily)
    if source_dir is not None:
        source_dir = Path(source_dir)
        source_dir.mkdir(parents=True, exist_ok=True)

    def release_source(path, last):
        if source_dir is not None and last >= today - timedelta(days=31):
            shutil.copyfile(path, source_dir / path.name)
        path.unlink()

    with tempfile.TemporaryDirectory(prefix="polo-temporal-") as directory:
        directory = Path(directory)
        for year in range(FIRST_YEAR, today.year):
            first, last = date(year, 1, 1), date(year, 12, 31)
            overlap = db.execute(
                "SELECT 1 FROM sources WHERE start <= ? AND end >= ? LIMIT 1",
                (last.isoformat(), first.isoformat()),
            ).fetchone()
            if overlap:
                continue
            path = directory / f"bdqueimadas_{first.isoformat()}_{last.isoformat()}.csv"
            try:
                download_source(ANNUAL_URL + f"focos_br_todos-sats_{year}.zip", path, zipped=True)
            except HTTPError as error:
                if error.code != 404:
                    raise
                logging.warning("Arquivo anual de %s indisponível; tentando arquivos mensais.", year)
                continue
            ingest(CsvInput(path, first, last))
            release_source(path, last)
        cursor = date(FIRST_YEAR, 1, 1)
        while cursor < today.replace(day=1):
            last = date(cursor.year, cursor.month, calendar.monthrange(cursor.year, cursor.month)[1])
            existing = [source_for_day(db, cursor + timedelta(days=offset))
                        for offset in range((last - cursor).days + 1)]
            if not all(source and not source[2] for source in existing):
                if any(existing):
                    for offset, source in enumerate(existing):
                        if source and not source[2]:
                            continue
                        day = cursor + timedelta(days=offset)
                        download_daily(day, directory)
                        path = directory / f"focos_diario_br_{day:%Y%m%d}.csv"
                        ingest(CsvInput(path, day, day), replace_daily=True)
                        release_source(path, day)
                else:
                    name = f"bdqueimadas_{cursor.isoformat()}_{last.isoformat()}.csv"
                    path = directory / name
                    url = MONTHLY_URL + f"focos_mensal_br_{cursor:%Y%m}"
                    try:
                        download_source(url + ".csv", path)
                    except HTTPError as error:
                        if error.code != 404:
                            raise
                        download_source(url + ".zip", path, zipped=True)
                    ingest(CsvInput(path, cursor, last))
                    release_source(path, last)
            cursor = last + timedelta(days=1)
        day = cursor
        while day <= today:
            source = source_for_day(db, day)
            refresh = day >= today - timedelta(days=RECHECK_DAYS - 1)
            if source and (source[0] != source[1] or (not source[2] and not refresh)):
                day += timedelta(days=1)
                continue
            try:
                download_daily(day, directory)
            except HTTPError as error:
                if day == today and error.code == 404:
                    logging.warning("Arquivo de hoje ainda indisponível: %s", day)
                    day += timedelta(days=1)
                    continue
                raise
            path = directory / f"focos_diario_br_{day:%Y%m%d}.csv"
            ingest(CsvInput(path, day, day), replace_daily=True, partial=day == today)
            release_source(path, day)
            day += timedelta(days=1)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--territory", type=Path, required=True)
    parser.add_argument("--source-dir", type=Path)
    parser.add_argument("--bootstrap-daily", type=Path,
                        help="Reconstruir simultaneamente uma base diária nova.")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    boundary = load_territory(args.territory)
    if args.bootstrap_daily:
        if args.database.exists() or args.bootstrap_daily.exists():
            raise FileExistsError("A reconstrução exige caminhos de bases ainda inexistentes.")
        if args.database.resolve() == args.bootstrap_daily.resolve():
            raise ValueError("As bases temporal e diária devem ter caminhos diferentes.")
        with closing(open_database(args.database, boundary)) as db, \
             closing(open_daily_database(args.bootstrap_daily, boundary)) as daily_db:
            sync(db, boundary, datetime.now(timezone.utc), args.source_dir, daily_db)
    else:
        with closing(open_database(args.database, boundary)) as db:
            sync(db, boundary, datetime.now(timezone.utc), args.source_dir)


if __name__ == "__main__":
    main()
