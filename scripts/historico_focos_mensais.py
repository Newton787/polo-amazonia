"""Aggregate the monthly reference series by territorial membership."""

import argparse
import calendar
from collections import Counter, defaultdict
from datetime import date
import gzip
import hashlib
import json
import logging
from pathlib import Path
import shutil
import tempfile
from urllib.error import HTTPError
from urllib.request import urlopen

import geopandas as gpd
import pandas as pd
import shapely

if __package__:
    from .atualiza_fishnet_temporal import ANNUAL_URL, download_source
    from .etl_fishnet_anomalia import LOCAL_TIMEZONE, REFERENCE_FIRST_YEAR, discover_csv_inputs, reference_mask, reference_sensor, required_utc_dates, resolve_csv_columns
    from .etl_focos_operacionais import AREAS, STATE_CROSS_AREAS, DAILY_URL, MONTHLY_URL, load_areas
else:
    from atualiza_fishnet_temporal import ANNUAL_URL, download_source
    from etl_fishnet_anomalia import LOCAL_TIMEZONE, REFERENCE_FIRST_YEAR, discover_csv_inputs, reference_mask, reference_sensor, required_utc_dates, resolve_csv_columns
    from etl_focos_operacionais import AREAS, STATE_CROSS_AREAS, DAILY_URL, MONTHLY_URL, load_areas


