import datetime as dt
import gzip
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path

import numpy as np
import pytest
from netCDF4 import Dataset, date2num

from scripts.process_cams import build
from scripts.update_cams_hourly import advance_hourly
from src.cams_metrics import PM25_ADJUSTMENT, adjust_pm25


def create_inputs(root, start, cycles, smoke_by_cycle=None, missing=False, precision="f4", hours=24):
    variables = ("pm2p5", "omaod550", "bcaod550")
    for name in variables:
        folder = root / name
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / "data.nc"
        with Dataset(path, "w") as ds:
            for dimension, size in (("forecast_period", hours), ("forecast_reference_time", cycles),
                                    ("latitude", 201), ("longitude", 175)):
                ds.createDimension(dimension, size)
            periods = ds.createVariable("forecast_period", "i4", ("forecast_period",))
            periods.units = "hours"
            periods[:] = np.arange(hours)
            ref = ds.createVariable("forecast_reference_time", "f8", ("forecast_reference_time",))
            ref.units = "hours since 2026-01-01 00:00:00"
            dates = [start + dt.timedelta(days=i) for i in range(cycles)]
            ref[:] = date2num(dates, ref.units)
            valid = ds.createVariable("valid_time", "f8", ("forecast_reference_time", "forecast_period"))
            valid.units = ref.units
            valid[:] = np.asarray(ref[:])[:, None] + np.arange(hours)[None, :]
            ds.createVariable("latitude", "f4", ("latitude",))[:] = 20.0 - np.arange(201) * 0.4
            ds.createVariable("longitude", "f4", ("longitude",))[:] = -94.8 + np.arange(175) * 0.4
            field = ds.createVariable(name, precision, ("forecast_period", "forecast_reference_time",
                                                        "latitude", "longitude"), fill_value=-9999)
            field.units = "kg m**-3" if name == "pm2p5" else "~"
            for cycle in range(cycles):
                smoke = smoke_by_cycle[cycle] if smoke_by_cycle else 0.1
                value = 10e-9 if name == "pm2p5" else smoke / 2
                field[:, cycle, :, :] = value
            if missing and name == "omaod550":
                field[5, 1, 0, 0] = -9999


def load_product(output, index, key):
    return json.loads((output / index["products"][key]).read_text(encoding="utf-8"))


def test_rejects_all_future_cycles(tmp_path):
    inputs = tmp_path / "input"
    create_inputs(inputs, dt.datetime(2026, 1, 2), 1)
    with pytest.raises(ValueError, match="Nenhum ciclo CAMS disponível"):
        build(inputs, tmp_path / "output", as_of=dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc))


def test_daily_products_windows_and_missing_cells(tmp_path):
    inputs = tmp_path / "input"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 4, [0.2, 0.1, 0.2, 0.2], missing=True)
    output = tmp_path / "output"
    index = build(inputs, output)
    pm25 = load_product(output, index, "pm25")
    smoke = load_product(output, index, "smoke")
    assert index["last_complete_day"] == "2026-01-03"
    assert len(pm25["grid"]["latitudes"]) == 201 and len(pm25["grid"]["longitudes"]) == 175
    assert [day["date"] for day in pm25["days"]] == ["2026-01-01", "2026-01-02", "2026-01-03"]
    assert pm25["days"][0]["values"][1] == pytest.approx(19.53)
    assert smoke["threshold_aod"] == 0.15
    window = smoke["windows"][0]
    assert window["days"] == 3 and window["start"] == "2026-01-01" and window["end"] == "2026-01-03"
    assert window["available_days"][0] == 2 and window["frequency_percent"][0] is None
    assert window["available_days"][1] == 3
    assert window["frequency_percent"][1] == pytest.approx(66.7, abs=0.05)
    assert all(value is None for value in smoke["windows"][1]["frequency_percent"])
    for name in index["products"].values():
        text = (output / name).read_text(encoding="utf-8")
        assert "NaN" not in text and "Infinity" not in text
    assert all(0 <= value <= 100 for value in window["frequency_percent"] if value is not None)
    assert all(value >= 0 for day in pm25["days"] for value in day["values"] if value is not None)


