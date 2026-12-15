"""Constants and validation for the COPERNICUS ADS CAMS request."""

from pathlib import Path

CANVAS_BOUNDS = (-60.0, -95.0, 20.0, -25.0)  # south, west, north, east
NATIVE_GRID_DEGREES = 0.4

# ADS/API uses [north, west, south, east].
CAMS_AREA = [CANVAS_BOUNDS[2], CANVAS_BOUNDS[1],
             CANVAS_BOUNDS[0], CANVAS_BOUNDS[3]]

VARIABLE_REQUEST_NAMES = (
    "particulate_matter_2.5um",
    "organic_matter_aerosol_optical_depth_550nm",
    "black_carbon_aerosol_optical_depth_550nm",
)

VARIABLE_OUTPUT_NAMES = ("pm2p5", "omaod550", "bcaod550")


def validate_area(area):
    if len(area) != 4:
        raise ValueError("A área ADS deve ter [norte, oeste, sul, leste].")
    north, west, south, east = map(float, area)
    if not (-90 <= south < north <= 90):
        raise ValueError("Limites de latitude da área ADS inválidos.")
    if not (-180 <= west < east <= 180):
        raise ValueError("Limites de longitude da área ADS inválidos.")
    return [north, west, south, east]
