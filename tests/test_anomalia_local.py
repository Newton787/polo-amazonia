import calendar
from collections import Counter
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
import json
import sqlite3
from pathlib import Path
from urllib.error import HTTPError
from zipfile import ZipFile

import pytest
import pandas as pd
import geopandas as gpd
from pyproj import Transformer
import shapely
from shapely.geometry import box

from scripts.anomalia_local import DailyCounts, add_persistence, analyze_local_period, anomaly_areas, anomaly_limit, classify_local, export_periods, historical_periods, read_temporal_sources
from scripts.atribuicao_territorial_focos import AMAZONIA_ID, aggregate_territorial_foci, municipal_matches
from scripts import atualiza_fishnet_temporal as updater
from scripts.distribuicao_focos import cell_polygon, centers, coarse_cell
from scripts.etl_fishnet_anomalia import CsvInput, hex_coordinates, resolve_csv_columns
from scripts.fishnet_temporal import import_inputs, open_database
from scripts.produtos_anomalia_local import (
    SourceMismatchError, attach_areas, build_daily_series, build_products, export_products,
    verify_original_counts,
)


def test_local_classification_uses_median_and_strict_percentile():
    history = [3, 0, 5, 2, 8, 1, 4, 6, 12, 2]
    assert classify_local(15, history, 7) == {
        "veredito": "atipico_recorde", "atual": 15, "mediana": 3.5,
        "maximo": 12, "superados": 10, "anos_validos": 10,
    }
    assert classify_local(10, history, 7)["veredito"] == "normal"
    assert classify_local(8, [8] * 10, 1)["superados"] == 0
    assert classify_local(8, [8] * 10, 1)["veredito"] == "normal"
    assert classify_local(7, [0] * 9 + [20], 7)["veredito"] == "atipico"
    assert classify_local(7, [0] * 8 + [7, 20], 7)["veredito"] == "normal"


@pytest.mark.parametrize(("days", "minimum"), [(1, 3), (3, 5), (7, 7), (15, 10), (30, 15)])
def test_zero_history_respects_window_minimum(days, minimum):
    assert classify_local(minimum - 1, [0] * 10, days)["veredito"] == "normal"
    assert classify_local(minimum, [0] * 10, days)["veredito"] == "atipico_recorde"


def test_too_few_valid_years():
    assert classify_local(100, [0] * 7, 1)["veredito"] == "sem_historico"
    assert classify_local(100, [0] * 8, 1)["veredito"] == "atipico_recorde"


def test_anomaly_limit_reference_example():
    assert anomaly_limit([1, 2, 18, 9, 1, 4, 23, 80, 39, 4], 7) == 40
    assert anomaly_limit([0] * 7, 7) is None


@pytest.mark.parametrize("history", [
    [0] * 8,
    [0, 0, 1, 1, 2, 3, 5, 8, 13],
    [1, 2, 18, 9, 1, 4, 23, 80, 39, 4],
    [4] * 10,
])
@pytest.mark.parametrize("days", [1, 3, 7, 15, 30])
def test_limit_matches_existing_classification(history, days):
    limit = anomaly_limit(history, days)
    for current in range(max(0, limit - 2), limit + 3):
        flagged = classify_local(current, history, days)["veredito"] in ("atipico", "atipico_recorde")
        assert flagged == (current >= limit)


def test_export_rejects_legacy_temporal_grid(tmp_path):
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        db.execute("INSERT INTO metadata VALUES ('schema_version', '1')")
        with pytest.raises(ValueError, match="base temporal v3"):
            export_periods(db, tmp_path, datetime(2026, 10, 10, 23, tzinfo=timezone.utc))


def generate_local_contract_examples(tmp_path):
    with closing(open_database(tmp_path / "temporal.sqlite", box(-1000, -1000, 1000, 1000))) as db:
        for year in range(2016, 2026):
            db.execute("INSERT INTO sources VALUES (?, ?, ?, ?, 0)",
                       (f"{year}-01-01", f"{year}-12-31", str(year), "hash"))
            db.execute("INSERT INTO timed_counts VALUES (?, ?, ?, -29, 257, 2)",
                       (f"{year}-01-01", date(year, 6, 2).toordinal(), 14 * 3600 * 1_000_000))
        db.execute("INSERT INTO sources VALUES ('2026-01-01', '2026-06-02', 'complete', 'hash', 0)")
        db.execute("INSERT INTO sources VALUES ('2026-06-03', '2026-06-03', 'partial', 'hash', 1)")
        db.execute("INSERT INTO partial_coverage VALUES ('2026-06-03', '2026-06-03T16:00:00+00:00')")
        db.execute("INSERT INTO timed_counts VALUES ('2026-01-01', ?, ?, -29, 257, 2)",
                   (date(2026, 6, 2).toordinal(), 14 * 3600 * 1_000_000))
        db.execute("INSERT INTO timed_counts VALUES ('2026-06-03', ?, ?, -29, 257, 7)",
                   (date(2026, 6, 3).toordinal(), 12 * 3600 * 1_000_000))

        ready = datetime(2026, 6, 3, 21, tzinfo=timezone.utc)
        export_periods(db, tmp_path / "ready", ready)
        export_periods(db, tmp_path / "waiting", ready - timedelta(minutes=1))
        db.execute("DELETE FROM partial_coverage")
        export_periods(db, tmp_path / "incomplete", ready)

    def read(directory, mode):
        return json.loads((tmp_path / directory / f"anomalia_local_{mode}_7d.json").read_text(encoding="utf-8"))

    return {
        "completo": read("ready", "completo"),
        "parcial": read("ready", "parcial"),
        "aguardando": read("waiting", "parcial"),
        "incompleto": read("incomplete", "parcial"),
    }


