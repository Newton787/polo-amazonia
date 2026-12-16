"""Process local ADS CAMS NetCDF files into incremental daily products."""

import argparse
import datetime as dt
import gzip
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.build_cams_layer import parse_utc, utc_text, write_json
from src.cams_ads import read_ads
from src.cams_metrics import MANAUS, PM25_ADJUSTMENT, adjust_pm25, daily_means
from src.cams_processor import Frame

WINDOWS = (3, 5, 15, 30, 45)
RETENTION_DAYS = 90
THRESHOLD = 0.15
HOURLY_NAME = re.compile(r"^horas/(\d{4}-\d{2}-\d{2})-([0-9a-f]{64})\.json\.gz$")
PRODUCT_NAME = re.compile(r"^(pm25_diario|frequencia_fumaca|pm25_instantaneo|pm25_24h|pm25_instantaneo_horario|pm25_24h_horario)-([0-9a-f]{64})\.json$")


def json_bytes(payload):
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def write_bytes(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".cams-", suffix=".tmp", delete=False) as target:
            temporary = Path(target.name)
            target.write(content)
        os.replace(temporary, path)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()


def values_json(values, decimals=None):
    finite = np.where(np.isfinite(values), values, np.nan)
    if decimals is not None:
        finite = np.round(finite, decimals)
    return np.where(np.isfinite(finite), finite, None).ravel().tolist()


def store_immutable(path, content, compressed=False):
    digest = hashlib.sha256(content).hexdigest()
    if path.exists():
        existing = path.read_bytes()
        if compressed:
            existing = gzip.decompress(existing)
        if hashlib.sha256(existing).hexdigest() != digest:
            raise ValueError(f"Arquivo CAMS corrompido: {path.name}.")
    else:
        write_bytes(path, gzip.compress(content, compresslevel=4, mtime=0) if compressed else content)


def store_product(output, prefix, payload):
    raw = json_bytes(payload)
    name = f"{prefix}-{hashlib.sha256(raw).hexdigest()}.json"
    store_immutable(output / name, raw)
    return name


def store_instant_product(output, frame, prefix="pm25_instantaneo"):
    return store_product(output, prefix, {
        "version": 1, "unit": "µg/m³", "time_utc": utc_text(frame.time),
        "cycle_utc": utc_text(frame.cycle), "adjustment": PM25_ADJUSTMENT,
        "values": values_json(adjust_pm25(frame.values[0]), 2),
    })


def store_hourly_pm25_product(output, frames, prefix="pm25_24h", as_of=None):
    as_of = as_of or frames[-1].time
    if as_of.utcoffset() is None:
        raise ValueError("O horário de processamento CAMS precisa de fuso.")
    current = as_of.astimezone(dt.timezone.utc).replace(minute=0, second=0, microsecond=0)
    recent = [frame for frame in frames
              if current - dt.timedelta(hours=23) <= frame.time <= current + dt.timedelta(hours=23)
              and frame.cycle <= as_of]
    return store_product(output, prefix, {
        "version": 2, "unit": "µg/m³", "adjustment": PM25_ADJUSTMENT,
        "frames": [{"time_utc": utc_text(frame.time), "cycle_utc": utc_text(frame.cycle),
                    "values": values_json(adjust_pm25(frame.values[0]), 2)} for frame in recent],
    })


def recent_history_dates(as_of):
    if as_of.utcoffset() is None:
        raise ValueError("O horário de processamento CAMS precisa de fuso.")
    today = as_of.astimezone(MANAUS).date()
    return {today + dt.timedelta(days=offset) for offset in range(-2, 2)}


