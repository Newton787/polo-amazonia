"""Read local CAMS Global PM2.5 forecast files without network access."""

import datetime as dt
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from netCDF4 import Dataset, num2date

FILE_PATTERN = "z_cams_c_ecmf_*_prod_fc_sfc_*_pm2p5.nc"
NAME = re.compile(r"^z_cams_c_ecmf_(\d{14})_prod_fc_sfc_(\d{3})_pm2p5\.nc$")
UTC = dt.timezone.utc


@dataclass(frozen=True)
class Frame:
    time: dt.datetime
    cycle: dt.datetime
    values: np.ndarray


def read_frame(path: Path):
    match = NAME.fullmatch(path.name)
    if not match:
        raise ValueError(f"Nome CAMS inválido: {path.name}")
    cycle = dt.datetime.strptime(match.group(1), "%Y%m%d%H%M%S").replace(tzinfo=UTC)
    expected = cycle + dt.timedelta(hours=int(match.group(2)))
    with Dataset(path, "r") as dataset:
        variable = dataset.variables["pm2p5"]
        if variable.dimensions != ("time", "latitude", "longitude") or variable.shape[0] != 1:
            raise ValueError(f"Dimensões PM2,5 inválidas em {path.name}.")
        if getattr(variable, "units", None) != "kg m**-3":
            raise ValueError(f"Unidade PM2,5 desconhecida em {path.name}.")
        time = dataset.variables["time"]
        dates = num2date(time[:], time.units, calendar=getattr(time, "calendar", "standard"),
                         only_use_cftime_datetimes=False)
        date = dates[0]
        valid = dt.datetime(date.year, date.month, date.day, date.hour, date.minute, date.second,
                            date.microsecond, tzinfo=UTC)
        if valid != expected:
            raise ValueError(f"Horário e nome do arquivo divergem em {path.name}.")
        latitude = np.asarray(dataset.variables["latitude"][:], dtype=np.float64)
        longitude = np.asarray(dataset.variables["longitude"][:], dtype=np.float64)
        if latitude.ndim != 1 or longitude.ndim != 1 or not np.isfinite(latitude).all() or not np.isfinite(longitude).all():
            raise ValueError(f"Coordenadas inválidas em {path.name}.")
        if (len(latitude) < 2 or len(longitude) < 2 or
                not np.allclose(np.diff(latitude), -0.4, atol=1e-4, rtol=0) or
                not np.allclose(np.diff(longitude), 0.4, atol=1e-4, rtol=0) or
                np.any((latitude < -90) | (latitude > 90)) or
                np.any((longitude < 0) | (longitude >= 360))):
            raise ValueError(f"Grade CAMS de 0,4° inválida em {path.name}.")
        normalized = (longitude + 180) % 360 - 180
        lat_indices = np.flatnonzero((latitude >= -60.0) & (latitude <= 20.0))
        lon_indices = np.flatnonzero((normalized >= -95.0) & (normalized <= -25.0))
        lat_indices = lat_indices[np.argsort(latitude[lat_indices])[::-1]]
        lon_indices = lon_indices[np.argsort(normalized[lon_indices])]
        if not len(lat_indices) or not len(lon_indices):
            raise ValueError(f"Grade sem pontos na Amazônia Legal em {path.name}.")
        latitudes = np.round(latitude[lat_indices], 4)
        longitudes = np.round(normalized[lon_indices], 4)
        if len(np.unique(latitudes)) != len(latitudes) or len(np.unique(longitudes)) != len(longitudes):
            raise ValueError(f"Coordenadas duplicadas em {path.name}.")
        raw = np.ma.asarray(variable[0, :, :], dtype=np.float64).filled(np.nan)
        values = raw[np.ix_(lat_indices, lon_indices)] * 1e9
        values[~np.isfinite(values)] = np.nan
    return latitudes, longitudes, Frame(valid, cycle, values)


def read_directory(directory: Path):
    paths = sorted(directory.glob(FILE_PATTERN))
    if not paths:
        raise ValueError(f"Nenhum arquivo PM2,5 encontrado em {directory}.")
    frames = []
    grid = None
    for path in paths:
        latitude, longitude, frame = read_frame(path)
        if grid is None:
            grid = (latitude, longitude)
        elif not np.array_equal(grid[0], latitude) or not np.array_equal(grid[1], longitude):
            raise ValueError(f"Grade incompatível em {path.name}.")
        frames.append(frame)
    return grid, frames