def test_backend_output_matches_frontend_contract_fixture(tmp_path):
    fixture = Path(__file__).parent / "fixtures" / "anomalia-local-contract.json"
    assert generate_local_contract_examples(tmp_path) == json.loads(fixture.read_text(encoding="utf-8"))


def test_year_transition_preserves_same_calendar_dates():
    periods, missing = historical_periods(date(2026, 1, 2), 7)
    assert periods[2016] == (date(2015, 12, 27), date(2016, 1, 2))
    assert periods[2025] == (date(2024, 12, 27), date(2025, 1, 2))
    assert not missing


def test_history_starts_in_2012_without_shortening_the_first_window():
    periods, _ = historical_periods(date(2026, 1, 2), 7)
    assert periods[2012] == (date(2011, 12, 27), date(2012, 1, 2))
    assert 2011 not in periods
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE timed_counts (local_day INTEGER, time_us INTEGER, q INTEGER, r INTEGER, count INTEGER)")
        sources = [{"start": "2011-01-01", "end": "2027-01-01", "partial": False, "through": None}]
        result = analyze_local_period(db, date(2026, 1, 2), 7, sources=sources)
    assert 2012 not in result["anos_validos"]
    assert result["anos_excluidos"][2012] == "cobertura_incompleta"


def test_february_29_uses_february_28_in_non_leap_years():
    periods, missing = historical_periods(date(2028, 2, 29), 1)
    assert periods[2024] == (date(2024, 2, 29), date(2024, 2, 29))
    assert periods[2023] == (date(2023, 2, 28), date(2023, 2, 28))
    assert not missing


def test_every_day_2026_to_2028_preserves_window_length():
    current = date(2026, 1, 1)
    while current <= date(2028, 12, 31):
        for days in (1, 3, 7, 15, 30):
            periods, missing = historical_periods(current, days)
            assert not missing
            for year, (first, last) in periods.items():
                assert (last - first).days == days - 1
                assert last.year == year and last.month == current.month
                assert last.day == (28 if (current.month, current.day) == (2, 29)
                                    and not calendar.isleap(year) else current.day)
        current += timedelta(days=1)