def load_history(output, grid, history_dates=None):
    path = output / "indice.json"
    if not path.exists():
        if (output / "horas").exists() and any((output / "horas").iterdir()):
            raise ValueError("Histórico horário encontrado sem índice.")
        return None, []
    index = json.loads(path.read_text(encoding="utf-8"))
    expected = {"latitudes": grid[0].tolist(), "longitudes": grid[1].tolist()}
    if index.get("version") != 1 or index.get("grid") != expected:
        raise ValueError("Versão ou grade do histórico incompatível.")
    prefixes = {"pm25": ("pm25_diario",), "smoke": ("frequencia_fumaca",),
                "instant": ("pm25_instantaneo", "pm25_instantaneo_horario"),
                "hourly_pm25": ("pm25_24h", "pm25_24h_horario")}
    for kind in index["products"]:
        if kind not in prefixes:
            raise ValueError(f"Produto CAMS desconhecido: {kind}.")
        name = index["products"][kind]
        match = PRODUCT_NAME.fullmatch(name)
        if not match or match.group(1) not in prefixes[kind]:
            raise ValueError("Nome de produto CAMS inválido no índice.")
        if hashlib.sha256((output / name).read_bytes()).hexdigest() != match.group(2):
            raise ValueError(f"Produto CAMS corrompido: {name}.")
    if not {"pm25", "smoke"} <= index["products"].keys():
        raise ValueError("Produtos diários CAMS ausentes no índice.")
    frames = []
    dates = set()
    for name in index["hourly_files"]:
        match = HOURLY_NAME.fullmatch(name)
        if not match or match.group(1) in dates:
            raise ValueError("Caminho horário CAMS inválido ou duplicado no índice.")
        date = dt.date.fromisoformat(match.group(1))
        dates.add(match.group(1))
        if history_dates is not None and date not in history_dates:
            continue
        raw = gzip.decompress((output / "horas" / Path(name).name).read_bytes())
        if hashlib.sha256(raw).hexdigest() != match.group(2):
            raise ValueError(f"Histórico horário CAMS corrompido: {name}.")
        payload = json.loads(raw)
        if payload.get("version") != 1 or payload.get("date") != date.isoformat():
            raise ValueError(f"Histórico horário CAMS incompatível: {name}.")
        for item in payload["frames"]:
            time, cycle = parse_utc(item["time_utc"]), parse_utc(item["cycle_utc"])
            if time.astimezone(MANAUS).date() != date or cycle > time:
                raise ValueError(f"Horário inválido no histórico {name}.")
            values = np.asarray([np.nan if v is None else v for v in item["values"]], dtype=np.float64)
            shape = (len(index["grid"]["latitudes"]), len(index["grid"]["longitudes"]))
            if values.size != 2 * shape[0] * shape[1] or np.isinf(values).any() or np.any(values[np.isfinite(values)] < 0):
                raise ValueError(f"Valores inválidos no histórico {name}.")
            frames.append(Frame(time, cycle, values.reshape(2, *shape)))
    return index, frames


def merge(existing, incoming):
    merged = {}
    for frame in [*existing, *incoming]:
        previous = merged.get(frame.time)
        if previous is None or frame.cycle > previous.cycle:
            merged[frame.time] = frame
        elif frame.cycle == previous.cycle and not np.array_equal(frame.values, previous.values, equal_nan=True):
            raise ValueError(f"Dados conflitantes para {utc_text(frame.time)} no mesmo ciclo.")
    return sorted(merged.values(), key=lambda frame: frame.time)