def test_incremental_merges_partial_day_and_is_idempotent(tmp_path):
    first, second, output = tmp_path / "first", tmp_path / "second", tmp_path / "output"
    create_inputs(first, dt.datetime(2026, 1, 1), 2)
    create_inputs(second, dt.datetime(2026, 1, 2), 2)
    first_index = build(first, output)
    assert first_index["last_complete_day"] == "2026-01-01"
    index = build(second, output)
    assert index["last_complete_day"] == "2026-01-02"
    assert [day["date"] for day in load_product(output, index, "pm25")["days"]] == ["2026-01-01", "2026-01-02"]
    date_file = next(name for name in index["hourly_files"] if "2026-01-02" in name)
    history = json.loads(gzip.decompress((output / date_file).read_bytes()))
    assert len(history["frames"]) == 24
    assert len({frame["time_utc"] for frame in history["frames"]}) == 24
    assert build(second, output) == index


def test_instant_product_excludes_future_forecasts_and_incomplete_day(tmp_path):
    inputs, output = tmp_path / "input", tmp_path / "output"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 3)
    with Dataset(inputs / "pm2p5" / "data.nc", "a") as ds:
        ds.variables["pm2p5"][18, 1, 0, 0] = -9999
    as_of = dt.datetime(2026, 1, 2, 18, 30, tzinfo=dt.timezone.utc)
    index = build(inputs, output, as_of=as_of)
    instant = load_product(output, index, "instant")
    assert instant["time_utc"] == "2026-01-02T18:00:00Z"
    assert instant["cycle_utc"] == "2026-01-02T00:00:00Z"
    assert instant["values"][0] is None
    assert instant["values"][1] == pytest.approx(19.53)
    hourly = load_product(output, index, "hourly_pm25")
    assert hourly["version"] == 2 and len(hourly["frames"]) == 29
    assert hourly["frames"][0]["time_utc"] == "2026-01-01T19:00:00Z"
    assert hourly["frames"][23]["time_utc"] == instant["time_utc"]
    assert hourly["frames"][23]["values"][0] is None
    assert hourly["frames"][-1]["time_utc"] == "2026-01-02T23:00:00Z"
    assert all(frame["cycle_utc"] <= instant["time_utc"] for frame in hourly["frames"])
    assert index["last_complete_day"] == "2026-01-01"
    assert [day["date"] for day in load_product(output, index, "pm25")["days"]] == ["2026-01-01"]
    assert build(inputs, output, as_of=as_of) == index


def test_adjustment_preserves_raw_history_and_applies_to_all_pm25_products(tmp_path):
    inputs, output = tmp_path / "input", tmp_path / "output"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 3)
    with Dataset(inputs / "pm2p5" / "data.nc", "a") as ds:
        ds.variables["pm2p5"][:, :, 0, 0] = 0
        ds.variables["pm2p5"][:, :, 0, 1] = -9999
    as_of = dt.datetime(2026, 1, 2, 18, 30, tzinfo=dt.timezone.utc)
    index = build(inputs, output, as_of=as_of)
    assert index["pm25_adjustment"] == PM25_ADJUSTMENT
    for product, values in (
        ("pm25", load_product(output, index, "pm25")["days"][-1]["values"]),
        ("instant", load_product(output, index, "instant")["values"]),
        ("hourly_pm25", load_product(output, index, "hourly_pm25")["frames"][-1]["values"]),
    ):
        assert load_product(output, index, product)["adjustment"] == PM25_ADJUSTMENT
        assert values[:3] == [3.09, None, 19.53]
    raw = json.loads(gzip.decompress((output / index["hourly_files"][0]).read_bytes()))
    assert raw["frames"][0]["values"][0] == 0
    assert raw["frames"][0]["values"][1] is None
    assert raw["frames"][0]["values"][2] == pytest.approx(10)
    assert np.isnan(adjust_pm25(np.array([np.nan]))[0])
    assert adjust_pm25(np.array([-10.0]))[0] == 0
    assert build(inputs, output, as_of=as_of) == index

    index.pop("pm25_adjustment")
    (output / "indice.json").write_text(json.dumps(index), encoding="utf-8")
    with pytest.raises(ValueError, match="processamento CAMS completo"):
        advance_hourly(output, as_of)
    migrated = build(inputs, output, as_of=as_of)
    assert load_product(output, migrated, "instant")["values"][:3] == [3.09, None, 19.53]