def test_partial_cutoff_coverage_and_no_data_today():
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE sources (start TEXT PRIMARY KEY, end TEXT, partial INTEGER);
        CREATE TABLE partial_coverage (source_start TEXT, through_utc TEXT);
        CREATE TABLE timed_counts (local_day INTEGER, time_us INTEGER, q INTEGER, r INTEGER, count INTEGER);
    """)
    for year in range(2016, 2026):
        if year == 2019:
            continue
        db.execute("INSERT INTO sources VALUES (?, ?, 0)", (f"{year}-01-01", f"{year}-12-31"))
        for day, hour, count in [(1, 11, 4), (3, 11, 2), (3, 13, 100)]:
            db.execute("INSERT INTO timed_counts VALUES (?, ?, 1, 2, ?)",
                       (date(year, 6, day).toordinal(), hour * 3600 * 1_000_000, count))
    db.execute("INSERT INTO sources VALUES ('2026-01-01', '2026-06-02', 0)")
    db.execute("INSERT INTO sources VALUES ('2026-06-03', '2026-06-03', 1)")
    db.execute("INSERT INTO partial_coverage VALUES ('2026-06-03', '2026-06-03T16:00:00+00:00')")
    db.execute("INSERT INTO timed_counts VALUES (?, ?, 1, 2, 1)",
               (date(2026, 6, 3).toordinal(), 11 * 3600 * 1_000_000))
    db.execute("INSERT INTO timed_counts VALUES (?, ?, 3, 4, 1)",
               (date(2026, 6, 3).toordinal(), 12 * 3600 * 1_000_000))
    early = datetime(2026, 6, 3, 20, 59, tzinfo=timezone.utc)
    ready = datetime(2026, 6, 3, 21, 0, tzinfo=timezone.utc)
    assert analyze_local_period(db, date(2026, 6, 3), 3, partial=True, now=early)["estado"] == "aguardando_passagens"
    result = analyze_local_period(db, date(2026, 6, 3), 3, partial=True, now=ready)
    cached = DailyCounts(db, date(2026, 6, 3))
    sources = read_temporal_sources(db)
    assert analyze_local_period(db, date(2026, 6, 3), 3, partial=True, now=ready,
                                daily_counts=cached, sources=sources) == result
    for days in (1, 3, 7, 15, 30):
        assert analyze_local_period(db, date(2026, 6, 2), days, daily_counts=cached,
                                    sources=sources) == analyze_local_period(db, date(2026, 6, 2), days)
    assert result["estado"] == "disponivel"
    assert result["corte_us"] == 12 * 3600 * 1_000_000
    assert result["anos_excluidos"][2019] == "cobertura_incompleta"
    cell = next(cell for cell in result["celulas"] if (cell["q"], cell["r"]) == (1, 2))
    assert cell["historico"] == [106] * 9
    assert cell["atual"] == 1
    assert analyze_local_period(db, date(2026, 6, 4), 3, partial=True,
                                now=ready + timedelta(days=1))["estado"] == "aguardando_passagens"
    db.execute("DELETE FROM timed_counts WHERE local_day = ? AND time_us >= ?",
               (date(2026, 6, 3).toordinal(), 12 * 3600 * 1_000_000))
    assert analyze_local_period(db, date(2026, 6, 3), 3, partial=True, now=ready)["estado"] == "aguardando_passagens"
    db.execute("INSERT INTO timed_counts VALUES (?, ?, 3, 4, 1)",
               (date(2026, 6, 3).toordinal(), 12 * 3600 * 1_000_000))
    db.execute("DELETE FROM partial_coverage")
    assert analyze_local_period(db, date(2026, 6, 3), 3, partial=True, now=ready)["estado"] == "cobertura_incompleta"
    db.close()


def test_areas_require_three_edge_connected_anomalies():
    def cell(q, r, current):
        return {"q": q, "r": r, "atual": current, "mediana": 2, "veredito": "atipico"}
    cells = [cell(0, 0, 10), cell(1, 0, 9), cell(2, 0, 8),
             cell(10, 0, 7), cell(11, 0, 7), cell(20, 0, 6)]
    areas = anomaly_areas(cells)
    assert len(areas) == 1
    assert areas[0]["celulas"] == [[0, 0], [1, 0], [2, 0]]
    assert areas[0]["atual"] == 27 and areas[0]["excesso"] == 21


def test_territory_products_use_foci_not_intersecting_cell_centers():
    left = box(-100000, -100000, 0, 100000)
    right = box(0, -100000, 200000, 100000)
    layers = {}
    catalog = {}
    for kind, entries in {
        "estados": [("AM", left), ("PA", right)],
        "municipios": [("1", left), ("2", right)],
        "ucs": [("u", left)],
        "tis": [("t", right)],
    }.items():
        layers[kind] = gpd.GeoDataFrame(
            {"area_id": [identifier for identifier, _ in entries],
             "geometry": [geometry for _, geometry in entries]}, crs="EPSG:5880")
        catalog[kind] = [{"id": identifier, "nome": identifier, "uf": "AM"}
                         for identifier, _ in entries]
    cells = []
    counts = {}
    for q, current in enumerate((4, 5, 6)):
        cells.append({"q": q, "r": 0, **classify_local(current, [0] * 10, 1),
                      "historico": [0] * 10})
        for territory in (AMAZONIA_ID, "estados:AM", "municipios:1", "ucs:u"):
            counts[(date(2026, 6, 2).toordinal(), 12 * 3600 * 1_000_000, q, 0, territory)] = current
    payload = {"estado": "disponivel", "periodo_inicio": "2026-06-02",
               "periodo_fim": "2026-06-02", "corte_us": None,
               "anos_validos": list(range(2016, 2026)), "celulas": cells,
               "areas": [{"id": 1, "celulas": [[0, 0], [1, 0], [2, 0]],
                          "numero_celulas": 3, "atual": 15, "excesso": 15,
                          "municipios": [], "persistencia": {},
                          "geometria": {"type": "Polygon", "coordinates": []}}]}
    cell_output, territory_output = build_products(
        payload, counts, layers, catalog, "completo", 1, datetime.now(timezone.utc))
    territories = {item["id"]: item for item in territory_output["territorios"]}
    assert cell_output["versao"] == territory_output["versao"] == 2
    assert cell_output["areas"] == payload["areas"]
    assert len(cell_output["celulas"]) == 3
    assert territories[AMAZONIA_ID]["anomalias"] == 3
    assert territories[AMAZONIA_ID]["areas"] == 1
    assert territories[AMAZONIA_ID]["celulas_em_anomalia"] == ["2_0", "1_0", "0_0"]
    assert territories["municipios:1"]["anomalias"] == 3
    assert territories["municipios:2"]["analisados"] >= 1
    assert territories["municipios:2"]["anomalias"] == 0
    assert all("municipios:2" not in [item["id"] for item in cell["territorios"]]
               for cell in cell_output["celulas"])
    counts[(date(2026, 6, 2).toordinal(), 12 * 3600 * 1_000_000, 2, 0, "municipios:1")] -= 1
    with_gap, _ = build_products(payload, counts, layers, catalog, "completo", 1, datetime.now(timezone.utc))
    assert next(cell for cell in with_gap["celulas"] if cell["id"] == "2_0")["focos_sem_municipio"] == 1
    counts[(date(2026, 6, 2).toordinal(), 12 * 3600 * 1_000_000, 0, 0, AMAZONIA_ID)] -= 1
    with pytest.raises(SourceMismatchError):
        build_products(payload, counts, layers, catalog, "completo", 1, datetime.now(timezone.utc))


@pytest.mark.parametrize("state", ["aguardando_passagens", "cobertura_incompleta", "fontes_divergentes"])
def test_territory_products_preserve_unavailable_state(state):
    payload = {"estado": state, "periodo_fim": "2026-06-03"}
    cells, territories = build_products(payload, {}, {}, {}, "parcial", 7, datetime.now(timezone.utc))
    assert cells["estado"] == territories["estado"] == state
    assert cells["celulas"] is None and territories["territorios"] is None
    assert cells["areas"] is None


def test_original_foci_checked_by_acquisition_not_only_cell_total():
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE timed_counts (local_day INTEGER, time_us INTEGER, q INTEGER, r INTEGER, count INTEGER)")
    day = date(2026, 6, 2).toordinal()
    db.execute("INSERT INTO timed_counts VALUES (?, 1, 0, 0, 2)", (day,))
    daily = DailyCounts(db, date(2026, 6, 3))
    payload = {"periodo_inicio": "2026-06-02", "periodo_fim": "2026-06-02", "corte_us": None}
    verify_original_counts(daily, {(day, 1, 0, 0, AMAZONIA_ID): 2}, payload)
    with pytest.raises(SourceMismatchError):
        verify_original_counts(daily, {(day, 2, 0, 0, AMAZONIA_ID): 2}, payload)
    db.close()


@pytest.mark.parametrize("days", [1, 3, 7, 15, 30])
def test_daily_series_has_30_points_and_matches_latest_cell_analysis(days):
    end = date(2026, 6, 5)
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE timed_counts (local_day INTEGER, time_us INTEGER, q INTEGER, r INTEGER, count INTEGER)")
    for year in range(2016, 2026):
        db.execute("INSERT INTO timed_counts VALUES (?, ?, -1, 2, 1)",
                   (date(year, 6, 5).toordinal(), 12 * 3600 * 1_000_000))
    db.execute("INSERT INTO timed_counts VALUES (?, ?, -1, 2, 5)",
               (end.toordinal(), 12 * 3600 * 1_000_000))
    daily = DailyCounts(db, end)
    sources = [{"start": f"{year}-01-01", "end": f"{year}-12-31",
                "partial": False, "through": None} for year in range(2016, 2026)]
    sources.extend([
        {"start": "2026-01-01", "end": "2026-06-05", "partial": False, "through": None},
        {"start": "2026-06-06", "end": "2026-06-06", "partial": True,
         "through": "2026-06-06T03:00:00+00:00"},
    ])

    series = build_daily_series(daily, sources, ["-1_2"], end, days, datetime.now(timezone.utc))
    latest = analyze_local_period(db, end, days, daily_counts=daily, sources=sources)
    latest_cell = next(cell for cell in latest["celulas"] if (cell["q"], cell["r"]) == (-1, 2))
    assert series["estado"] == "disponivel"
    assert len(series["datas"]) == 30
    assert len(series["celulas"]["-1_2"]["atual"]) == 30
    assert series["datas"][-1] == latest["periodo_fim"]
    assert series["celulas"]["-1_2"]["atual"][-1] == latest_cell["atual"] == 5
    assert series["celulas"]["-1_2"]["limite"][-1] == anomaly_limit(latest_cell["historico"], days)
    assert series["celulas"]["-1_2"]["atual"][:-1] == [0] * 29
    assert series["celulas"]["-1_2"]["limite"][:-1] == [
        anomaly_limit([0] * 10, days)
    ] * 29
    db.close()


def test_daily_series_uses_null_limit_for_insufficient_historical_coverage():
    end = date(2026, 6, 5)
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE timed_counts (local_day INTEGER, time_us INTEGER, q INTEGER, r INTEGER, count INTEGER)")
    daily = DailyCounts(db, end)
    sources = [{"start": f"{year}-01-01", "end": f"{year}-12-31",
                "partial": False, "through": None} for year in range(2019, 2027)]
    series = build_daily_series(daily, sources, ["-1_2"], end, 7, datetime.now(timezone.utc))
    assert series["estado"] == "disponivel"
    assert series["celulas"]["-1_2"]["atual"] == [0] * 30
    assert series["celulas"]["-1_2"]["limite"] == [None] * 30
    db.close()


def test_daily_series_reports_missing_current_coverage_instead_of_zeroes():
    end = date(2026, 6, 5)
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE timed_counts (local_day INTEGER, time_us INTEGER, q INTEGER, r INTEGER, count INTEGER)")
    daily = DailyCounts(db, end)
    sources = [{"start": "2026-01-01", "end": "2026-06-05",
                "partial": False, "through": None}]
    series = build_daily_series(daily, sources, ["-1_2"], end, 30, datetime.now(timezone.utc))
    assert series["estado"] == "cobertura_incompleta"
    assert series["datas"] is None and series["celulas"] is None
    db.close()


def test_export_marks_revised_source_unavailable_without_false_zero(tmp_path):
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE metadata (key TEXT, value TEXT);
        INSERT INTO metadata VALUES ('schema_version', '3'), ('assignment', 'direct');
        CREATE TABLE sources (start TEXT, end TEXT, name TEXT, sha256 TEXT, partial INTEGER);
        INSERT INTO sources VALUES ('2026-01-01', '2026-12-31', 'original.csv', 'different', 0);
        CREATE TABLE partial_coverage (source_start TEXT, through_utc TEXT);
        CREATE TABLE timed_counts (local_day INTEGER, time_us INTEGER, q INTEGER, r INTEGER, count INTEGER);
    """)
    sources = tmp_path / "sources"
    sources.mkdir()
    (sources / "original.csv").write_text("revised", encoding="utf-8")
    export_products(db, None, {}, {}, datetime(2026, 6, 3, 18, tzinfo=timezone.utc),
                    tmp_path / "products", sources)
    complete = json.loads((tmp_path / "products" / "anomalia_territorios_completo_7d.json").read_text(encoding="utf-8"))
    partial = json.loads((tmp_path / "products" / "anomalia_celulas_parcial_7d.json").read_text(encoding="utf-8"))
    assert complete["estado"] == "fontes_indisponiveis"
    assert "mudou" in complete["motivo"] and complete["territorios"] is None
    assert partial["estado"] == "aguardando_passagens" and partial["celulas"] is None
    db.close()