def build(input_dir, output, as_of=None):
    grid, incoming = read_ads(input_dir)
    old_index, existing = load_history(output, grid)
    as_of = as_of or dt.datetime.now(dt.timezone.utc)
    if as_of.utcoffset() is None:
        raise ValueError("O horário de processamento CAMS precisa de fuso.")
    frames = merge([frame for frame in existing if frame.cycle <= as_of],
                   [frame for frame in incoming if frame.cycle <= as_of])
    if not frames:
        raise ValueError("Nenhum ciclo CAMS disponível no horário de processamento.")
    last_local = min(frames[-1].time, as_of).astimezone(MANAUS).date()
    earliest = last_local - dt.timedelta(days=RETENTION_DAYS - 1)
    frames = [frame for frame in frames if frame.time.astimezone(MANAUS).date() >= earliest]
    days = daily_means(frames)
    elapsed_frames = [frame for frame in frames if frame.time <= as_of]
    complete_days = [day for day in daily_means(elapsed_frames)
                     if day["hours"] == 24 and day["date"] < as_of.astimezone(MANAUS).date()]
    if not complete_days:
        raise ValueError("Nenhum dia local completo de 24 horas disponível.")
    end = complete_days[-1]["date"]
    hourly_files = []
    for day in days:
        date = day["date"].isoformat()
        day_frames = [frame for frame in frames if frame.time.astimezone(MANAUS).date() == day["date"]]
        payload = {"version": 1, "date": date, "frames": [
            {"time_utc": utc_text(frame.time), "cycle_utc": utc_text(frame.cycle),
             "values": values_json(frame.values)} for frame in day_frames]}
        raw = json_bytes(payload)
        digest = hashlib.sha256(raw).hexdigest()
        name = f"horas/{date}-{digest}.json.gz"
        store_immutable(output / "horas" / Path(name).name, raw, compressed=True)
        hourly_files.append(name)
    common = {
        "version": 1, "source": "CAMS Global / IFS-COMPO",
        "description": "Estimativa modelada, não medição; resolução nativa de 0,4° (~40 km).",
        "timezone": "America/Manaus", "native_resolution_degrees": 0.4,
        "grid_order": "latitude decrescente, longitude crescente; valores em ordem de linhas",
        "grid": {"latitudes": np.round(grid[0], 4).tolist(),
                 "longitudes": np.round(grid[1], 4).tolist()},
        "temporal_semantics": "Previsões por horário válido, ciclo disponível mais recente.",
        "last_complete_day": end.isoformat(),
    }
    pm25 = {**common, "unit": "µg/m³", "adjustment": PM25_ADJUSTMENT,
            "method": "Média diária CAMS ajustada; célula indisponível sem 24 horas válidas.",
            "days": [{"date": day["date"].isoformat(),
                      "values": values_json(adjust_pm25(np.where(day["counts"][0] == 24, day["mean"][0], np.nan)), 2)}
                     for day in complete_days]}
    by_date = {day["date"]: day for day in complete_days}
    shape = complete_days[0]["mean"].shape
    windows = []
    for length in WINDOWS:
        start = end - dt.timedelta(days=length - 1)
        selected = [by_date.get(start + dt.timedelta(days=offset)) for offset in range(length)]
        counts = np.zeros(shape, dtype=np.int32)
        above = np.zeros(shape, dtype=np.int32)
        for day in selected:
            if day is not None:
                valid = day["counts"][1] == 24
                counts += valid
                above += valid & (day["mean"][1] > THRESHOLD)
        frequency = np.where(counts == length, above.astype(np.float64) * 100 / length, np.nan)
        windows.append({"days": length, "start": start.isoformat(), "end": end.isoformat(),
                        "available_days": counts.ravel().tolist(),
                        "frequency_percent": values_json(frequency, 1)})
    smoke = {**common, "unit": "%", "indicator": "AOD 550 nm de matéria orgânica + carbono negro",
             "threshold_aod": THRESHOLD,
             "method": "Percentual de dias com média diária OM+BC > 0,15; janelas incompletas indisponíveis.",
             "limitation": "Indicador modelado de aerossóis; não comprova trajetória ou origem da fumaça.",
             "windows": windows}
    products = {}
    for key, prefix, payload in (("pm25", "pm25_diario", pm25), ("smoke", "frequencia_fumaca", smoke)):
        products[key] = store_product(output, prefix, payload)
    products["instant"] = store_instant_product(output, elapsed_frames[-1])
    products["hourly_pm25"] = store_hourly_pm25_product(output, frames, as_of=as_of)
    index = {"version": 1, "grid": common["grid"], "last_complete_day": end.isoformat(),
             "retention_days": RETENTION_DAYS, "pm25_adjustment": PM25_ADJUSTMENT,
             "products": products, "hourly_files": hourly_files}
    write_json(output / "indice.json", index)
    if old_index:
        old_names = set(old_index["hourly_files"]) | set(old_index["products"].values())
        for name in sorted(old_names - set(hourly_files) - set(products.values())):
            if HOURLY_NAME.fullmatch(name):
                (output / "horas" / Path(name).name).unlink()
            elif PRODUCT_NAME.fullmatch(name):
                (output / name).unlink()
            else:
                raise ValueError("Caminho inválido no índice anterior.")
    return index


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("data/cams_analises"))
    args = parser.parse_args()
    index = build(args.input_dir, args.output_dir)
    print(f"Produtos atualizados até {index['last_complete_day']} em {args.output_dir}.")


if __name__ == "__main__":
    main()