def test_hourly_update_reuses_forecasts_without_recalculating_daily_products(tmp_path):
    inputs, output = tmp_path / "input", tmp_path / "output"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 3)
    initial = build(inputs, output, as_of=dt.datetime(2026, 1, 2, 18, 30, tzinfo=dt.timezone.utc))
    as_of = dt.datetime(2026, 1, 2, 20, 15, tzinfo=dt.timezone.utc)
    assert advance_hourly(output, as_of)
    updated = json.loads((output / "indice.json").read_text(encoding="utf-8"))
    assert updated["products"]["pm25"] == initial["products"]["pm25"]
    assert updated["products"]["smoke"] == initial["products"]["smoke"]
    assert updated["hourly_files"] == initial["hourly_files"]
    assert updated["last_complete_day"] == initial["last_complete_day"]
    assert load_product(output, updated, "instant")["time_utc"] == "2026-01-02T20:00:00Z"
    hourly = load_product(output, updated, "hourly_pm25")["frames"]
    assert len(hourly) == 27 and hourly[23]["time_utc"] == "2026-01-02T20:00:00Z"
    assert hourly[-1]["time_utc"] == "2026-01-02T23:00:00Z"
    assert not advance_hourly(output, as_of)
    assert not advance_hourly(output, dt.datetime(2026, 1, 7, tzinfo=dt.timezone.utc))
    assert json.loads((output / "indice.json").read_text(encoding="utf-8")) == updated
    rebuilt = build(inputs, output, as_of=as_of)
    assert load_product(output, rebuilt, "instant")["time_utc"] == "2026-01-02T20:00:00Z"
    assert rebuilt["products"]["pm25"] == initial["products"]["pm25"]


def test_extended_forecast_fills_future_without_using_later_cycles(tmp_path):
    inputs, output = tmp_path / "input", tmp_path / "output"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 3, hours=48)
    as_of = dt.datetime(2026, 1, 2, 18, 30, tzinfo=dt.timezone.utc)
    index = build(inputs, output, as_of=as_of)
    hourly = load_product(output, index, "hourly_pm25")["frames"]
    assert hourly[-1]["time_utc"] == "2026-01-03T17:00:00Z"
    assert all(frame["cycle_utc"] <= "2026-01-02T18:30:00Z" for frame in hourly)
    assert next(frame for frame in hourly if frame["time_utc"] == "2026-01-03T00:00:00Z")["cycle_utc"] == "2026-01-02T00:00:00Z"
    assert load_product(output, index, "instant")["time_utc"] == "2026-01-02T18:00:00Z"
    assert index["last_complete_day"] == "2026-01-01"


def test_day_with_24_forecasts_is_not_complete_before_local_midnight(tmp_path):
    inputs, output = tmp_path / "input", tmp_path / "output"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 3)
    as_of = dt.datetime(2026, 1, 3, 3, 30, tzinfo=dt.timezone.utc)
    index = build(inputs, output, as_of=as_of)
    assert index["last_complete_day"] == "2026-01-01"
    assert load_product(output, index, "instant")["time_utc"] == "2026-01-03T03:00:00Z"


def test_history_index_without_instant_remains_compatible(tmp_path):
    inputs, output = tmp_path / "input", tmp_path / "output"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 3)
    as_of = dt.datetime(2026, 1, 3, 3, 30, tzinfo=dt.timezone.utc)
    index = build(inputs, output, as_of=as_of)
    del index["products"]["instant"]
    (output / "indice.json").write_text(json.dumps(index), encoding="utf-8")
    assert "instant" in build(inputs, output, as_of=as_of)["products"]