@pytest.mark.parametrize(("dq", "dr"), [(1, 0), (1, -1), (0, -1), (-1, 0), (-1, 1), (0, 1)])
def test_all_hexagon_side_neighbors_form_one_outline(dq, dr):
    cells = [
        {"q": step * dq, "r": step * dr, "veredito": "atipico_recorde", "atual": 10, "mediana": 1}
        for step in range(3)
    ]
    area = anomaly_areas(cells)
    assert len(area) == 1
    assert area[0]["geometria"]["type"] == "Polygon"


def test_area_persistence_counts_cells_in_each_larger_window():
    area = {"celulas": [[0, 0], [1, 0], [2, 0]]}
    products = {
        1: {"estado": "disponivel", "celulas": [], "areas": [area]},
        3: {"estado": "disponivel", "celulas": [
            {"q": 0, "r": 0, "veredito": "atipico_recorde"},
            {"q": 1, "r": 0, "veredito": "normal"},
            {"q": 2, "r": 0, "veredito": "atipico"},
            {"q": 3, "r": 0, "veredito": "atipico"},
        ], "areas": []},
        7: {"estado": "cobertura_incompleta", "celulas": [], "areas": []},
    }
    add_persistence(products)
    assert area["persistencia"] == {"3": 2, "7": None}


