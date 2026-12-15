import datetime as dt
import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
from netCDF4 import Dataset, date2num

from scripts.build_cams_layer import build, merge_frames
from src.cams_metrics import daily_means, threshold_statistics
from src.cams_processor import Frame, UTC, read_frame


def make_file(directory, cycle, step, values=None):
    name = f"z_cams_c_ecmf_{cycle:%Y%m%d%H%M%S}_prod_fc_sfc_{step:03d}_pm2p5.nc"
    path = directory / name
    with Dataset(path, "w") as ds:
        for dimension, size in (("time", 1), ("latitude", 4), ("longitude", 5)):
            ds.createDimension(dimension, size)
        time = ds.createVariable("time", "f8", ("time",))
        time.units = "hours since 1900-01-01 00:00:00"
        time[:] = [date2num((cycle + dt.timedelta(hours=step)).replace(tzinfo=None), time.units)]
        ds.createVariable("latitude", "f4", ("latitude",))[:] = [5.6, 5.2, 4.8, 4.4]
        ds.createVariable("longitude", "f4", ("longitude",))[:] = [285.2, 285.6, 286, 286.4, 286.8]
        pm = ds.createVariable("pm2p5", "f8", ("time", "latitude", "longitude"), fill_value=-9999)
        pm.units = "kg m**-3"
        pm[0, :, :] = np.asarray(values if values is not None else np.arange(20).reshape(4, 5)) * 1e-9
    return path


class CamsProcessorTests(unittest.TestCase):
    def test_reads_crops_reorders_and_converts(self):
        with tempfile.TemporaryDirectory() as temp:
            path = make_file(Path(temp), dt.datetime(2026, 12, 14, tzinfo=UTC), 0)
            latitude, longitude, frame = read_frame(path)
            np.testing.assert_allclose(latitude, [5.6, 5.2, 4.8, 4.4])
            np.testing.assert_allclose(longitude, [-74.8, -74.4, -74, -73.6, -73.2])
            np.testing.assert_allclose(frame.values, np.arange(20).reshape(4, 5), rtol=1e-7)
            self.assertEqual(frame.time, dt.datetime(2026, 12, 14, tzinfo=UTC))

    def test_global_grid_crops_all_four_bounds(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "z_cams_c_ecmf_20261214000000_prod_fc_sfc_000_pm2p5.nc"
            with Dataset(path, "w") as ds:
                for name, size in (("time", 1), ("latitude", 451), ("longitude", 900)):
                    ds.createDimension(name, size)
                time = ds.createVariable("time", "f8", ("time",))
                time.units = "hours since 2026-12-14 00:00:00"
                time[:] = [0]
                ds.createVariable("latitude", "f4", ("latitude",))[:] = np.linspace(90, -90, 451)
                ds.createVariable("longitude", "f4", ("longitude",))[:] = np.arange(900) * 0.4
                pm = ds.createVariable("pm2p5", "f4", ("time", "latitude", "longitude"))
                pm.units = "kg m**-3"
                pm[:] = 1e-9
            lat, lon, frame = read_frame(path)
            self.assertEqual(frame.values.shape, (201, 175))
            np.testing.assert_allclose([lat[0], lat[-1], lon[0], lon[-1]], [20.0, -60.0, -94.8, -25.2])
            np.testing.assert_allclose(frame.values, 1, rtol=1e-6)

    def test_local_days_partial_coverage_and_consecutive_gaps(self):
        start = dt.datetime(2026, 1, 1, 4, tzinfo=UTC)
        frames = [Frame(start + dt.timedelta(hours=i), start, np.array([20.0, np.nan if i == 0 else 30.0]))
                  for i in range(48)]
        frames.extend(Frame(dt.datetime(2026, 1, 4, 4, tzinfo=UTC) + dt.timedelta(hours=i),
                            start, np.array([40.0, 40.0])) for i in range(24))
        frames.append(Frame(dt.datetime(2026, 1, 6, 4, tzinfo=UTC), start, np.array([40.0, 40.0])))
        days = daily_means(list(reversed(frames)))
        self.assertEqual([str(day["date"]) for day in days],
                         ["2026-01-01", "2026-01-02", "2026-01-04", "2026-01-06"])
        self.assertEqual(days[0]["counts"].tolist(), [24, 23])
        np.testing.assert_allclose(days[0]["mean"], [20, 30])
        total, longest = threshold_statistics(days, 15)
        self.assertEqual(total.tolist(), [3, 2])
        self.assertEqual(longest.tolist(), [2, 1])
        before_midnight = Frame(dt.datetime(2026, 1, 2, 3, tzinfo=UTC), start, np.array([1.0]))
        after_midnight = Frame(dt.datetime(2026, 1, 2, 4, tzinfo=UTC), start, np.array([3.0]))
        self.assertEqual([str(day["date"]) for day in daily_means([after_midnight, before_midnight])],
                         ["2026-01-01", "2026-01-02"])

    def test_newest_cycle_and_conflicting_duplicates(self):
        time = dt.datetime(2026, 12, 14, 12, tzinfo=UTC)
        old = Frame(time, time - dt.timedelta(hours=12), np.array([2.0]))
        new = Frame(time, time, np.array([3.0]))
        self.assertEqual(merge_frames([new], [old])[0].values[0], 3.0)
        with self.assertRaisesRegex(ValueError, "conflitantes"):
            merge_frames([new], [Frame(time, time, np.array([4.0]))])

    def test_build_accumulates_and_trims_history(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            inputs = root / "input"
            inputs.mkdir()
            output = root / "output"
            first = make_file(inputs, dt.datetime(2026, 1, 1, 12, tzinfo=UTC), 0)
            initial = build(inputs, output, [15.0, 25.0])
            self.assertEqual(initial["days"][0]["hours_available"], 1)
            self.assertEqual(initial["valid_days"], [0] * 20)
            self.assertEqual(initial["thresholds"][0]["days_above"], [0] * 20)
            saved = output / initial["days"][0]["hourly_file"]
            self.assertTrue(saved.exists())
            first.unlink()
            second = make_file(inputs, dt.datetime(2026, 1, 2, 12, tzinfo=UTC), 0)
            updated = build(inputs, output, [15.0])
            self.assertEqual([day["date"] for day in updated["days"]], ["2026-01-01", "2026-01-02"])
            second.unlink()
            make_file(inputs, dt.datetime(2026, 4, 5, 12, tzinfo=UTC), 0)
            updated = build(inputs, output, [15.0])
            self.assertEqual([day["date"] for day in updated["days"]], ["2026-04-05"])
            self.assertFalse(saved.exists())
            self.assertEqual(json.loads((output / "pm25.json").read_text(encoding="utf-8")), updated)

    def test_rejects_bad_units_and_missing_input(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with self.assertRaisesRegex(ValueError, "Nenhum arquivo"):
                build(root, root / "output", [15.0])
            path = make_file(root, dt.datetime(2026, 1, 1, tzinfo=UTC), 0)
            with Dataset(path, "a") as ds:
                ds.variables["pm2p5"].units = "ug/m3"
            with self.assertRaisesRegex(ValueError, "Unidade"):
                read_frame(path)


if __name__ == "__main__":
    unittest.main()