def test_download_dates_include_current_utc_cycle():
    from scripts.update_cams_ads import utc_cycle_dates

    now = dt.datetime(2026, 12, 15, 1, tzinfo=dt.timezone.utc)
    assert utc_cycle_dates(3, now) == ("2026-12-13", "2026-12-15")
    with pytest.raises(ValueError, match="pelo menos um ciclo"):
        utc_cycle_dates(0, now)


def test_download_script_runs_outside_repository(tmp_path):
    script = Path(__file__).resolve().parents[1] / "scripts" / "update_cams_ads.py"
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    result = subprocess.run([sys.executable, str(script), "--help"], cwd=tmp_path,
                            env=env, text=True, capture_output=True, check=True)
    assert "--days" in result.stdout


def test_download_strips_whitespace_from_credentials(tmp_path, monkeypatch):
    from scripts import update_cams_ads

    calls = {}

    class Client:
        def __init__(self, **kwargs):
            calls["client"] = kwargs

        def retrieve(self, dataset, request, archive):
            calls["dataset"] = dataset
            calls["request"] = request

    monkeypatch.setenv("CDSAPI_URL", " https://example.invalid/api \n")
    monkeypatch.setenv("CDSAPI_KEY", " test-key\n")
    monkeypatch.setattr(update_cams_ads.cdsapi, "Client", Client)
    update_cams_ads.download(tmp_path / "input", "2026-01-01", "2026-01-03",
                             update_cams_ads.CAMS_AREA)
    assert calls["client"] == {"url": "https://example.invalid/api", "key": "test-key"}
    assert calls["dataset"] == "cams-global-atmospheric-composition-forecasts"
    assert calls["request"]["type"] == "forecast"
    assert calls["request"]["leadtime_hour"] == [str(hour) for hour in range(48)]
    assert "particulate_matter_2.5um" in calls["request"]["variable"]


def test_extract_accepts_combined_netcdf_variables(tmp_path):
    from scripts.update_cams_ads import extract_and_split

    nc = tmp_path / "combined.nc"
    with Dataset(nc, "w") as ds:
        for name in ("pm2p5", "omaod550", "bcaod550"):
            ds.createVariable(name, "f4")
    output = tmp_path / "output"
    output.mkdir()
    archive = output / "request.zip"
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.write(nc, arcname=nc.name)
    assert extract_and_split(archive, output) == {"pm2p5", "omaod550", "bcaod550"}
    for name in ("pm2p5", "omaod550", "bcaod550"):
        assert (output / name / nc.name).exists()


def test_threshold_and_missing_calendar_days(tmp_path):
    first, later, output = tmp_path / "first", tmp_path / "later", tmp_path / "output"
    create_inputs(first, dt.datetime(2026, 1, 1), 4, [0.15] * 4, precision="f8")
    index = build(first, output)
    window = load_product(output, index, "smoke")["windows"][0]
    assert window["frequency_percent"][1] == 0

    create_inputs(later, dt.datetime(2026, 1, 6), 2)
    index = build(later, output)
    window = load_product(output, index, "smoke")["windows"][0]
    assert window["start"] == "2026-01-04" and window["end"] == "2026-01-06"
    assert window["available_days"][1] == 1
    assert window["frequency_percent"][1] is None


def test_unsynchronized_variables_fail_without_replacing_index(tmp_path):
    inputs, bad, output = tmp_path / "input", tmp_path / "bad", tmp_path / "output"
    create_inputs(inputs, dt.datetime(2026, 1, 1), 2)
    index = build(inputs, output)
    create_inputs(bad, dt.datetime(2026, 1, 2), 2)
    (bad / "bcaod550" / "data.nc").unlink()
    with pytest.raises(ValueError, match="Nenhum NetCDF"):
        build(bad, output)
    assert json.loads((output / "indice.json").read_text(encoding="utf-8")) == index