def test_product_export_attaches_cell_groups_with_persistence_per_mode():
    def cell(q, verdict="atipico"):
        return {"q": q, "r": 0, "veredito": verdict, "atual": 10, "mediana": 1}

    analyses = {
        ("completo", 1): {"estado": "disponivel", "celulas": [cell(0), cell(1), cell(2), cell(5)]},
        ("completo", 3): {"estado": "disponivel", "celulas": [cell(0), cell(1), cell(2, "normal")]},
        ("parcial", 1): {"estado": "aguardando_passagens", "celulas": []},
        ("parcial", 3): {"estado": "disponivel", "celulas": [cell(0), cell(1), cell(2)]},
    }
    attach_areas(analyses)
    [area] = analyses[("completo", 1)]["areas"]
    assert sorted(area["celulas"]) == [[0, 0], [1, 0], [2, 0]] and area["atual"] == 30 and area["excesso"] == 27
    assert area["persistencia"] == {"3": 2}
    assert analyses[("completo", 3)]["areas"] == []
    assert analyses[("parcial", 1)]["areas"] == []
    assert analyses[("parcial", 3)]["areas"][0]["persistencia"] == {}


def test_area_includes_intersecting_municipalities():
    municipalities = gpd.GeoDataFrame(
        {"name_muni": ["Dentro", "Distante"], "abbrev_state": ["AM", "PA"]},
        geometry=[box(-1000, -1000, 1000, 1000), box(1e6, 1e6, 1e6 + 1000, 1e6 + 1000)],
        crs="EPSG:5880",
    )
    cells = [
        {"q": q, "r": 0, "veredito": "atipico", "atual": 10, "mediana": 1}
        for q in range(3)
    ]
    assert anomaly_areas(cells, municipalities)[0]["municipios"] == [{"nome": "Dentro", "uf": "AM"}]


