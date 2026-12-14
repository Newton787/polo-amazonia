"""Regras da comparação local de focos por célula e período."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing
from datetime import date, datetime, time, timedelta, timezone
import json
import math
from pathlib import Path
import sqlite3
from statistics import median
from zoneinfo import ZoneInfo

import geopandas as gpd
from pyproj import Transformer
import shapely
from shapely.geometry import mapping
from shapely.ops import transform

if __package__:
    from .distribuicao_focos import cell_polygon, connected_components
    from .etl_fishnet_anomalia import LOCAL_TIMEZONE, REFERENCE_FIRST_YEAR, TARGET_CRS, date_in_year
    from .fishnet_temporal import SCHEMA_VERSION
else:
    from distribuicao_focos import cell_polygon, connected_components
    from etl_fishnet_anomalia import LOCAL_TIMEZONE, REFERENCE_FIRST_YEAR, TARGET_CRS, date_in_year
    from fishnet_temporal import SCHEMA_VERSION


LOCAL_CONFIG = {
    "primeiro_ano": REFERENCE_FIRST_YEAR,
    "anos_minimos": 8,
    "percentil_numerador": 9,
    "percentil_denominador": 10,
    "excesso_minimo": {1: 3, 3: 5, 7: 7, 15: 10, 30: 15},
    "hora_minima_preliminar": 17,
    "hora_minima_passagem": 12,
    "minimo_celulas_area": 3,
}


def historical_periods(end, days):
    """Projeta a data final e mantém a mesma duração em todos os anos."""
    if days not in LOCAL_CONFIG["excesso_minimo"]:
        raise ValueError("Janela de análise inválida.")
    periods = {}
    for year in range(LOCAL_CONFIG["primeiro_ano"], end.year):
        last = date_in_year(year, end.month, end.day)
        periods[year] = (last - timedelta(days=days - 1), last)
    return periods, {}


def classify_local(current, history, days):
    """Compara a contagem com anos válidos, incluindo zeros e excluindo empates."""
    if days not in LOCAL_CONFIG["excesso_minimo"]:
        raise ValueError("Janela de análise inválida.")
    if not isinstance(current, int) or isinstance(current, bool) or current < 0:
        raise ValueError("A contagem atual deve ser um inteiro não negativo.")
    values = list(history)
    if any(not isinstance(value, int) or isinstance(value, bool) or value < 0 for value in values):
        raise ValueError("As contagens históricas devem ser inteiros não negativos.")
    n = len(values)
    historical_median = median(values) if values else None
    maximum = max(values) if values else None
    surpassed = sum(current > value for value in values)
    if n < LOCAL_CONFIG["anos_minimos"]:
        verdict = "sem_historico"
    elif (
        surpassed * LOCAL_CONFIG["percentil_denominador"]
        >= n * LOCAL_CONFIG["percentil_numerador"]
        and current - historical_median >= LOCAL_CONFIG["excesso_minimo"][days]
    ):
        verdict = "atipico_recorde" if surpassed == n else "atipico"
    else:
        verdict = "normal"
    return {
        "veredito": verdict,
        "atual": current,
        "mediana": historical_median,
        "maximo": maximum,
        "superados": surpassed,
        "anos_validos": n,
    }


def anomaly_limit(history, days):
    """Calcula a menor contagem inteira que satisfaz a regra local."""
    if days not in LOCAL_CONFIG["excesso_minimo"]:
        raise ValueError("Janela de análise inválida.")
    values = list(history)
    if any(not isinstance(value, int) or isinstance(value, bool) or value < 0 for value in values):
        raise ValueError("As contagens históricas devem ser inteiros não negativos.")
    count = len(values)
    if count < LOCAL_CONFIG["anos_minimos"]:
        return None
    numerator = LOCAL_CONFIG["percentil_numerador"]
    denominator = LOCAL_CONFIG["percentil_denominador"]
    if not 0 < numerator <= denominator:
        raise ValueError("Percentil da análise local inválido.")
    rank = (count * numerator + denominator - 1) // denominator
    ordered = sorted(values)
    return max(ordered[rank - 1] + 1,
               math.ceil(median(ordered) + LOCAL_CONFIG["excesso_minimo"][days]))


def has_coverage(sources, start, end, cutoff_us=None, allow_partial=False):
    """Verifica os intervalos UTC declarados; arquivos parciais exigem limite observado."""
    zone = ZoneInfo(LOCAL_TIMEZONE)
    first = datetime.combine(start, time(10), tzinfo=zone).astimezone(timezone.utc)
    if cutoff_us is None:
        last = datetime.combine(end, time(22), tzinfo=zone) - timedelta(microseconds=1)
    else:
        last = datetime.combine(end, time(), tzinfo=zone) + timedelta(microseconds=cutoff_us)
    last = last.astimezone(timezone.utc)
    cursor = first.date()
    while cursor <= last.date():
        match = next((source for source in sources
                      if source["start"] <= cursor.isoformat() <= source["end"]), None)
        if match is None:
            return False
        if match["partial"]:
            required = last if cursor == last.date() else datetime.combine(
                cursor, time.max, tzinfo=timezone.utc
            )
            through = match["through"]
            if not allow_partial or through is None or datetime.fromisoformat(through) < required:
                return False
        cursor += timedelta(days=1)
    return True


def read_temporal_sources(db):
    return [
        {"start": start, "end": end, "partial": bool(partial), "through": through}
        for start, end, partial, through in db.execute(
            "SELECT s.start, s.end, s.partial, c.through_utc FROM sources s "
            "LEFT JOIN partial_coverage c ON c.source_start = s.start ORDER BY s.start"
        )
    ]


def query_cell_counts(db, first, last, cutoff_us=None):
    sql = ("SELECT q, r, SUM(count) FROM timed_counts "
           "WHERE local_day BETWEEN ? AND ?")
    args = [first.toordinal(), last.toordinal()]
    if cutoff_us is not None:
        sql += " AND (local_day < ? OR time_us <= ?)"
        args.extend([last.toordinal(), cutoff_us])
    sql += " GROUP BY q, r"
    return {(q, r): count for q, r, count in db.execute(sql, args)}


class DailyCounts:
    """Lê a base uma vez; mantém horários apenas para o dia preliminar."""

    def __init__(self, db, today):
        self.today = today.toordinal()
        self.daily = defaultdict(Counter)
        self.today_times = []
        self.recent_times = Counter()
        for day, timestamp, q, r, count in db.execute(
            "SELECT local_day, time_us, q, r, count FROM timed_counts"
        ):
            self.daily[day][(q, r)] += count
            if self.today - 30 <= day <= self.today:
                self.recent_times[(day, timestamp, q, r)] += count
            if day == self.today:
                self.today_times.append((timestamp, q, r, count))

    def latest(self, now_us):
        return max((timestamp for timestamp, _, _, _ in self.today_times
                    if timestamp <= now_us), default=None)

    def counts(self, first, last, cutoff_us=None):
        counts = Counter()
        for day in range(first.toordinal(), last.toordinal() + 1):
            if cutoff_us is not None and day == last.toordinal():
                if day != self.today:
                    raise ValueError("O corte preliminar deve corresponder ao dia atual.")
                for timestamp, q, r, count in self.today_times:
                    if timestamp <= cutoff_us:
                        counts[(q, r)] += count
            else:
                counts.update(self.daily.get(day, {}))
        return dict(counts)


def analyze_local_period(db, end, days, partial=False, now=None, daily_counts=None, sources=None):
    if days not in LOCAL_CONFIG["excesso_minimo"]:
        raise ValueError("Janela de análise inválida.")
    cutoff_us = None
    if partial:
        if now is None or now.tzinfo is None:
            raise ValueError("A análise preliminar exige horário atual com fuso.")
        local_now = now.astimezone(ZoneInfo(LOCAL_TIMEZONE))
        if local_now.date() != end:
            raise ValueError("A análise preliminar deve terminar na data local atual.")
        if local_now.hour < LOCAL_CONFIG["hora_minima_preliminar"]:
            return {"estado": "aguardando_passagens", "periodo_fim": end.isoformat(), "celulas": []}
        now_us = ((local_now.hour * 3600 + local_now.minute * 60 + local_now.second) * 1_000_000
                  + local_now.microsecond)
        cutoff_us = (daily_counts.latest(now_us) if daily_counts is not None else db.execute(
            "SELECT MAX(time_us) FROM timed_counts WHERE local_day = ? AND time_us <= ?",
            (end.toordinal(), now_us),
        ).fetchone()[0])
        if cutoff_us is None or cutoff_us < LOCAL_CONFIG["hora_minima_passagem"] * 3600 * 1_000_000:
            return {"estado": "aguardando_passagens", "periodo_fim": end.isoformat(), "celulas": []}
    if sources is None:
        sources = read_temporal_sources(db)
    first = end - timedelta(days=days - 1)
    if not has_coverage(sources, first, end, cutoff_us, allow_partial=True):
        return {"estado": "cobertura_incompleta", "periodo_fim": end.isoformat(), "celulas": []}
    periods, excluded = historical_periods(end, days)
    valid = {}
    for year, (start, last) in periods.items():
        if start.year >= REFERENCE_FIRST_YEAR and has_coverage(sources, start, last):
            valid[year] = (start, last)
        else:
            excluded[year] = "cobertura_incompleta"
    query = daily_counts.counts if daily_counts is not None else lambda start, last, cutoff=None: query_cell_counts(
        db, start, last, cutoff
    )
    current = query(first, end, cutoff_us)
    histories = {
        year: query(start, last)
        for year, (start, last) in valid.items()
    }
    cells = set(current)
    for counts in histories.values():
        cells.update(counts)
    result = []
    for q, r in sorted(cells):
        annual = [histories[year].get((q, r), 0) for year in valid]
        values = classify_local(current.get((q, r), 0), annual, days)
        result.append({"q": q, "r": r, **values, "historico": annual})
    return {
        "estado": "disponivel", "periodo_inicio": first.isoformat(),
        "periodo_fim": end.isoformat(), "parcial": partial, "corte_us": cutoff_us,
        "preliminar": partial,
        "anos_validos": list(valid), "anos_excluidos": excluded, "celulas": result,
    }


def anomaly_areas(cells, municipalities=None):
    flagged = {(cell["q"], cell["r"]): cell for cell in cells
               if cell["veredito"] in ("atipico", "atipico_recorde")}
    transformer = Transformer.from_crs(TARGET_CRS, "EPSG:4326", always_xy=True)
    areas = []
    for group in connected_components(flagged):
        if len(group) < LOCAL_CONFIG["minimo_celulas_area"]:
            continue
        polygons = [shapely.set_precision(cell_polygon(cell, 25000), 0.001) for cell in group]
        geometry = shapely.union_all(polygons, grid_size=0.001)
        names = None
        if municipalities is not None:
            names = []
            for index in municipalities.sindex.query(geometry, predicate="intersects"):
                row = municipalities.iloc[index]
                if geometry.intersection(row.geometry).area > 0:
                    names.append({"nome": str(row["name_muni"]), "uf": str(row["abbrev_state"])})
            names.sort(key=lambda item: (item["nome"], item["uf"]))
        areas.append({
            "celulas": [list(cell) for cell in group],
            "numero_celulas": len(group),
            "atual": sum(flagged[cell]["atual"] for cell in group),
            "excesso": sum(flagged[cell]["atual"] - flagged[cell]["mediana"] for cell in group),
            "municipios": names,
            "geometria": mapping(transform(transformer.transform, geometry)),
        })
    areas.sort(key=lambda area: (-area["excesso"], area["celulas"][0]))
    for number, area in enumerate(areas, 1):
        area["id"] = number
    return areas


def add_persistence(products):
    flagged = {
        days: ({(cell["q"], cell["r"]) for cell in payload["celulas"]
                if cell["veredito"] in ("atipico", "atipico_recorde")}
               if payload["estado"] == "disponivel" else None)
        for days, payload in products.items()
    }
    for days, payload in products.items():
        for area in payload["areas"]:
            members = {tuple(cell) for cell in area["celulas"]}
            area["persistencia"] = {
                str(longer): None if cells is None else len(members & cells)
                for longer, cells in flagged.items() if longer > days
            }


def export_periods(db, output_dir, now, territories=None):
    if now.tzinfo is None:
        raise ValueError("O horário de atualização deve incluir fuso horário.")
    metadata = dict(db.execute("SELECT key, value FROM metadata"))
    if metadata.get("schema_version") != SCHEMA_VERSION or metadata.get("assignment") != "direct":
        raise ValueError("A análise local exige uma base temporal v3 com atribuição direta.")
    local_now = now.astimezone(ZoneInfo(LOCAL_TIMEZONE))
    today = local_now.date()
    complete_end = today if local_now.hour >= 22 else today - timedelta(days=1)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    municipalities = None
    if territories is not None:
        municipalities = gpd.read_file(territories, layer="municipios")
        if municipalities.empty or municipalities.crs is None or not {"name_muni", "abbrev_state"}.issubset(municipalities.columns):
            raise ValueError("Camada municipal inválida ou sem identificadores.")
        municipalities = municipalities.to_crs(TARGET_CRS)
        if municipalities.geometry.isna().any() or (~municipalities.geometry.is_valid).any():
            raise ValueError("Geometrias municipais inválidas.")
    for mode, end, partial in (("completo", complete_end, False), ("parcial", today, True)):
        products = {}
        for days in LOCAL_CONFIG["excesso_minimo"]:
            payload = analyze_local_period(db, end, days, partial, now=local_now)
            payload.update({
                "janela_dias": days, "modo": mode, "timezone": LOCAL_TIMEZONE,
                "horario_diario": "10:00-22:00", "configuracao": LOCAL_CONFIG,
                "atualizado_em": local_now.isoformat(),
                "cobertura_nota": "Cobertura declarada das fontes; não comprova disponibilidade do sensor.",
                "sensor_nota": "NPP-375 até 2020; NOAA-20 desde 2021. Os sensores têm observações diferentes.",
            })
            payload["areas"] = anomaly_areas(payload["celulas"], municipalities)
            products[days] = payload
        add_persistence(products)
        for days, payload in products.items():
            path = output_dir / f"anomalia_local_{mode}_{days}d.json"
            temporary = path.with_suffix(".tmp.json")
            try:
                temporary.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
                                     encoding="utf-8")
                temporary.replace(path)
            finally:
                if temporary.exists():
                    temporary.unlink()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--territories", type=Path)
    args = parser.parse_args(argv)
    if not args.database.is_file():
        raise FileNotFoundError(f"Base temporal não encontrada: {args.database}")
    with closing(sqlite3.connect(args.database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        export_periods(db, args.output_dir, datetime.now(timezone.utc), args.territories)


if __name__ == "__main__":
    main()
