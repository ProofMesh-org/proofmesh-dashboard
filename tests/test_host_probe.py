"""Unit tests for host CPU/memory/disk probes and traffic/bandwidth billing."""

from __future__ import annotations

import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from backend import host_probe as hp
from backend.storage import Store


class HostProbeTests(unittest.TestCase):
    def test_proc_parsers_handle_linux_formats(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            stat = root / "stat"
            stat.write_text("cpu  100 20 30 800 50 0 0 0 0 0\ncpu0 50 10 15 400 25 0 0 0 0 0\n")
            self.assertEqual(hp._read_cpu_stat(stat), (1000, 850))

            mem = root / "meminfo"
            mem.write_text(
                "MemTotal:        8000000 kB\n"
                "MemFree:          500000 kB\n"
                "MemAvailable:    3000000 kB\n"
                "SwapTotal:       2000000 kB\n"
                "SwapFree:        1500000 kB\n"
            )
            m = hp._read_meminfo(mem)
            self.assertIsNotNone(m)
            assert m is not None
            self.assertEqual(m["total_bytes"], 8000000 * 1024)
            self.assertEqual(m["used_bytes"], 5000000 * 1024)
            self.assertEqual(m["used_pct"], 62.5)
            self.assertEqual(m["swap_used_bytes"], 500000 * 1024)

            net = root / "netdev"
            net.write_text(
                "Inter-|   Receive                                                |  Transmit\n"
                " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n"
                "    lo: 99999999 100 0 0 0 0 0 0 99999999 100 0 0 0 0 0 0\n"
                "docker0: 500000 10 0 0 0 0 0 0 500000 10 0 0 0 0 0 0\n"
                "  eth0: 2000000 10 0 0 0 0 0 0 1200000 10 0 0 0 0 0 0\n"
            )
            n = hp._read_net_dev(path=net)
            self.assertEqual(n, {"interface": "eth0", "rx_bytes": 2000000, "tx_bytes": 1200000})

    def test_bandwidth_tiered_pricing(self):
        self.assertEqual(hp.bandwidth_monthly_cost_cny(1), 23.0)
        self.assertEqual(hp.bandwidth_monthly_cost_cny(5), 115.0)
        self.assertEqual(hp.bandwidth_monthly_cost_cny(6), 195.0)
        self.assertEqual(hp.bandwidth_monthly_cost_cny(10), 515.0)

    def test_summarize_billing_computes_traffic_bandwidth_and_handles_counter_reset(self):
        gib = 1024**3
        # 1 hour window, 3 intervals: 125_000 B/s (1 Mbps), 250_000 B/s (2 Mbps), then counter reset (ignored), then 125_000 B/s.
        series = [
            {"at": 1000, "cpu_pct": 12.0, "mem_pct": 50.0, "disk_pct": 70.0, "iface": "eth0", "rx_bytes": 1000, "tx_bytes": 1000, "rx_bps": 1000.0, "tx_bps": 125_000.0},
            {"at": 1060, "cpu_pct": 18.0, "mem_pct": 51.0, "disk_pct": 70.0, "iface": "eth0", "rx_bytes": 1000 + 60 * 50_000, "tx_bytes": 1000 + 60 * 125_000, "rx_bps": 50_000.0, "tx_bps": 125_000.0},
            {"at": 1120, "cpu_pct": 24.0, "mem_pct": 52.0, "disk_pct": 70.0, "iface": "eth0", "rx_bytes": 1000 + 60 * 50_000 + 60 * 100_000, "tx_bytes": 1000 + 60 * 125_000 + 60 * 250_000, "rx_bps": 100_000.0, "tx_bps": 250_000.0},
            # Simulate reboot counter reset: tx_bytes drops to 500
            {"at": 1180, "cpu_pct": 10.0, "mem_pct": 48.0, "disk_pct": 70.0, "iface": "eth0", "rx_bytes": 500, "tx_bytes": 500, "rx_bps": 0.0, "tx_bps": 0.0},
            {"at": 1240, "cpu_pct": 15.0, "mem_pct": 49.0, "disk_pct": 70.0, "iface": "eth0", "rx_bytes": 500 + 60 * 50_000, "tx_bytes": 500 + 60 * 125_000, "rx_bps": 50_000.0, "tx_bps": 125_000.0},
        ]
        latest = {
            "at": 1240,
            "hostname": "host-1",
            "os": "Linux 6.8",
            "uptime_seconds": 3600,
            "cpu": {"used_pct": 15.0, "cores": 4, "load1": 0.5, "load5": 0.4, "load15": 0.3},
            "memory": {"total_bytes": 8 * gib, "used_bytes": 4 * gib, "available_bytes": 4 * gib, "used_pct": 50.0, "swap_total_bytes": 0, "swap_used_bytes": 0},
            "disk": {"mount": "/", "total_bytes": 40 * gib, "used_bytes": 28 * gib, "free_bytes": 12 * gib, "used_pct": 70.0},
            "network": {"interface": "eth0", "rx_bytes": 500 + 60 * 50_000, "tx_bytes": 500 + 60 * 125_000, "rx_bps": 50_000.0, "tx_bps": 125_000.0},
        }
        res = hp.summarize_billing(series, latest, window_key="1h", window_seconds=3600)
        self.assertEqual(res["observed_seconds"], 180)
        self.assertEqual(res["traffic_billing"]["window_tx_bytes"], 60 * (125_000 + 250_000 + 125_000))
        self.assertEqual(res["bandwidth_billing"]["peak_tx_mbps"], 2.0)
        self.assertEqual(res["bandwidth_billing"]["recommended_mbps"], 2)
        self.assertEqual(res["bandwidth_billing"]["peak_month_cost_cny"], 46.0)
        self.assertIn(res["recommendation"]["mode"], ("traffic", "bandwidth"))
        self.assertEqual(len(res["series"]), 5)

    def test_bandwidth_tiers_use_unrounded_rates(self):
        for rate, expected, price in ((625_000, 5, 115), (625_001, 6, 195)):
            with self.subTest(bytes_per_second=rate):
                rows = [
                    {"at": t, "iface": "eth0", "tx_bytes": t * rate, "rx_bytes": 0}
                    for t in (0, 60)
                ]
                report = hp.summarize_billing(
                    rows, {"at": 60}, window_key="1h", window_seconds=3600
                )
                bw = report["bandwidth_billing"]
                self.assertEqual(bw["recommended_mbps"], expected)
                self.assertEqual(bw["p95_recommended_mbps"], expected)
                self.assertEqual(bw["peak_month_cost_cny"], price)
                self.assertEqual(bw["p95_month_cost_cny"], price)

    def test_p95_interpolation_distinguishes_exact_tier_from_one_extra_byte(self):
        # 11 rates: ten at 0.95 Mbps and one at 9.05 Mbps. The 95th
        # percentile is the midpoint, exactly 5 Mbps before the extra byte.
        for extra, tier, price in ((0, 5, 115), (1, 6, 195)):
            with self.subTest(extra_bytes=extra):
                rows = [
                    {
                        "at": i * 30,
                        "iface": "eth0",
                        "tx_bytes": i * 3_562_500,
                        "rx_bytes": 0,
                    }
                    for i in range(11)
                ]
                rows.append(
                    {
                        **rows[-1],
                        "at": 330,
                        "tx_bytes": rows[-1]["tx_bytes"] + 33_937_500 + extra,
                    }
                )
                report = hp.summarize_billing(
                    rows, {"at": 330}, window_key="1h", window_seconds=3600
                )
                bw = report["bandwidth_billing"]
                self.assertEqual(bw["p95_tx_mbps"], 5.0)
                self.assertEqual(bw["p95_recommended_mbps"], tier)
                self.assertEqual(bw["p95_month_cost_cny"], price)

    def test_only_valid_intervals_contribute_to_billed_rates(self):
        def row(t, iface, count):
            return {
                "at": t,
                "iface": iface,
                "tx_bytes": count,
                "rx_bytes": count,
                "tx_bps": 12_500_000,
            }

        rows = [
            row(-30, "eth0", 0),
            row(0, "eth0", 100_000_000),
            row(60, "eth0", 0),  # reset
            row(120, "eth1", 500),  # interface change
            row(180, "eth1", 500),  # measured zero
            row(240, "eth1", 15_000_500),
            row(300, "eth1", None),  # missing counter breaks both adjacent pairs
            row(360, "eth1", 50_000_000),
            row(3601, "eth1", 200_000_000),
        ]
        report = hp.summarize_billing(
            rows, {"at": 3600}, window_key="1h", window_seconds=3600
        )
        self.assertEqual(report["observed_seconds"], 120)
        self.assertEqual(report["traffic_billing"]["window_tx_bytes"], 15_000_000)
        bw = report["bandwidth_billing"]
        self.assertEqual(bw["peak_tx_mbps"], 2)
        self.assertEqual(bw["p95_tx_mbps"], 1.9)
        self.assertEqual(bw["avg_tx_mbps"], 1)

    def test_chart_keeps_right_closed_buckets_for_every_probe_window(self):
        for key, (seconds, step) in hp.PROBE_WINDOWS.items():
            with self.subTest(window=key):
                rows = [
                    {"at": t, "iface": "eth0", "tx_bytes": t * 100, "rx_bytes": 0}
                    for t in range(0, seconds + 1, step // 2)
                ]
                report = hp.summarize_billing(
                    rows, {"at": seconds}, window_key=key, window_seconds=seconds
                )
                self.assertEqual(report["observed_seconds"], seconds)
                self.assertEqual(
                    report["traffic_billing"]["window_tx_bytes"], seconds * 100
                )
                self.assertEqual(
                    [point["at"] for point in report["series"]],
                    list(range(0, seconds + 1, step)),
                )

    def test_storage_host_probe_roundtrip_and_expiry(self):
        with tempfile.TemporaryDirectory() as td:
            path = str(Path(td) / "ops.sqlite")
            with closing(Store(path)) as store:
                store.record_host_probe({"at": 100, "cpu_pct": 10.0, "tx_bytes": 1000})
                store.record_host_probe({"at": 160, "cpu_pct": 20.0, "tx_bytes": 2000})
                rows = store.host_probe_series(100, 200, 60)
                self.assertEqual([r["at"] for r in rows], [100, 160])
                self.assertEqual(rows[1]["tx_bytes"], 2000)
                # Advance past 7 days -> old rows expire.
                store.record_host_probe({"at": 7 * 86400 + 500, "cpu_pct": 5.0, "tx_bytes": 5000})
                rows_after = store.host_probe_series(0, 7 * 86400 + 500, 60)
                self.assertEqual([r["at"] for r in rows_after], [7 * 86400 + 500])


if __name__ == "__main__":
    unittest.main()