def test_territory_membership_uses_original_points_not_hexagon_intersection(tmp_path):
    x_values, y_values = centers([(-29, 257)], 25000)
    x, y = float(x_values[0]), float(y_values[0])
    boundary = box(x - 100000, y - 100000, x + 100000, y + 100000)
    left = box(x - 20000, y - 20000, x, y + 20000)
    right = box(x, y - 20000, x + 20000, y + 20000)
    assert cell_polygon((-29, 257), 25000).intersection(right).area > 0
    layers = {
        "estados": gpd.GeoDataFrame({"area_id": ["AM", "PA"]},
                                   geometry=[boundary, left], crs="EPSG:5880"),
        "municipios": gpd.GeoDataFrame({"area_id": ["esquerda", "direita"]},
                                      geometry=[left, right], crs="EPSG:5880"),
        "ucs": gpd.GeoDataFrame({"area_id": ["uc"]}, geometry=[left], crs="EPSG:5880"),
        "tis": gpd.GeoDataFrame({"area_id": ["ti"]}, geometry=[right], crs="EPSG:5880"),
    }
    lon, lat = Transformer.from_crs("EPSG:5880", "EPSG:4326", always_xy=True).transform(x - 5000, y)
    source = tmp_path / "focos_diario_br_20260603.csv"
    pd.DataFrame([
        ("2026-06-03 14:00:00", "NOAA-20", lat, lon),
        ("2026-06-03 15:00:00", "NOAA-20", lat, lon),
        ("2026-06-03 15:00:00", "NOAA-21", lat, lon),
        ("2026-06-03 13:59:00", "NOAA-20", lat, lon),
    ], columns=["data_hora_gmt", "satelite", "lat", "lon"]).to_csv(source, index=False)
    item = CsvInput(source, date(2026, 6, 3), date(2026, 6, 3))
    memberships, stats = aggregate_territorial_foci(
        [item], {2026: (date(2026, 6, 3), date(2026, 6, 3))}, boundary, layers, chunk_size=2,
    )
    totals = {}
    for (day, timestamp, q, r, territory), count in memberships.items():
        assert day == date(2026, 6, 3).toordinal()
        assert timestamp in (10 * 3600 * 1_000_000, 11 * 3600 * 1_000_000)
        assert (q, r) == (-29, 257)
        totals[territory] = totals.get(territory, 0) + count
    assert totals == {
        AMAZONIA_ID: 2, "estados:AM": 2, "estados:PA": 2,
        "municipios:esquerda": 2, "ucs:uc": 2,
    }
    assert stats["records_inside_territory"] == 2


def test_municipal_assignment_resolves_overlap_and_boundary_without_filling_gaps():
    municipalities = gpd.GeoDataFrame(
        {"area_id": ["20", "10", "05"]},
        geometry=[box(0, 0, 2, 2), box(1, 0, 3, 2), box(3, 0, 4, 2)],
        crs="EPSG:5880",
    )
    points = shapely.points([1.5, 3, 1, 6], [1, 1, 1, 1])
    for frame in (municipalities, municipalities.iloc[::-1].reset_index(drop=True)):
        point_indices, territory_indices = municipal_matches(frame, points)
        assignments = {int(point): frame.iloc[territory]["area_id"]
                       for point, territory in zip(point_indices, territory_indices)}
        assert assignments == {0: "10", 1: "05", 2: "20"}


def test_territorial_counts_assign_overlapping_municipalities_once(tmp_path):
    x_values, y_values = centers([(-29, 257)], 25000)
    x, y = float(x_values[0]), float(y_values[0])
    boundary = box(x - 100000, y - 100000, x + 100000, y + 100000)
    layers = {
        "estados": gpd.GeoDataFrame({"area_id": ["AM"]}, geometry=[boundary], crs="EPSG:5880"),
        "municipios": gpd.GeoDataFrame(
            {"area_id": ["20", "10"]},
            geometry=[box(x - 20000, y - 10000, x + 10000, y + 10000),
                      box(x - 10000, y - 10000, x + 20000, y + 10000)], crs="EPSG:5880"),
        "ucs": gpd.GeoDataFrame({"area_id": ["uc"]}, geometry=[boundary], crs="EPSG:5880"),
        "tis": gpd.GeoDataFrame({"area_id": ["ti"]}, geometry=[boundary], crs="EPSG:5880"),
    }
    transform = Transformer.from_crs("EPSG:5880", "EPSG:4326", always_xy=True)
    coordinates = [transform.transform(x - 5000, y), transform.transform(x + 30000, y)]
    source = tmp_path / "focos_diario_br_20260603.csv"
    pd.DataFrame([
        ("2026-06-03 14:00:00", "NOAA-20", lat, lon)
        for lon, lat in coordinates
    ], columns=["data_hora_gmt", "satelite", "lat", "lon"]).to_csv(source, index=False)
    day = date(2026, 6, 3)
    counts, _ = aggregate_territorial_foci([CsvInput(source, day, day)],
                                           {2026: (day, day)}, boundary, layers)
    totals = Counter()
    for (*_, identifier), amount in counts.items():
        totals[identifier] += amount
    assert totals[AMAZONIA_ID] == totals["ucs:uc"] == totals["tis:ti"] == 2
    assert totals["municipios:10"] == 1
    assert totals["municipios:20"] == 0


def test_territory_membership_rejects_missing_layers():
    with pytest.raises(ValueError, match="Camada territorial ausente"):
        aggregate_territorial_foci([], {}, box(0, 0, 1, 1), {})


