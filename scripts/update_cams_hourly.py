"""Publish elapsed PM2.5 forecasts from an existing CAMS history."""

import argparse
import datetime as dt
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.build_cams_layer import parse_utc, write_json
from scripts.process_cams import (
    load_history, merge, recent_history_dates, store_hourly_pm25_product,
    store_instant_product,
)
from src.cams_metrics import PM25_ADJUSTMENT


def advance_hourly(output, as_of=None):
    as_of = as_of or dt.datetime.now(dt.timezone.utc)
    dates = recent_history_dates(as_of)
    index = json.loads((output / "indice.json").read_text(encoding="utf-8"))
    grid = (np.asarray(index["grid"]["latitudes"]), np.asarray(index["grid"]["longitudes"]))
    index, frames = load_history(output, grid, history_dates=dates)
    if index.get("pm25_adjustment") != PM25_ADJUSTMENT:
        raise ValueError("Ajuste PM2,5 ausente ou diferente; execute primeiro o processamento CAMS completo.")
    frames = merge([], frames)
    elapsed = [frame for frame in frames if frame.time <= as_of]
    current = json.loads((output / index["products"]["instant"]).read_text(encoding="utf-8"))
    current_time = parse_utc(current["time_utc"])
    if not elapsed or elapsed[-1].time < current_time:
        print(f"Nenhuma nova estimativa horária disponível após {current['time_utc']}.")
        return False
    products = dict(index["products"])
    if elapsed[-1].time == current_time:
        hourly = json.loads((output / products["hourly_pm25"]).read_text(encoding="utf-8"))
        if hourly.get("version") == 2:
            print(f"Nenhuma nova estimativa horária disponível após {current['time_utc']}.")
            return False
    else:
        products["instant"] = store_instant_product(output, elapsed[-1], prefix="pm25_instantaneo_horario")
    products["hourly_pm25"] = store_hourly_pm25_product(output, frames, prefix="pm25_24h_horario", as_of=as_of)
    if products == index["products"]:
        print(f"Estimativas horárias já atualizadas até {current['time_utc']}.")
        return False
    index["products"] = products
    write_json(output / "indice.json", index)
    print(f"Estimativas horárias atualizadas até {elapsed[-1].time.isoformat()}.")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=Path("data/cams_analises"))
    args = parser.parse_args()
    advance_hourly(args.output_dir)


if __name__ == "__main__":
    main()
