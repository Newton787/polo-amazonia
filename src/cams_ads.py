"""Read synchronized local ADS CAMS forecast NetCDF files."""

import datetime as dt
from pathlib import Path

import numpy as np
from netCDF4 import Dataset, num2date

from src.cams_processor import Frame, UTC
from src.cams_request import CANVAS_BOUNDS

VARIABLES = ("pm2p5", "omaod550", "bcaod550")
DIMENSIONS = ("forecast_period", "forecast_reference_time", "latitude", "longitude")


def _datetimes(variable):
    dates = num2date(variable[:], variable.units, calendar=getattr(variable, "calendar", "standard"),
                     only_use_cftime_datetimes=False)
    return np.array([dt.datetime(value.year, value.month, value.day, value.hour, value.minute,
                                 value.second, value.microsecond, tzinfo=UTC)
                     for value in np.asarray(dates).flat], dtype=object).reshape(variable.shape)


def read_ads(input_dir: Path):
    products = {}
    grid = None
    for name in VARIABLES:
        paths = sorted((input_dir / name).glob("*.nc"))
        if not paths:
            raise ValueError(f"Nenhum NetCDF de {name} encontrado em {input_dir / name}.")
        entries = {}
        for path in paths:
            with Dataset(path) as ds:
                variable = ds.variables[name]
                if variable.dimensions != DIMENSIONS:
                    raise ValueError(f"Dimensões inválidas em {path.name}.")
                unit = getattr(variable, "units", None)
                if unit != ("kg m**-3" if name == "pm2p5" else "~"):
                    raise ValueError(f"Unidade inválida para {name} em {path.name}.")
                lat = np.asarray(ds.variables["latitude"][:], dtype=np.float64)
                lon = np.asarray(ds.variables["longitude"][:], dtype=np.float64)
                if lat.ndim != 1 or lon.ndim != 1 or lat.size < 2 or lon.size < 2:
                    raise ValueError(f"Grade CAMS inválida em {path.name}.")
                lat_step = float(lat[0] - lat[1])
                lon_step = float(lon[1] - lon[0])
                if (lat_step <= 0 or lon_step <= 0 or
                        not np.isclose(lat_step, 0.4, rtol=0, atol=1e-4) or
                        not np.isclose(lon_step, 0.4, rtol=0, atol=1e-4)):
                    raise ValueError(f"Grade CAMS não usa resolução nativa de 0,4° em {path.name}.")
                south, west, north, east = CANVAS_BOUNDS
                if (lat[0] > north + 1e-4 or lat[-1] < south - 1e-4 or
                        lon[0] < west - 1e-4 or lon[-1] > east + 1e-4):
                    raise ValueError(f"Grade CAMS fora dos limites travados da América do Sul em {path.name}.")
                if not np.allclose(np.diff(lat), -lat_step, rtol=1e-4, atol=1e-4):
                    raise ValueError(f"Latitude CAMS não é uniforme em {path.name}.")
                if not np.allclose(np.diff(lon), lon_step, rtol=1e-4, atol=1e-4):
                    raise ValueError(f"Longitude CAMS não é uniforme em {path.name}.")
                current = (np.round(lat, 4), np.round(lon, 4))
                if grid is None:
                    grid = current
                elif not all(np.array_equal(a, b) for a, b in zip(grid, current)):
                    raise ValueError(f"Grade incompatível em {path.name}.")
                cycles = _datetimes(ds.variables["forecast_reference_time"])
                valid_times = _datetimes(ds.variables["valid_time"])
                periods = np.asarray(ds.variables["forecast_period"][:])
                if (getattr(ds.variables["forecast_period"], "units", None) != "hours" or
                        valid_times.shape != (len(cycles), len(periods)) or
                        variable.shape != (len(periods), len(cycles), len(lat), len(lon))):
                    raise ValueError(f"Eixos temporais inválidos em {path.name}.")
                for step_index, period in enumerate(periods):
                    if not np.isfinite(period) or period != int(period) or not 0 <= period <= 47:
                        raise ValueError(f"Passo de previsão inválido em {path.name}.")
                    for cycle_index, cycle in enumerate(cycles):
                        valid = valid_times[cycle_index, step_index]
                        if cycle.hour != 0 or cycle.minute or cycle.second or valid != cycle + dt.timedelta(hours=int(period)):
                            raise ValueError(f"Ciclo ou horário válido inconsistente em {path.name}.")
                        array = np.ma.asarray(variable[step_index, cycle_index], dtype=np.float64).filled(np.nan)
                        if np.isinf(array).any() or np.any(array[np.isfinite(array)] < 0):
                            raise ValueError(f"Valores fisicamente inválidos para {name} em {path.name}.")
                        key = (valid, cycle)
                        if key in entries and not np.array_equal(entries[key], array, equal_nan=True):
                            raise ValueError(f"Dados duplicados conflitantes para {name}: {valid.isoformat()}.")
                        entries[key] = array
        products[name] = entries
    keys = set(products["pm2p5"])
    if any(set(products[name]) != keys for name in VARIABLES[1:]):
        raise ValueError("As três variáveis não têm os mesmos ciclos e horários válidos.")
    frames = [
        Frame(valid, cycle, np.stack((products["pm2p5"][(valid, cycle)] * 1e9,
                                      products["omaod550"][(valid, cycle)] + products["bcaod550"][(valid, cycle)])))
        for valid, cycle in sorted(keys)
    ]
    return grid, frames