def test_timestamp_import_and_replacement_are_transactional(tmp_path):
    source = tmp_path / "focos_diario_br_20260603.csv"
    columns = ["data_hora_gmt", "satelite", "lat", "lon"]
    pd.DataFrame([
        ("2026-06-03 15:00:00", "NOAA-20", -5.0, -60.0),
        ("2026-06-03 16:00:00", "NOAA-20", -5.0, -60.0),
        ("2026-06-03 16:10:00", "GOES-19", -5.0, -60.0),
    ], columns=columns).to_csv(source, index=False)
    x, y = Transformer.from_crs("EPSG:4326", "EPSG:5880", always_xy=True).transform(-60, -5)
    boundary = box(x - 10000, y - 10000, x + 10000, y + 10000)
    item = CsvInput(source, date(2026, 6, 3), date(2026, 6, 3))
    db = open_database(tmp_path / "temporal.sqlite", boundary)
    import_inputs(db, [item], boundary, partial=True)
    assert db.execute("SELECT time_us FROM timed_counts ORDER BY time_us").fetchall() == [
        (11 * 3600 * 1_000_000,), (12 * 3600 * 1_000_000,),
    ]
    assert db.execute("SELECT through_utc FROM partial_coverage").fetchone()[0].startswith("2026-06-03T16:10")
    pd.DataFrame([("2026-06-03 17:00:00", "NOAA-20", -5.0, -60.0)],
                 columns=columns).to_csv(source, index=False)
    with pytest.raises(ValueError, match="alterada"):
        import_inputs(db, [item], boundary, partial=False)
    assert db.execute("SELECT SUM(count) FROM timed_counts").fetchone()[0] == 2
    import_inputs(db, [item], boundary, replace_daily=True, partial=False)
    assert db.execute("SELECT time_us FROM timed_counts").fetchall() == [(13 * 3600 * 1_000_000,)]
    assert db.execute("SELECT COUNT(*) FROM partial_coverage").fetchone()[0] == 0
    db.close()


def test_timestamp_import_assigns_point_directly_to_large_hexagon(tmp_path):
    to_map = Transformer.from_crs("EPSG:4326", "EPSG:5880", always_xy=True)
    to_lonlat = Transformer.from_crs("EPSG:5880", "EPSG:4326", always_xy=True)
    origin_x, origin_y = to_map.transform(-60, -5)
    point = None
    for dx in range(-25000, 25001, 500):
        x, y = origin_x + dx, origin_y
        fine = tuple(int(v[0]) for v in hex_coordinates([x], [y]))
        direct = tuple(int(v[0]) for v in hex_coordinates([x], [y], 25000))
        if coarse_cell(*fine, 25000) != direct:
            point = (x, y, direct)
            break
    assert point is not None
    x, y, expected = point
    lon, lat = to_lonlat.transform(x, y)
    source = tmp_path / "focos_diario_br_20260603.csv"
    pd.DataFrame([("2026-06-03 15:00:00", "NOAA-20", lat, lon)],
                 columns=["data_hora_gmt", "satelite", "lat", "lon"]).to_csv(source, index=False)
    boundary = box(x - 10000, y - 10000, x + 10000, y + 10000)
    db = open_database(tmp_path / "direct.sqlite", boundary)
    import_inputs(db, [CsvInput(source, date(2026, 6, 3), date(2026, 6, 3))], boundary)
    assert db.execute("SELECT q, r FROM timed_counts").fetchone() == expected
    assert dict(db.execute("SELECT key, value FROM metadata"))["schema_version"] == "3"
    db.close()


def test_download_zipped_source_reads_csv_without_extracting_paths(tmp_path, monkeypatch):
    archive = BytesIO()
    with ZipFile(archive, "w") as zipped:
        zipped.writestr("../outside.csv", "coluna\nvalor\n")
    archive.seek(0)
    class Headers:
        def get_content_type(self):
            return "application/zip"
    archive.headers = Headers()
    monkeypatch.setattr(updater, "urlopen", lambda *args, **kwargs: archive)
    target = tmp_path / "source.csv"
    updater.download_source("https://example.test/annual.zip", target, zipped=True)
    assert target.read_text() == "coluna\nvalor\n"
    assert not (tmp_path.parent / "outside.csv").exists()


def test_annual_inpe_header_identifies_passage_time():
    assert resolve_csv_columns(["latitude", "longitude", "data_pas", "satelite"])["datetime"] == "data_pas"