def test_conflicting_duplicates_are_rejected(tmp_path):
    first, changed, output = tmp_path / "first", tmp_path / "changed", tmp_path / "output"
    create_inputs(first, dt.datetime(2026, 1, 1), 2, [0.2, 0.2])
    create_inputs(changed, dt.datetime(2026, 1, 2), 2, [0.3, 0.3])
    index = build(first, output)
    with pytest.raises(ValueError, match="conflitantes"):
        build(changed, output)
    assert json.loads((output / "indice.json").read_text(encoding="utf-8")) == index


def test_quality_air_tab_and_real_products_are_exposed():
    root = Path(__file__).resolve().parents[1]
    html = (root / "index.html").read_text(encoding="utf-8")
    module = (root / "assets" / "js" / "cams-air-quality.js").read_text(encoding="utf-8")
    index = json.loads((root / "data" / "cams_analises" / "indice.json").read_text(encoding="utf-8"))
    assert 'id="mode-air"' in html
    assert 'id="air-panel"' in html
    assert 'id="air-window-section"' in html
    assert "initCamsAirQuality" in module
    assert "camsGridBounds" in module
    assert set(index["products"]) == {"pm25", "smoke", "instant", "hourly_pm25"}
    assert dt.date.fromisoformat(index["last_complete_day"]) <= dt.datetime.now(dt.timezone.utc).date()
    assert len(index["grid"]["latitudes"]) == 201
    assert len(index["grid"]["longitudes"]) == 175
    latitudes = index["grid"]["latitudes"]
    longitudes = index["grid"]["longitudes"]
    latitude_step = latitudes[0] - latitudes[1]
    longitude_step = longitudes[1] - longitudes[0]
    south = latitudes[-1] - latitude_step / 2
    north = latitudes[0] + latitude_step / 2
    west = longitudes[0] - longitude_step / 2
    east = longitudes[-1] + longitude_step / 2
    assert south == pytest.approx(-60.2)
    assert north == pytest.approx(20.2)
    assert west == pytest.approx(-95.0)
    assert east == pytest.approx(-25.0)


def test_quality_air_uses_locked_amazon_bounds():
    root = Path(__file__).resolve().parents[1]
    module = (root / "assets" / "js" / "cams-air-quality.js").read_text(encoding="utf-8")
    map_module = (root / "assets" / "js" / "map.js").read_text(encoding="utf-8")
    operational = (root / "assets" / "js" / "operational-fires.js").read_text(encoding="utf-8")
    assert "L.rectangle" in module
    assert "latitude - 0.2" in module
    assert "longitude - 0.2" in module
    assert "imageOverlay" not in module
    assert "setBounds" not in module
    assert "initCamsAirQuality(map, L)" in map_module
    assert 'export const AMAZONIA_BOUNDS = [[-18.5, -74.5], [6.5, -43.0]];' in operational


def test_cams_request_matches_canvas_bounds():
    from src.cams_request import CAMS_AREA, CANVAS_BOUNDS, validate_area

    assert CANVAS_BOUNDS == (-60.0, -95.0, 20.0, -25.0)
    assert validate_area(CAMS_AREA) == [20.0, -95.0, -60.0, -25.0]


def test_cams_air_state_mask_is_available():
    root = Path(__file__).resolve().parents[1]
    html = (root / "index.html").read_text(encoding="utf-8")
    module = (root / "assets" / "js" / "cams-air-quality.js").read_text(encoding="utf-8")
    assert 'id="air-panel"' in html
    assert "limites_estados.geojson" in module
    assert "centerInsideAmazonStates" in module
    assert "air-state-mask" not in html
    assert "air-state-mask" not in module


def test_cams_air_click_resolves_location_and_value():
    root = Path(__file__).resolve().parents[1]
    module = (root / "assets" / "js" / "cams-air-quality.js").read_text(encoding="utf-8")
    assert "showLocationPopup" in module
    assert "nearestGridIndex" in module
    assert "limites_municipios.geojson" in module
    assert "Célula CAMS mais próxima" in module