def aggregate_year(paths, year, boundary, layers, include_daily=False):
    counts = Counter()
    daily_counts = Counter()
    observed = defaultdict(set)
    declared = set()
    bounds = gpd.GeoSeries([boundary], crs="EPSG:5880").to_crs("EPSG:4326").total_bounds
    shapely.prepare(boundary)
    for path, start, end in paths:
        days = pd.date_range(start, end).date
        if declared.intersection(days):
            raise ValueError(f"Fontes históricas sobrepostas: {path}.")
        declared.update(days)
        header = pd.read_csv(path, nrows=0)
        columns = resolve_csv_columns(header.columns)
        reader = pd.read_csv(path, usecols=list(columns.values()), chunksize=100000, low_memory=False)
        for chunk in reader:
            chunk = chunk.loc[chunk[columns["satellite"]].isin(("NPP-375", "NOAA-20"))].copy()
            if chunk.empty:
                continue
            timestamp = pd.to_datetime(chunk[columns["datetime"]], utc=True, errors="coerce")
            if timestamp.isna().any() or (timestamp.dt.date < start).any() or (timestamp.dt.date > end).any():
                raise ValueError(f"Datas inválidas ou fora do intervalo declarado: {path}.")
            mask, _ = reference_mask(timestamp, chunk[columns["satellite"]], {year: (date(year, 1, 1), date(year, 12, 31))})
            local = timestamp.dt.tz_convert(LOCAL_TIMEZONE)
            chunk = chunk.loc[mask].copy()
            if chunk.empty:
                continue
            chunk["month"] = local.loc[mask].dt.month
            if include_daily:
                chunk["day"] = local.loc[mask].dt.day
            for month, dates in chunk.assign(day=local.loc[mask].dt.date).groupby("month")["day"]:
                observed[int(month)].update(dates)
            for name in ("latitude", "longitude"):
                chunk[columns[name]] = pd.to_numeric(chunk[columns[name]], errors="coerce")
            lat, lon = columns["latitude"], columns["longitude"]
            if chunk[[lat, lon]].isna().any().any() or (~chunk[lat].between(-90, 90)).any() or (~chunk[lon].between(-180, 180)).any():
                raise ValueError(f"Coordenadas inválidas: {path}.")
            west, south, east, north = bounds
            chunk = chunk.loc[chunk[lon].between(west, east) & chunk[lat].between(south, north)]
            if chunk.empty:
                continue
            points = gpd.GeoDataFrame(chunk, geometry=gpd.points_from_xy(chunk[lon], chunk[lat]), crs="EPSG:4326").to_crs("EPSG:5880")
            points = points.loc[shapely.intersects(boundary, points.geometry.array)].reset_index(drop=True)
            if points.empty:
                continue
            for month, count in points.groupby("month").size().items():
                counts[(int(month), "total", ())] += int(count)
            if include_daily:
                for (month, day), count in points.groupby(["month", "day"]).size().items():
                    daily_counts[(int(month), int(day), "total", ())] += int(count)
            memberships_by_kind = {}
            for kind, frame in layers.items():
                joined = gpd.sjoin(points[["geometry"]], frame[["area_id", "geometry"]], how="inner", predicate="intersects")
                memberships = defaultdict(set)
                for index, area in joined["area_id"].items():
                    memberships[index].add(area)
                memberships_by_kind[kind] = memberships
                groups = points[["month", "day"] if include_daily else ["month"]].copy()
                groups["ids"] = [tuple(sorted(memberships.get(index, ()))) for index in groups.index]
                for (month, ids), count in groups.groupby(["month", "ids"]).size().items():
                    counts[(int(month), kind, ids)] += int(count)
                if include_daily:
                    for (month, day, ids), count in groups.groupby(["month", "day", "ids"]).size().items():
                        daily_counts[(int(month), int(day), kind, ids)] += int(count)
            for kind in STATE_CROSS_AREAS:
                groups = points[["month", "day"] if include_daily else ["month"]].copy()
                groups["ids"] = [
                    (
                        tuple(sorted(memberships_by_kind["estados"].get(index, ()))),
                        tuple(sorted(memberships_by_kind[kind].get(index, ()))),
                    )
                    for index in groups.index
                ]
                for (month, ids), count in groups.groupby(["month", "ids"]).size().items():
                    counts[(int(month), f"by_state:{kind}", ids)] += int(count)
                if include_daily:
                    for (month, day, ids), count in groups.groupby(["month", "day", "ids"]).size().items():
                        daily_counts[(int(month), int(day), f"by_state:{kind}", ids)] += int(count)
        logging.info("Histórico %s: %s", year, path)
    months = []
    for month in range(1, 13):
        days = {date(year, month, day) for day in range(1, calendar.monthrange(year, month)[1] + 1)}
        first, last = min(days), max(days)
        utc_start, utc_end = required_utc_dates(first, last)
        utc_days = set(pd.date_range(utc_start, utc_end).date)
        stats = {
            "sensor": reference_sensor(year),
            "available": utc_days.issubset(declared) and days.issubset(observed[month]),
            "observed_days": len(observed[month]),
            "total": counts[(month, "total", ())],
            **{kind: [] for kind in AREAS},
            "by_state": {kind: [] for kind in STATE_CROSS_AREAS},
        }
        months.append({"month": month, "reference": stats})
    for (month, kind, ids), count in sorted(counts.items()):
        if kind.startswith("by_state:"):
            months[month - 1]["reference"]["by_state"][kind.removeprefix("by_state:")].append(
                [[list(ids[0]), list(ids[1])], count]
            )
        elif kind != "total":
            months[month - 1]["reference"][kind].append([list(ids), count])
    result = {"year": year, "months": months}
    if include_daily:
        days = []
        for month in range(1, 13):
            daily_month = []
            for day in range(1, calendar.monthrange(year, month)[1] + 1):
                stats = {
                    "total": daily_counts[(month, day, "total", ())],
                    **{kind: [] for kind in AREAS},
                    "by_state": {kind: [] for kind in STATE_CROSS_AREAS},
                }
                daily_month.append(stats)
            days.append(daily_month)
        for (month, day, kind, ids), count in sorted(daily_counts.items()):
            stats = days[month - 1][day - 1]
            if kind.startswith("by_state:"):
                stats["by_state"][kind.removeprefix("by_state:")].append(
                    [[list(ids[0]), list(ids[1])], count]
                )
            elif kind != "total":
                stats[kind].append([list(ids), count])
        result["days"] = days
    return result