def test_sync_bootstraps_annual_and_replaces_partial_daily(tmp_path, monkeypatch):
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE sources (start TEXT PRIMARY KEY, end TEXT, partial INTEGER)")
    monkeypatch.setattr(updater, "FIRST_YEAR", 2025)
    downloads = []

    def download_source(url, path, zipped=False):
        downloads.append(url)
        path.write_text("csv")

    def download_daily(day, directory):
        (directory / f"focos_diario_br_{day:%Y%m%d}.csv").write_text("csv")

    def import_inputs(db, items, boundary, replace_daily=False, partial=False):
        item = items[0]
        db.execute("INSERT OR REPLACE INTO sources VALUES (?, ?, ?)", (
            item.coverage_start_utc.isoformat(), item.coverage_end_utc.isoformat(), int(partial),
        ))

    monkeypatch.setattr(updater, "download_source", download_source)
    monkeypatch.setattr(updater, "download_daily", download_daily)
    monkeypatch.setattr(updater, "import_inputs", import_inputs)
    sources_dir = tmp_path / "recent-sources"
    updater.sync(db, None, datetime(2026, 1, 1, 20, tzinfo=timezone.utc), sources_dir)
    assert (sources_dir / "bdqueimadas_2025-01-01_2025-12-31.csv").read_text() == "csv"
    assert (sources_dir / "focos_diario_br_20260101.csv").read_text() == "csv"
    assert downloads == [updater.ANNUAL_URL + "focos_br_todos-sats_2025.zip"]
    assert db.execute("SELECT partial FROM sources WHERE start = '2026-01-01'").fetchone() == (1,)
    updater.sync(db, None, datetime(2026, 1, 2, 20, tzinfo=timezone.utc))
    assert len(downloads) == 1
    assert db.execute("SELECT partial FROM sources WHERE start = '2026-01-01'").fetchone() == (0,)
    assert db.execute("SELECT partial FROM sources WHERE start = '2026-01-02'").fetchone() == (1,)
    db.close()


def test_joint_bootstrap_excludes_current_partial_day_from_daily_database(monkeypatch):
    temporal = sqlite3.connect(":memory:")
    daily = sqlite3.connect(":memory:")
    temporal.execute("CREATE TABLE sources (start TEXT PRIMARY KEY, end TEXT, partial INTEGER)")
    daily.execute("CREATE TABLE sources (start TEXT PRIMARY KEY, end TEXT)")
    monkeypatch.setattr(updater, "FIRST_YEAR", 2026)
    monkeypatch.setattr(updater, "download_daily",
                        lambda day, directory: (directory / f"focos_diario_br_{day:%Y%m%d}.csv").write_text("csv"))
    def import_temporal(db, inputs, boundary, replace_daily=False, partial=False):
        item = inputs[0]
        db.execute("INSERT INTO sources VALUES (?, ?, ?)",
                   (item.coverage_start_utc.isoformat(), item.coverage_end_utc.isoformat(), int(partial)))
    def import_daily(db, inputs, boundary, replace_daily=False):
        item = inputs[0]
        db.execute("INSERT INTO sources VALUES (?, ?)",
                   (item.coverage_start_utc.isoformat(), item.coverage_end_utc.isoformat()))
    monkeypatch.setattr(updater, "import_inputs", import_temporal)
    monkeypatch.setattr(updater, "import_daily_inputs", import_daily)
    updater.sync(temporal, None, datetime(2026, 1, 2, 20, tzinfo=timezone.utc), daily_db=daily)
    assert temporal.execute("SELECT start, partial FROM sources ORDER BY start").fetchall() == [
        ("2026-01-01", 0), ("2026-01-02", 1)]
    assert daily.execute("SELECT start FROM sources").fetchall() == [("2026-01-01",)]
    with pytest.raises(ValueError, match="bases novas"):
        updater.sync(temporal, None, datetime(2026, 1, 2, 20, tzinfo=timezone.utc), daily_db=daily)
    temporal.close()
    daily.close()


def test_sync_tolerates_missing_today_but_not_older_daily(monkeypatch):
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE sources (start TEXT PRIMARY KEY, end TEXT, partial INTEGER)")
    monkeypatch.setattr(updater, "FIRST_YEAR", 2026)

    def missing_daily(day, directory):
        raise HTTPError(str(day), 404, "not found", None, None)

    monkeypatch.setattr(updater, "download_daily", missing_daily)
    updater.sync(db, None, datetime(2026, 1, 1, 20, tzinfo=timezone.utc))
    with pytest.raises(HTTPError):
        updater.sync(db, None, datetime(2026, 1, 2, 20, tzinfo=timezone.utc))
    db.close()


def test_sync_falls_back_to_zipped_monthly_source(monkeypatch):
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE sources (start TEXT PRIMARY KEY, end TEXT, partial INTEGER)")
    monkeypatch.setattr(updater, "FIRST_YEAR", 2023)
    downloads = []

    def download_source(url, path, zipped=False):
        downloads.append((url, zipped))
        if not zipped:
            raise HTTPError(url, 404, "not found", None, None)
        path.write_text("csv")

    def import_inputs(db, items, boundary, **kwargs):
        item = items[0]
        db.execute("INSERT INTO sources VALUES (?, ?, 0)", (
            item.coverage_start_utc.isoformat(), item.coverage_end_utc.isoformat(),
        ))

    def missing_daily(day, directory):
        raise HTTPError(str(day), 404, "not found", None, None)

    monkeypatch.setattr(updater, "download_source", download_source)
    monkeypatch.setattr(updater, "download_daily", missing_daily)
    monkeypatch.setattr(updater, "import_inputs", import_inputs)
    updater.sync(db, None, datetime(2023, 2, 1, 20, tzinfo=timezone.utc))
    assert downloads == [
        (updater.MONTHLY_URL + "focos_mensal_br_202301.csv", False),
        (updater.MONTHLY_URL + "focos_mensal_br_202301.zip", True),
    ]
    assert db.execute("SELECT start, end FROM sources").fetchone() == ("2023-01-01", "2023-01-31")
    db.close()
