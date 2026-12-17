"""Prepara os produtos de células e recortes da análise local."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import json
import logging
from pathlib import Path
import sqlite3
import tempfile
from urllib.error import HTTPError, URLError
from zoneinfo import ZoneInfo

import numpy as np

if __package__:
    from .anomalia_local import (
            DailyCounts, LOCAL_CONFIG, add_persistence, analyze_local_period, anomaly_areas, anomaly_limit,
            has_coverage, historical_periods, read_temporal_sources,
        )
    from .atribuicao_territorial_focos import AMAZONIA_ID, aggregate_territorial_foci, territory_id
    from .atualiza_fishnet_temporal import ANNUAL_URL, MONTHLY_URL, download_source
    from .distribuicao_focos import cell_polygon, connected_components
    from .etl_fishnet_anomalia import CsvInput, LOCAL_TIMEZONE, load_territory
    from .etl_focos_operacionais import AREAS, load_areas
    from .fetch_bdqueimadas_daily import download_daily
    from .fishnet_temporal import CELL_SIDE_M
    from .incremental_fishnet import file_hash
else:
    from anomalia_local import (
        DailyCounts, LOCAL_CONFIG, add_persistence, analyze_local_period, anomaly_areas, anomaly_limit,
        has_coverage, historical_periods, read_temporal_sources,
    )
    from atribuicao_territorial_focos import AMAZONIA_ID, aggregate_territorial_foci, territory_id
    from atualiza_fishnet_temporal import ANNUAL_URL, MONTHLY_URL, download_source
    from distribuicao_focos import cell_polygon, connected_components
    from etl_fishnet_anomalia import CsvInput, LOCAL_TIMEZONE, load_territory
    from etl_focos_operacionais import AREAS, load_areas
    from fetch_bdqueimadas_daily import download_daily
    from fishnet_temporal import CELL_SIDE_M
    from incremental_fishnet import file_hash


PRODUCT_VERSION = 2
FLAGGED = {"atipico", "atipico_recorde"}


class SourceMismatchError(ValueError):
    pass


def attach_areas(analyses):
    """Groups of three or more neighboring anomalous cells, with persistence across longer windows of the same mode."""
    for mode in {mode for mode, _ in analyses}:
        products = {days: payload for (key, days), payload in analyses.items() if key == mode}
        for payload in products.values():
            payload["areas"] = anomaly_areas(payload["celulas"])
        add_persistence(products)


def build_products(payload, memberships, layers, catalog, mode, days, updated_at):
    end = date.fromisoformat(payload["periodo_fim"])
    start = end - timedelta(days=days - 1)
    common = {
        "versao": PRODUCT_VERSION, "estado": payload["estado"], "modo": mode,
        "janela_dias": days, "periodo_inicio": start.isoformat(), "periodo_fim": end.isoformat(),
        "atualizado_em": updated_at.isoformat(), "corte_us": payload.get("corte_us"),
        "timezone": LOCAL_TIMEZONE, "horario_diario": "10:00-22:00",
        "sensor_nota": "NPP-375 até 2020; NOAA-20 desde 2021. Os sensores têm observações diferentes.",
    }
    if payload["estado"] != "disponivel":
        if payload.get("motivo"):
            common["motivo"] = payload["motivo"]
        return ({**common, "anos": None, "celulas": None, "areas": None},
                {**common, "territorios": None})
    if payload["periodo_inicio"] != start.isoformat():
        raise ValueError("Período local incompatível com a janela.")

    raw_cells = {(cell["q"], cell["r"]): cell for cell in payload["celulas"]}
    if len(raw_cells) != len(payload["celulas"]):
        raise ValueError("Célula local duplicada.")
    counts = defaultdict(Counter)
    cutoff = payload["corte_us"]
    for (day, timestamp, q, r, identifier), value in memberships.items():
        if not start.toordinal() <= day <= end.toordinal():
            continue
        if cutoff is not None and day == end.toordinal() and timestamp > cutoff:
            continue
        counts[(q, r)][identifier] += value
    for cell in set(counts) | set(raw_cells):
        expected = raw_cells[cell]["atual"] if cell in raw_cells else 0
        if counts[cell][AMAZONIA_ID] != expected:
            raise SourceMismatchError(f"Focos originais não conferem com a base temporal na célula {cell}.")

    cells = []
    for (q, r), raw in sorted(raw_cells.items()):
        limit = anomaly_limit(raw["historico"], days)
        if limit is not None and (raw["atual"] >= limit) != (raw["veredito"] in FLAGGED):
            raise ValueError(f"Limite inconsistente na célula {q}_{r}.")
        municipal_total = sum(count for identifier, count in counts[(q, r)].items()
                              if identifier.startswith("municipios:"))
        unassigned = raw["atual"] - municipal_total
        if unassigned < 0:
            raise ValueError(f"Contagens municipais excedem o total da célula {q}_{r}.")
        cells.append({
            "id": f"{q}_{r}", "veredito": raw["veredito"], "atual": raw["atual"],
            "mediana": raw["mediana"], "maximo": raw["maximo"], "superados": raw["superados"],
            "anos_validos": raw["anos_validos"], "limite": limit, "historico": raw["historico"],
            "focos_sem_municipio": unassigned,
            "territorios": [{"id": identifier, "focos_dentro": count}
                            for identifier, count in sorted(counts[(q, r)].items()) if count],
        })

    territories = {
        AMAZONIA_ID: {"id": AMAZONIA_ID, "nome": "Amazônia Legal", "tipo": "regiao", "pai": None,
                      "anomalias": 0, "recordes": 0, "analisados": len(cells), "areas": 0,
                      "celulas_em_anomalia": []}
    }
    for kind in AREAS:
        for item in catalog[kind]:
            identifier = territory_id(kind, item["id"])
            parent = (territory_id("estados", item["uf"]) if kind == "municipios" and item.get("uf")
                      else AMAZONIA_ID)
            territories[identifier] = {
                "id": identifier, "nome": item["nome"], "tipo": kind, "pai": parent,
                "anomalias": 0, "recordes": 0, "analisados": 0, "areas": 0,
                "celulas_em_anomalia": [],
            }
    positions = sorted(raw_cells)
    polygons = np.array([cell_polygon(cell, CELL_SIDE_M) for cell in positions], dtype=object)
    for kind in AREAS:
        frame = layers[kind]
        cell_indices, territory_indices = frame.sindex.query(polygons, predicate="intersects")
        identifiers = frame["area_id"].to_numpy()
        for _, territory_index in zip(cell_indices, territory_indices):
            territories[territory_id(kind, identifiers[territory_index])]["analisados"] += 1

    flagged = {(q, r) for (q, r), raw in raw_cells.items() if raw["veredito"] in FLAGGED}
    groups = [set(group) for group in connected_components(flagged)
              if len(group) >= LOCAL_CONFIG["minimo_celulas_area"]]
    area_for_cell = {cell: index for index, group in enumerate(groups) for cell in group}
    territory_areas = defaultdict(set)
    sorted_flagged = sorted(
        (cell for cell in cells if cell["veredito"] in FLAGGED),
        key=lambda cell: (-(cell["atual"] - cell["limite"]),
                          *map(int, cell["id"].split("_"))),
    )
    for cell in sorted_flagged:
        coordinates = tuple(map(int, cell["id"].split("_")))
        for membership in cell["territorios"]:
            identifier = membership["id"]
            if identifier not in territories:
                raise ValueError(f"Território desconhecido: {identifier}.")
            item = territories[identifier]
            item["anomalias"] += 1
            item["recordes"] += cell["veredito"] == "atipico_recorde"
            item["celulas_em_anomalia"].append(cell["id"])
            if coordinates in area_for_cell:
                territory_areas[identifier].add(area_for_cell[coordinates])
    for identifier, groups_for_territory in territory_areas.items():
        territories[identifier]["areas"] = len(groups_for_territory)

    return ({**common, "anos": payload["anos_validos"], "celulas": cells,
             "areas": payload.get("areas", [])},
            {**common, "territorios": list(territories.values())})


def write_json_atomic(path, payload):
    path = Path(path)
    temporary = path.with_suffix(".tmp.json")
    try:
        temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                             encoding="utf-8")
        temporary.replace(path)
    finally:
        if temporary.exists():
            temporary.unlink()


def verify_original_counts(daily, memberships, payload):
    first = date.fromisoformat(payload["periodo_inicio"]).toordinal()
    last = date.fromisoformat(payload["periodo_fim"]).toordinal()
    cutoff = payload["corte_us"]

    def included(key):
        day, timestamp = key[:2]
        return first <= day <= last and (cutoff is None or day != last or timestamp <= cutoff)

    expected = {key: value for key, value in daily.recent_times.items() if included(key)}
    original = {key[:4]: value for key, value in memberships.items()
                if key[4] == AMAZONIA_ID and included(key)}
    differences = sum(expected.get(key, 0) != original.get(key, 0) for key in expected.keys() | original.keys())
    if differences:
        raise SourceMismatchError(f"Fontes originais divergem da base temporal em {differences} contagens por aquisição.")


def build_daily_series(daily, sources, cell_ids, end, days, updated_at):
    if days not in LOCAL_CONFIG["excesso_minimo"]:
        raise ValueError("Janela inválida para a série local.")
    dates = [end - timedelta(days=offset) for offset in range(29, -1, -1)]
    current_periods = [(day - timedelta(days=days - 1), day) for day in dates]
    missing_current = [
        (first, last) for first, last in current_periods
        if not has_coverage(sources, first, last, allow_partial=True)
    ]
    common = {
        "versao": PRODUCT_VERSION, "janela_dias": days, "modo": "completo",
        "periodo_inicio": dates[0].isoformat(), "periodo_fim": dates[-1].isoformat(),
        "atualizado_em": updated_at.isoformat(), "timezone": LOCAL_TIMEZONE,
        "horario_diario": "10:00-22:00",
    }
    if missing_current:
        first, last = missing_current[0]
        return {
            **common, "estado": "cobertura_incompleta", "motivo":
                f"Cobertura incompleta na janela diária de {first.isoformat()} a {last.isoformat()}.",
            "datas": None, "celulas": None,
        }

    historical = []
    required_days = {
        day.toordinal()
        for first, last in current_periods
        for day in (first + timedelta(days=offset) for offset in range(days))
    }
    for current_date in dates:
        periods, _ = historical_periods(current_date, days)
        valid = [(year, first, last) for year, (first, last) in periods.items()
                 if first.year >= LOCAL_CONFIG["primeiro_ano"] and has_coverage(sources, first, last)]
        historical.append(valid)
        for _, first, last in valid:
            required_days.update(
                (first + timedelta(days=offset)).toordinal()
                for offset in range(days)
            )

    ids = sorted(set(cell_ids))
    positions = {identifier: index for index, identifier in enumerate(ids)}
    ordered_days = sorted(required_days)
    day_positions = {day: index for index, day in enumerate(ordered_days)}
    counts = np.zeros((len(ids), len(ordered_days)), dtype=np.int64)
    for ordinal in ordered_days:
        column = day_positions[ordinal]
        for (q, r), value in daily.daily.get(ordinal, {}).items():
            row = positions.get(f"{q}_{r}")
            if row is not None:
                counts[row, column] = value

    actual = [[] for _ in ids]
    limits = [[] for _ in ids]
    for (first, last), valid_years in zip(current_periods, historical):
        current_columns = [day_positions[(first + timedelta(days=offset)).toordinal()]
                           for offset in range(days)]
        current_values = counts[:, current_columns].sum(axis=1)
        historical_columns = [
            [day_positions[(historical_first + timedelta(days=offset)).toordinal()]
             for offset in range(days)]
            for _, historical_first, _ in valid_years
        ]
        for row, identifier in enumerate(ids):
            history = [int(counts[row, columns].sum()) for columns in historical_columns]
            actual[row].append(int(current_values[row]))
            limits[row].append(anomaly_limit(history, days))
    return {
        **common, "estado": "disponivel",
        "datas": [day.isoformat() for day in dates],
        "celulas": {
            identifier: {"atual": actual[index], "limite": limits[index]}
            for index, identifier in enumerate(ids)
        },
    }


def obtain_source(first, last, name, directory):
    if Path(name).name != name:
        raise ValueError("Nome de fonte temporal inválido.")
    path = directory / name
    if path.is_file():
        return path
    if first == last:
        download_daily(first, directory)
        downloaded = directory / f"focos_diario_br_{first:%Y%m%d}.csv"
        if downloaded != path:
            downloaded.replace(path)
    elif first.month == 1 and first.day == 1 and last.month == 12 and last.day == 31 and first.year == last.year:
        download_source(ANNUAL_URL + f"focos_br_todos-sats_{first.year}.zip", path, zipped=True)
    elif first.day == 1 and first.year == last.year and first.month == last.month:
        url = MONTHLY_URL + f"focos_mensal_br_{first:%Y%m}"
        try:
            download_source(url + ".csv", path)
        except HTTPError as error:
            if error.code != 404:
                raise
            download_source(url + ".zip", path, zipped=True)
    else:
        raise ValueError(f"Intervalo de fonte não reconhecido: {first} a {last}.")
    return path


def export_products(db, boundary, layers, catalog, now, output_dir, source_dir):
    if now.tzinfo is None:
        raise ValueError("O horário de atualização deve incluir fuso horário.")
    metadata = dict(db.execute("SELECT key, value FROM metadata"))
    if metadata.get("schema_version") != "3" or metadata.get("assignment") != "direct":
        raise ValueError("A análise local exige uma base temporal v3 com atribuição direta.")
    local_now = now.astimezone(ZoneInfo(LOCAL_TIMEZONE))
    today = local_now.date()
    complete_end = today if local_now.hour >= 22 else today - timedelta(days=1)
    daily = DailyCounts(db, today)
    sources = read_temporal_sources(db)
    analyses = {}
    needed_days = set()
    utc_today = now.astimezone(timezone.utc).date()
    for mode, end, partial in (("completo", complete_end, False), ("parcial", today, True)):
        for days in LOCAL_CONFIG["excesso_minimo"]:
            payload = analyze_local_period(db, end, days, partial, now=local_now,
                                           daily_counts=daily, sources=sources)
            analyses[(mode, days)] = payload
            if payload["estado"] == "disponivel":
                first = end - timedelta(days=days - 1)
                last_utc = min(end + timedelta(days=1), utc_today)
                needed_days.update(first + timedelta(days=n)
                                   for n in range((last_utc - first).days + 1))
    attach_areas(analyses)
    source_dir = Path(source_dir)
    source_dir.mkdir(parents=True, exist_ok=True)
    inputs, missing, verified = [], {}, []
    source_rows = db.execute("SELECT start, end, name, sha256 FROM sources ORDER BY start").fetchall()
    covered_days = set()
    for start_text, end_text, name, expected_hash in source_rows:
        first, last = date.fromisoformat(start_text), date.fromisoformat(end_text)
        affected = {day for day in needed_days if first <= day <= last}
        if not affected:
            continue
        covered_days.update(affected)
        try:
            path = obtain_source(first, last, name, source_dir)
            if file_hash(path) != expected_hash:
                raise SourceMismatchError(f"A fonte {name} mudou desde a importação da base temporal.")
            inputs.append(CsvInput(path, first, last))
            verified.append((path, expected_hash, affected))
        except (URLError, OSError, ValueError) as error:
            logging.error("Fonte de %s a %s indisponível: %s", first, last, error)
            for day in affected:
                missing[day] = str(error)
    for day in needed_days - covered_days:
        missing[day] = "Fonte ausente na base temporal."
    memberships = Counter()
    if inputs:
        first = min(date.fromisoformat(payload["periodo_inicio"])
                    for payload in analyses.values() if payload["estado"] == "disponivel")
        last = max(date.fromisoformat(payload["periodo_fim"])
                   for payload in analyses.values() if payload["estado"] == "disponivel")
        periods = {year: (max(first, date(year, 1, 1)), min(last, date(year, 12, 31)))
                   for year in range(first.year, last.year + 1)}
        memberships, _ = aggregate_territorial_foci(
            inputs, periods, boundary, layers, through_utc=utc_today)
        for path, expected_hash, affected in verified:
            if file_hash(path) != expected_hash:
                message = f"A fonte {path.name} mudou durante a atribuição territorial."
                logging.error(message)
                for day in affected:
                    missing[day] = message
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    for (mode, days), payload in analyses.items():
        if payload["estado"] == "disponivel":
            end = date.fromisoformat(payload["periodo_fim"])
            first = end - timedelta(days=days - 1)
            unavailable = [day for day in missing if first <= day <= min(end + timedelta(days=1), utc_today)]
            if unavailable:
                details = "; ".join(sorted({missing[day] for day in unavailable}))
                payload = {"estado": "fontes_indisponiveis", "periodo_fim": end.isoformat(),
                           "motivo": "Fontes sem correspondência: " + details}
        try:
            if payload["estado"] == "disponivel":
                verify_original_counts(daily, memberships, payload)
            cells, territories = build_products(payload, memberships, layers, catalog, mode, days, local_now)
        except SourceMismatchError as error:
            logging.error("%s %sd: %s", mode, days, error)
            unavailable = {"estado": "fontes_divergentes", "periodo_fim": payload["periodo_fim"],
                           "motivo": str(error)}
            cells, territories = build_products(unavailable, {}, layers, catalog, mode, days, local_now)
        write_json_atomic(output_dir / f"anomalia_celulas_{mode}_{days}d.json", cells)
        write_json_atomic(output_dir / f"anomalia_territorios_{mode}_{days}d.json", territories)
    for days in LOCAL_CONFIG["excesso_minimo"]:
        payload = analyses[("completo", days)]
        if payload["estado"] == "disponivel":
            end = date.fromisoformat(payload["periodo_fim"])
            series = build_daily_series(
                daily, sources, (f'{cell["q"]}_{cell["r"]}' for cell in payload["celulas"]),
                end, days, local_now,
            )
        else:
            series = {
                "versao": PRODUCT_VERSION, "estado": payload["estado"],
                "motivo": payload.get("motivo", "Análise completa indisponível."),
                "modo": "completo", "janela_dias": days, "datas": None, "celulas": None,
                "atualizado_em": local_now.isoformat(), "timezone": LOCAL_TIMEZONE,
                "horario_diario": "10:00-22:00",
            }
        if series["estado"] == "disponivel":
            latest = series["datas"][-1]
            complete = analyses[("completo", days)]
            final_counts = {f'{cell["q"]}_{cell["r"]}': cell["atual"] for cell in complete["celulas"]}
            final_limits = {
                f'{cell["q"]}_{cell["r"]}': anomaly_limit(cell["historico"], days)
                for cell in complete["celulas"]
            }
            if latest != complete["periodo_fim"] or set(series["celulas"]) != set(final_counts):
                raise ValueError(f"Série {days}d não coincide com o produto de células.")
            for identifier, values in series["celulas"].items():
                if values["atual"][-1] != final_counts[identifier] or values["limite"][-1] != final_limits[identifier]:
                    raise ValueError(f"Último ponto da série {days}d diverge da célula {identifier}.")
        write_json_atomic(output_dir / f"anomalia_serie_30d_{days}d.json", series)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--boundary", type=Path, required=True)
    parser.add_argument("--territories", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--source-dir", type=Path)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
    if not args.database.is_file():
        raise FileNotFoundError(f"Base temporal não encontrada: {args.database}")
    boundary = load_territory(args.boundary)
    _, layers, catalog = load_areas(args.territories)
    with closing(sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        if args.source_dir is None:
            with tempfile.TemporaryDirectory(prefix="polo-fontes-territoriais-") as directory:
                export_products(db, boundary, layers, catalog, datetime.now(timezone.utc), args.output_dir, directory)
        else:
            export_products(db, boundary, layers, catalog, datetime.now(timezone.utc), args.output_dir, args.source_dir)


if __name__ == "__main__":
    main()