def territory_hash(boundary, layers):
    digest = hashlib.sha256(shapely.normalize(boundary).wkb)
    for kind in sorted(AREAS):
        digest.update(kind.encode())
        for _, row in layers[kind].sort_values("area_id").iterrows():
            digest.update(json.dumps(row["area_id"], ensure_ascii=False).encode())
            digest.update(shapely.normalize(row.geometry).wkb)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--territory", type=Path, required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--input-dir", type=Path)
    source.add_argument("--download-year", type=int)
    source.add_argument("--combine", type=Path)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--years", type=int, nargs="+")
    parser.add_argument("--current-year", type=int)
    parser.add_argument("--daily", action="store_true", help="Gerar ou combinar as contagens diárias históricas.")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    if args.combine:
        if args.years or args.current_year is None:
            parser.error("--combine requer --current-year e não aceita --years.")
        if args.daily:
            combine_daily(args.combine, args.territory, args.output_dir, args.current_year)
        else:
            combine(args.combine, args.territory, args.output_dir, args.current_year)
    elif args.download_year is not None:
        if args.years:
            parser.error("--years não pode ser usado com --download-year.")
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            monthly_paths = []
            for month in range(1, 13):
                last = calendar.monthrange(args.download_year, month)[1]
                url = MONTHLY_URL + f"focos_mensal_br_{args.download_year}{month:02d}.csv"
                path = directory / f"bdqueimadas_{args.download_year}-{month:02d}-01_{args.download_year}-{month:02d}-{last:02d}.csv"
                logging.info("Baixando %s", url)
                try:
                    response = urlopen(url, timeout=90)
                except HTTPError as error:
                    if error.code != 404:
                        raise
                    error.close()
                    annual = directory / f"bdqueimadas_{args.download_year}-01-01_{args.download_year}-12-31.csv"
                    logging.warning("Arquivo mensal indisponível; tentando o anual de %s.", args.download_year)
                    download_source(ANNUAL_URL + f"focos_br_todos-sats_{args.download_year}.zip", annual, zipped=True)
                    for monthly in monthly_paths:
                        monthly.unlink()
                    break
                with response, path.open("wb") as file:
                    content_type = response.headers.get_content_type()
                    if content_type not in ("text/csv", "text/plain", "application/octet-stream"):
                        raise ValueError(f"Conteúdo inesperado em {url}: {content_type}.")
                    shutil.copyfileobj(response, file)
                monthly_paths.append(path)
            next_year = args.download_year + 1
            url = DAILY_URL + f"focos_diario_br_{next_year}0101.csv"
            path = directory / f"focos_diario_br_{next_year}0101.csv"
            logging.info("Baixando %s", url)
            try:
                response = urlopen(url, timeout=90)
            except HTTPError as error:
                if error.code != 404:
                    raise
                error.close()
                url = MONTHLY_URL + f"focos_mensal_br_{next_year}01.csv"
                path = directory / f"bdqueimadas_{next_year}-01-01_{next_year}-01-31.csv"
                logging.warning("Arquivo diário indisponível; tentando o mensal: %s", url)
                try:
                    response = urlopen(url, timeout=90)
                except HTTPError as monthly_error:
                    if monthly_error.code != 404:
                        raise
                    monthly_error.close()
                    path = directory / f"bdqueimadas_{next_year}-01-01_{next_year}-12-31.csv"
                    logging.warning("Arquivo mensal indisponível; tentando o anual de %s.", next_year)
                    download_source(ANNUAL_URL + f"focos_br_todos-sats_{next_year}.zip", path, zipped=True)
                    response = None
            if response is not None:
                with response, path.open("wb") as file:
                    content_type = response.headers.get_content_type()
                    if content_type not in ("text/csv", "text/plain", "application/octet-stream"):
                        raise ValueError(f"Conteúdo inesperado em {url}: {content_type}.")
                    shutil.copyfileobj(response, file)
            if args.daily:
                export(directory, args.territory, args.output_dir, [args.download_year], daily=True)
            else:
                export(directory, args.territory, args.output_dir, [args.download_year])
    else:
        if not args.years:
            parser.error("--input-dir requer --years.")
        if args.daily:
            export(args.input_dir, args.territory, args.output_dir, args.years, daily=True)
        else:
            export(args.input_dir, args.territory, args.output_dir, args.years)


