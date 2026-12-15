"""Pure temporal aggregation of PM2.5 forecast grids."""

import datetime as dt
from zoneinfo import ZoneInfo

import numpy as np

MANAUS = ZoneInfo("America/Manaus")
UTC = dt.timezone.utc


def daily_means(frames):
    groups = {}
    seen = set()
    for frame in sorted(frames, key=lambda item: item.time):
        if frame.time.utcoffset() is None or frame.time.minute or frame.time.second or frame.time.microsecond:
            raise ValueError("A série deve usar horários completos com fuso.")
        instant = frame.time.astimezone(UTC)
        if instant in seen:
            raise ValueError("Horário duplicado na série.")
        seen.add(instant)
        day = instant.astimezone(MANAUS).date()
        groups.setdefault(day, []).append(frame.values)
    result = []
    for day, values in sorted(groups.items()):
        array = np.stack(values)
        valid = np.isfinite(array)
        counts = valid.sum(axis=0)
        sums = np.where(valid, array, 0).sum(axis=0)
        mean = np.divide(sums, counts, out=np.full(counts.shape, np.nan), where=counts > 0)
        result.append({"date": day, "hours": len(values), "counts": counts, "mean": mean})
    return result


def threshold_statistics(days, threshold):
    if not np.isfinite(threshold) or threshold < 0:
        raise ValueError("O limiar deve ser um número finito não negativo.")
    if not days:
        raise ValueError("Não há dias para calcular estatísticas.")
    shape = days[0]["mean"].shape
    total = np.zeros(shape, dtype=np.int32)
    streak = np.zeros(shape, dtype=np.int32)
    longest = np.zeros(shape, dtype=np.int32)
    previous = None
    for day in days:
        if previous is not None and day["date"] != previous + dt.timedelta(days=1):
            streak.fill(0)
        above = (day["counts"] == 24) & (day["mean"] > threshold)
        total += above
        streak = np.where(above, streak + 1, 0)
        longest = np.maximum(longest, streak)
        previous = day["date"]
    return total, longest
