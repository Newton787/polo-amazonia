"""Download recent UTC CAMS cycles, including today, and prepare local ADS inputs."""

import argparse
import datetime as dt
import os
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

import cdsapi
from netCDF4 import Dataset

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.cams_request import CAMS_AREA, VARIABLE_OUTPUT_NAMES, VARIABLE_REQUEST_NAMES, validate_area


def utc_cycle_dates(days=3, now=None):
    if days < 1:
        raise ValueError("É necessário solicitar pelo menos um ciclo CAMS.")
    end = (now or dt.datetime.now(dt.timezone.utc)).astimezone(dt.timezone.utc).date()
    start = end - dt.timedelta(days=days - 1)
    return start.isoformat(), end.isoformat()


def download(output_dir, start, end, area, days=2):
    output_dir = Path(output_dir)
    if output_dir.exists():
        shutil.rmtree(output_dir)
    output_dir.mkdir(parents=True)
    url = os.environ.get("CDSAPI_URL", "").strip()
    key = os.environ.get("CDSAPI_KEY", "").strip()
    client = cdsapi.Client(url=url, key=key) if url and key else cdsapi.Client()
    archive = output_dir / "cams-request.zip"
    request = {
        "type": "forecast",
        "variable": list(VARIABLE_REQUEST_NAMES),
        "date": [f"{start}/{end}"],
        "time": "00:00",
        "leadtime_hour": [str(hour) for hour in range(24)],
        "area": validate_area(area),
        "data_format": "netcdf_zip",
    }
    client.retrieve("cams-global-atmospheric-composition-forecasts", request, str(archive))
    return archive


def classify_variables(path):
    with Dataset(path) as ds:
        names = set(ds.variables)
    found = {name for name in VARIABLE_OUTPUT_NAMES if name in names}
    if not found:
        raise ValueError(f"Arquivo NetCDF não contém uma variável CAMS reconhecida: {path.name}")
    return found


def extract_and_split(archive, output_dir):
    output_dir = Path(output_dir)
    expected = set(VARIABLE_OUTPUT_NAMES)
    found = set()
    temp = output_dir / "_extracted"
    if temp.exists():
        shutil.rmtree(temp)
    temp.mkdir(parents=True)
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(temp)
    for nc_path in sorted(temp.rglob("*.nc")):
        variables = classify_variables(nc_path)
        for variable in variables:
            target_dir = output_dir / variable
            target_dir.mkdir(parents=True, exist_ok=True)
            target = target_dir / nc_path.name
            if target.exists():
                raise ValueError(f"Nome NetCDF CAMS duplicado: {target.name}.")
            shutil.copy2(str(nc_path), str(target))
        found.update(variables)
    shutil.rmtree(temp)
    if found != expected:
        missing = sorted(expected - found)
        raise ValueError(f"Variáveis CAMS ausentes no arquivo recebido: {', '.join(missing)}")
    archive.unlink(missing_ok=True)
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path,
                        default=Path(tempfile.gettempdir()) / "cams_raw")
    parser.add_argument("--start")
    parser.add_argument("--end")
    parser.add_argument("--days", type=int, default=3)
    args = parser.parse_args()
    start, end = (args.start, args.end) if args.start and args.end else utc_cycle_dates(args.days)
    archive = download(args.output_dir, start, end, CAMS_AREA, args.days)
    found = extract_and_split(archive, args.output_dir)
    print(f"CAMS ADS recebido para {start} a {end}: {', '.join(sorted(found))}.")


if __name__ == "__main__":
    main()
