"""Build local, incremental CAMS PM2.5 JSON products."""

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.cams_metrics import MANAUS, daily_means, threshold_statistics
from src.cams_processor import Frame, UTC, read_directory

RETENTION_DAYS = 90
HOURLY_FILE = re.compile(r"^horas/(\d{4}-\d{2}-\d{2})-[0-9a-f]{64}\.json$")


def utc_text(value):
    return value.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_utc(value):
    parsed = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.utcoffset() != dt.timedelta(0):
        raise ValueError("Horário armazenado deve estar em UTC.")
    return parsed.astimezone(UTC)


def json_values(array):
    return [round(float(value), 4) if np.isfinite(value) else None for value in array.flat]


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix=".cams-", suffix=".tmp", delete=False) as target:
            temporary = Path(target.name)
            json.dump(payload, target, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        os.replace(temporary, path)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()


def load_history(output, grid):
    summary_path = output / "pm25.json"
    if not summary_path.exists():
        if (output / "horas").exists() and any((output / "horas").iterdir()):
            raise ValueError("Histórico horário encontrado sem o índice pm25.json.")
        return []
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    expected_grid = {"latitudes": grid[0].tolist(), "longitudes": grid[1].tolist()}
    if summary.get("version") != 1 or summary.get("grid") != expected_grid:
        raise ValueError("Grade ou versão do histórico CAMS incompatível.")
    frames = []
    shape = (len(grid[0]), len(grid[1]))
    dates = set()
    for day in summary["days"]:
        date = dt.date.fromisoformat(day["date"])
        if date in dates:
            raise ValueError("Dia duplicado no índice CAMS.")
        dates.add(date)
        match = HOURLY_FILE.fullmatch(day["hourly_file"])
        if not match or match.group(1) != date.isoformat():
            raise ValueError("Caminho horário CAMS inválido no índice.")
        path = output / "horas" / Path(day["hourly_file"]).name
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != path.stem.rsplit("-", 1)[-1]:
            raise ValueError(f"Arquivo horário corrompido: {path.name}")
        payload = json.loads(raw)
        if payload.get("version") != 1 or payload.get("date") != date.isoformat():
            raise ValueError(f"Arquivo horário incompatível: {path.name}")
        for item in payload["frames"]:
            time = parse_utc(item["time_utc"])
            cycle = parse_utc(item["cycle_utc"])
            if time.astimezone(MANAUS).date() != date or cycle > time:
                raise ValueError(f"Horário inválido no histórico {path.name}.")
            values = np.asarray([np.nan if value is None else value for value in item["values_ug_m3"]],
                                dtype=np.float64)
            if values.size != shape[0] * shape[1] or np.isinf(values).any():
                raise ValueError(f"Valores inválidos no histórico {path.name}.")
            frames.append(Frame(time, cycle, values.reshape(shape)))
    return frames


def merge_frames(existing, incoming):
    merged = {}
    for frame in [*existing, *incoming]:
        previous = merged.get(frame.time)
        if previous is None or frame.cycle > previous.cycle:
            merged[frame.time] = frame
        elif frame.cycle == previous.cycle:
            if not np.array_equal(np.round(frame.values, 4), np.round(previous.values, 4), equal_nan=True):
                raise ValueError(f"Arquivos conflitantes para {utc_text(frame.time)} no mesmo ciclo.")
    return sorted(merged.values(), key=lambda item: item.time)


def build(input_dir, output, thresholds):
    if not thresholds or len(set(thresholds)) != len(thresholds):
        raise ValueError("Informe limiares distintos.")
    if any(not np.isfinite(value) or value < 0 for value in thresholds):
        raise ValueError("Limiar deve ser finito e não negativo.")
    grid, incoming = read_directory(input_dir)
    summary_path = output / "pm25.json"
    previous_files = set()
    if summary_path.exists():
        old_summary = json.loads(summary_path.read_text(encoding="utf-8"))
        previous_files = {day["hourly_file"] for day in old_summary["days"]}
    existing = load_history(output, grid)
    frames = merge_frames(existing, incoming)
    last_date = frames[-1].time.astimezone(MANAUS).date()
    first_date = last_date - dt.timedelta(days=RETENTION_DAYS - 1)
    frames = [frame for frame in frames if frame.time.astimezone(MANAUS).date() >= first_date]
    days = daily_means(frames)
    day_entries = []
    for day in days:
        date = day["date"].isoformat()
        day_frames = [frame for frame in frames if frame.time.astimezone(MANAUS).date() == day["date"]]
        payload = {"version": 1, "date": date, "timezone": "America/Manaus",
                   "frames": [{"time_utc": utc_text(frame.time),
                               "time_local": frame.time.astimezone(MANAUS).isoformat(timespec="seconds"),
                               "cycle_utc": utc_text(frame.cycle),
                               "values_ug_m3": json_values(frame.values)} for frame in day_frames]}
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        digest = hashlib.sha256(encoded).hexdigest()
        hourly_file = f"horas/{date}-{digest}.json"
        hourly_path = output / "horas" / Path(hourly_file).name
        if hourly_path.exists():
            if hashlib.sha256(hourly_path.read_bytes()).hexdigest() != digest:
                raise ValueError(f"Arquivo horário corrompido: {hourly_path.name}")
        else:
            write_json(hourly_path, payload)
        day_entries.append({"date": date, "hours_available": day["hours"],
                            "valid_hours": day["counts"].ravel().tolist(),
                            "mean_ug_m3": json_values(day["mean"]),
                            "hourly_file": hourly_file})
    eligible = sum((day["counts"] == 24).astype(np.int32) for day in days)
    metrics = []
    for threshold in thresholds:
        total, longest = threshold_statistics(days, threshold)
        metrics.append({"threshold_ug_m3": threshold, "days_above": total.ravel().tolist(),
                        "longest_consecutive_days": longest.ravel().tolist()})
    summary = {
        "version": 1,
        "source": "CAMS Global / IFS-COMPO",
        "description": "Estimativa de modelagem atmosférica; não é medição pontual nem resolução de 5 km.",
        "native_resolution_degrees": 0.4,
        "native_resolution_approx_km": 40,
        "unit": "µg/m³",
        "timezone": "America/Manaus",
        "temporal_semantics": "Análises e previsões por horário válido; usa o ciclo mais recente disponível.",
        "retention_days": RETENTION_DAYS,
        "retention_reference": "Último dia local disponível, inclusive previsão.",
        "daily_method": "Média das horas válidas; apenas dias com 24 valores por célula entram nas contagens.",
        "value_precision_decimal_places": 4,
        "grid_order": "latitude decrescente, longitude crescente; valores em ordem de linhas",
        "grid": {"latitudes": grid[0].tolist(), "longitudes": grid[1].tolist()},
        "days": day_entries,
        "valid_days": eligible.ravel().tolist(),
        "thresholds": metrics,
    }
    write_json(output / "pm25.json", summary)
    retained_files = {day["hourly_file"] for day in day_entries}
    for name in sorted(previous_files - retained_files):
        if not HOURLY_FILE.fullmatch(name):
            raise ValueError("Caminho horário CAMS inválido no índice anterior.")
        (output / "horas" / Path(name).name).unlink()
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, default=Path("tmp_cams"))
    parser.add_argument("--output-dir", type=Path, default=Path("data/cams"))
    parser.add_argument("--threshold", type=float, action="append", dest="thresholds",
                        help="Limiar diário em µg/m³; pode ser repetido (padrão: 15 e 25).")
    args = parser.parse_args()
    summary = build(args.input_dir, args.output_dir, args.thresholds if args.thresholds is not None else [15.0, 25.0])
    print(f"Produto CAMS atualizado: {len(summary['days'])} dias locais em {args.output_dir}.")


if __name__ == "__main__":
    main()