def combine(input_dir, territory, output_dir, current_year):
    boundary, layers, _ = load_areas(territory)
    fingerprint = territory_hash(boundary, layers)
    years = []
    for year in range(REFERENCE_FIRST_YEAR, current_year):
        path = input_dir / f"focos_historicos_v4_{year}.json.gz"
        with gzip.open(path, "rt", encoding="utf-8") as file:
            item = json.load(file)
        if item.get("year") != year or item.get("version") != 4 or item.get("territory_sha256") != fingerprint:
            raise ValueError(f"Histórico incompatível com o território ou a versão: {path}.")
        years.append(item)
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "focos_historicos.json").write_text(
        json.dumps({"years": years}, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )


def combine_daily(input_dir, territory, output_dir, current_year):
    boundary, layers, _ = load_areas(territory)
    fingerprint = territory_hash(boundary, layers)
    sums = {}
    historical_years = []
    for year in range(REFERENCE_FIRST_YEAR, current_year):
        path = input_dir / f"focos_historicos_diarios_v1_{year}.json.gz"
        with gzip.open(path, "rt", encoding="utf-8") as file:
            item = json.load(file)
        if (item.get("year") != year or item.get("version") != 1
                or item.get("territory_sha256") != fingerprint
                or len(item.get("months", [])) != 12 or len(item.get("days", [])) != 12):
            raise ValueError(f"Histórico diário incompatível com o território ou a versão: {path}.")
        historical_years.append({"year": year, "months": item["months"]})
        for month in range(1, 13):
            daily = item["days"][month - 1]
            if len(daily) != calendar.monthrange(year, month)[1]:
                raise ValueError(f"Número de dias inválido no histórico diário: {path}, mês {month}.")
            if not item["months"][month - 1]["reference"]["available"]:
                continue
            for day, stats in enumerate(daily, 1):
                key = (month, day)
                entry = sums.setdefault(key, {"years": [], "counts": Counter()})
                entry["years"].append(year)
                counts = entry["counts"]
                counts[("total", ())] += stats["total"]
                for kind in AREAS:
                    for ids, count in stats[kind]:
                        counts[(kind, tuple(ids))] += count
                for kind in STATE_CROSS_AREAS:
                    for (states, ids), count in stats["by_state"][kind]:
                        counts[(f"by_state:{kind}", (tuple(states), tuple(ids)))] += count
    months = []
    for month in range(1, 13):
        days = []
        for day in range(1, calendar.monthrange(2000, month)[1] + 1):
            entry = sums.get((month, day), {"years": [], "counts": Counter()})
            counts, years = entry["counts"], entry["years"]
            stats = {
                "total": counts[("total", ())],
                **{kind: [] for kind in AREAS},
                "by_state": {kind: [] for kind in STATE_CROSS_AREAS},
            }
            for (kind, ids), count in sorted(counts.items()):
                if kind.startswith("by_state:"):
                    stats["by_state"][kind.removeprefix("by_state:")].append(
                        [[list(ids[0]), list(ids[1])], count]
                    )
                elif kind != "total":
                    stats[kind].append([list(ids), count])
            days.append({
                "day": day, "years": years,
                "mean_total": stats["total"] / len(years) if years else None,
                "sum": stats,
            })
        months.append({"month": month, "days": days})
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "focos_historicos.json").write_text(
        json.dumps({"years": historical_years}, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )
    (output_dir / "focos_medias_diarias.json").write_text(
        json.dumps({"first_year": REFERENCE_FIRST_YEAR, "last_year": current_year - 1,
                    "timezone": LOCAL_TIMEZONE, "months": months},
                   ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        encoding="utf-8",
    )


def export(input_dir, territory, output_dir, years, daily=False):
    inputs = discover_csv_inputs(input_dir)
    boundary, layers, _ = load_areas(territory)
    fingerprint = territory_hash(boundary, layers)
    output_dir.mkdir(parents=True, exist_ok=True)
    for year in sorted(set(years)):
        paths = [(item.path, item.coverage_start_utc, item.coverage_end_utc) for item in inputs
                 if item.coverage_start_utc <= date(year + 1, 1, 1) and item.coverage_end_utc >= date(year, 1, 1)]
        if not paths:
            raise ValueError(f"Sem arquivos históricos para {year}.")
        result = aggregate_year(paths, year, boundary, layers, include_daily=daily)
        result.update({"version": 1 if daily else 4, "territory_sha256": fingerprint})
        name = f"focos_historicos_diarios_v1_{year}" if daily else f"focos_historicos_v4_{year}"
        output = output_dir / f"{name}.json.gz"
        with gzip.open(output, "wt", encoding="utf-8") as file:
            json.dump(result, file, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


if __name__ == "__main__":
    main()
