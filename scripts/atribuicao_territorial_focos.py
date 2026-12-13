"""Atribui focos de referência aos recortes a partir das coordenadas originais."""

from collections import Counter

import numpy as np
from pyproj import CRS
import shapely

if __package__:
    from .etl_fishnet_anomalia import DEFAULT_CHUNK_SIZE, TARGET_CRS, aggregate_csv_files
    from .etl_focos_operacionais import AREAS
    from .fishnet_temporal import CELL_SIDE_M
else:
    from etl_fishnet_anomalia import DEFAULT_CHUNK_SIZE, TARGET_CRS, aggregate_csv_files
    from etl_focos_operacionais import AREAS
    from fishnet_temporal import CELL_SIDE_M


AMAZONIA_ID = "amazonia_legal"


def territory_id(kind, identifier):
    if kind not in AREAS or identifier is None or not str(identifier):
        raise ValueError("Identificador territorial inválido.")
    return f"{kind}:{identifier}"


def municipal_matches(layer, points):
    point_indices, territory_indices = layer.sindex.query(points, predicate="intersects")
    if not len(point_indices):
        return point_indices, territory_indices
    identifiers = layer["area_id"].astype(str).to_numpy()
    interiors = shapely.contains(layer.geometry.to_numpy()[territory_indices], points[point_indices])
    order = np.lexsort((identifiers[territory_indices], ~interiors, point_indices))
    ordered_points = point_indices[order]
    first = np.r_[True, ordered_points[1:] != ordered_points[:-1]]
    chosen = order[first]
    return point_indices[chosen], territory_indices[chosen]


def aggregate_territorial_foci(inputs, periods, boundary, layers, chunk_size=DEFAULT_CHUNK_SIZE,
                               through_utc=None):
    """Conta por dia, hora, célula e território; um foco pode pertencer a vários recortes."""
    for kind in AREAS:
        if kind not in layers:
            raise ValueError(f"Camada territorial ausente: {kind}.")
        layer = layers[kind]
        if (layer.empty or layer.crs is None or CRS.from_user_input(layer.crs) != CRS.from_user_input(TARGET_CRS)
                or "area_id" not in layer.columns or layer["area_id"].isna().any()
                or layer["area_id"].astype(str).str.strip().eq("").any()
                or layer["area_id"].duplicated().any()
                or layer.geometry.isna().any() or layer.geometry.is_empty.any()
                or (~layer.geometry.is_valid).any()):
            raise ValueError(f"Camada territorial inválida: {kind}.")

    memberships = Counter()

    def assign(days, times, q, r, points):
        for day, timestamp, column, row in zip(days, times, q, r):
            memberships[(int(day), int(timestamp), int(column), int(row), AMAZONIA_ID)] += 1
        for kind in AREAS:
            layer = layers[kind]
            if kind == "municipios":
                point_indices, territory_indices = municipal_matches(layer, points)
            else:
                point_indices, territory_indices = layer.sindex.query(points, predicate="intersects")
            identifiers = layer["area_id"].to_numpy()
            for point_index, territory_index in zip(point_indices, territory_indices):
                memberships[(
                    int(days[point_index]), int(times[point_index]), int(q[point_index]),
                    int(r[point_index]), territory_id(kind, identifiers[territory_index]),
                )] += 1

    counts, stats = aggregate_csv_files(
        inputs, periods, boundary, chunk_size=chunk_size, through_utc=through_utc,
        group_by_time=True, hex_side_m=CELL_SIDE_M, point_callback=assign,
    )
    regional = {key[:4]: value for key, value in memberships.items() if key[4] == AMAZONIA_ID}
    if regional != counts:
        raise ValueError("A atribuição territorial diverge das contagens locais.")
    return memberships, stats
