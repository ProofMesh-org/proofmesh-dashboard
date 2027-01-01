"""Lightweight host CPU/memory/disk probe and network traffic/bandwidth billing."""

from __future__ import annotations

import math
import os
import platform
import socket
import time
from fractions import Fraction
from pathlib import Path
from typing import Any

_IGNORED_IFACE_PREFIXES = (
    "lo",
    "docker",
    "br-",
    "veth",
    "virbr",
    "wg",
    "tailscale",
    "cni",
    "flannel",
    "cali",
    "tun",
    "tap",
)

PROBE_WINDOWS: dict[str, tuple[int, int]] = {
    "15m": (900, 30),
    "1h": (3600, 60),
    "6h": (21600, 300),
    "24h": (86400, 900),
    "168h": (604800, 3600),
}

_GIB = 1024**3
_MIB = 1024**2
_SECONDS_PER_MONTH = 30 * 86400


def _read_cpu_stat(path: Path = Path("/proc/stat")) -> tuple[int, int] | None:
    try:
        first = path.read_text(encoding="ascii", errors="ignore").splitlines()[0]
    except OSError:
        return None
    parts = first.split()
    if len(parts) < 5 or parts[0] != "cpu":
        return None
    try:
        nums = [int(x) for x in parts[1:]]
    except ValueError:
        return None
    idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
    total = sum(nums)
    return total, idle


def _read_meminfo(path: Path = Path("/proc/meminfo")) -> dict[str, Any] | None:
    try:
        text = path.read_text(encoding="ascii", errors="ignore")
    except OSError:
        return None
    values: dict[str, int] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, rest = line.split(":", 1)
        tokens = rest.strip().split()
        if not tokens:
            continue
        try:
            amount = int(tokens[0])
        except ValueError:
            continue
        unit = tokens[1].lower() if len(tokens) > 1 else ""
        values[key.strip()] = amount * 1024 if unit == "kb" else amount
    total = values.get("MemTotal")
    if not total or total <= 0:
        return None
    available = values.get("MemAvailable")
    if available is None:
        available = (
            values.get("MemFree", 0)
            + values.get("Buffers", 0)
            + values.get("Cached", 0)
        )
    available = max(0, min(total, available))
    used = max(0, total - available)
    swap_total = max(0, values.get("SwapTotal", 0))
    swap_free = max(0, min(swap_total, values.get("SwapFree", 0)))
    return {
        "total_bytes": total,
        "used_bytes": used,
        "available_bytes": available,
        "used_pct": round(used * 100.0 / total, 1),
        "swap_total_bytes": swap_total,
        "swap_used_bytes": max(0, swap_total - swap_free),
    }


def _read_disk(mount: str = "/") -> dict[str, Any] | None:
    if not hasattr(os, "statvfs"):
        return None
    try:
        st = os.statvfs(mount)
    except OSError:
        return None
    total = st.f_blocks * st.f_frsize
    if total <= 0:
        return None
    free = st.f_bavail * st.f_frsize
    used = max(0, (st.f_blocks - st.f_bfree) * st.f_frsize)
    return {
        "mount": mount,
        "total_bytes": total,
        "used_bytes": used,
        "free_bytes": free,
        "used_pct": round(used * 100.0 / total, 1),
    }


def _read_net_dev(
    preferred_iface: str | None = None, path: Path = Path("/proc/net/dev")
) -> dict[str, Any] | None:
    try:
        lines = path.read_text(encoding="ascii", errors="ignore").splitlines()
    except OSError:
        return None
    entries: dict[str, tuple[int, int]] = {}
    for line in lines[2:]:
        if ":" not in line:
            continue
        iface, rest = line.split(":", 1)
        iface = iface.strip()
        cols = rest.split()
        if len(cols) < 10:
            continue
        try:
            rx_bytes = int(cols[0])
            tx_bytes = int(cols[8])
        except ValueError:
            continue
        entries[iface] = (rx_bytes, tx_bytes)
    if not entries:
        return None
    if preferred_iface and preferred_iface in entries:
        iface = preferred_iface
    else:
        candidates = [
            (name, counters)
            for name, counters in entries.items()
            if not name.startswith(_IGNORED_IFACE_PREFIXES)
        ]
        pool = candidates if candidates else list(entries.items())
        iface = max(pool, key=lambda item: (item[1][1], item[1][0]))[0]
    rx_bytes, tx_bytes = entries[iface]
    return {"interface": iface, "rx_bytes": rx_bytes, "tx_bytes": tx_bytes}


def _read_loadavg() -> tuple[float | None, float | None, float | None]:
    if not hasattr(os, "getloadavg"):
        return None, None, None
    try:
        l1, l5, l15 = os.getloadavg()
        return round(l1, 2), round(l5, 2), round(l15, 2)
    except OSError:
        return None, None, None


def _read_uptime_seconds(path: Path = Path("/proc/uptime")) -> int | None:
    try:
        first = path.read_text(encoding="ascii", errors="ignore").split()[0]
        return max(0, int(float(first)))
    except (OSError, ValueError, IndexError):
        return None


def _percentile(values: list[Fraction], pct: int) -> Fraction:
    """Interpolate exact rates so a tier boundary cannot drift before ceil()."""
    if not values:
        return Fraction(0)
    ordered = sorted(values)
    lo, remainder = divmod((len(ordered) - 1) * pct, 100)
    if not remainder:
        return ordered[lo]
    return ordered[lo] + (ordered[lo + 1] - ordered[lo]) * Fraction(remainder, 100)


def bandwidth_monthly_cost_cny(
    mbps: int, *, tier1_cny: float = 23.0, tier2_cny: float = 80.0
) -> float:
    """Estimate monthly fixed-bandwidth fee (Aliyun CN tiered model: <=5M @ 23, >5M @ 80)."""
    m = max(0, int(mbps))
    if m <= 5:
        return round(m * tier1_cny, 2)
    return round(5 * tier1_cny + (m - 5) * tier2_cny, 2)


def _float_env(env: dict[str, str], key: str, default: float) -> float:
    raw = env.get(key)
    if raw is None or not str(raw).strip():
        return default
    try:
        val = float(raw)
        return val if math.isfinite(val) and val >= 0 else default
    except ValueError:
        return default


class HostProbeSampler:
    """Stateful sampler turning Linux /proc counters into rates and probe snapshots."""

    def __init__(self, env: dict[str, str] | None = None):
        env = dict(os.environ) if env is None else dict(env)
        self.disk_mount = env.get("PM_PROBE_DISK_PATH", "/") or "/"
        self.preferred_iface = (env.get("PM_PROBE_NET_IFACE") or "").strip() or None
        self.traffic_price_cny = _float_env(env, "PM_TRAFFIC_PRICE_CNY", 0.80)
        self.bw_tier1_cny = _float_env(env, "PM_BANDWIDTH_TIER1_CNY", 23.0)
        self.bw_tier2_cny = _float_env(env, "PM_BANDWIDTH_TIER2_CNY", 80.0)
        self._prev_cpu: tuple[int, int] | None = None
        self._prev_net: tuple[str, int, int, float] | None = None

    def sample(self, at: int | None = None, *, prime_delay: float = 0.08) -> dict[str, Any]:
        """Collect one host probe sample (CPU %, memory, disk, NIC counters & rates)."""
        ts_int = int(time.time()) if at is None else int(at)
        now_mono = time.monotonic()

        cpu_now = _read_cpu_stat()
        net_now = _read_net_dev(self.preferred_iface)
        if (self._prev_cpu is None and cpu_now is not None) or (
            self._prev_net is None and net_now is not None
        ):
            # Take a brief initial delta so the very first UI render already has live rates.
            if prime_delay > 0:
                self._prev_cpu = cpu_now
                if net_now is not None:
                    self._prev_net = (
                        net_now["interface"],
                        net_now["rx_bytes"],
                        net_now["tx_bytes"],
                        now_mono,
                    )
                time.sleep(prime_delay)
                now_mono = time.monotonic()
                cpu_now = _read_cpu_stat()
                net_now = _read_net_dev(self.preferred_iface)

        cpu_pct: float | None = None
        if cpu_now is not None:
            if self._prev_cpu is not None:
                d_total = cpu_now[0] - self._prev_cpu[0]
                d_idle = cpu_now[1] - self._prev_cpu[1]
                if d_total > 0:
                    busy = max(0, d_total - max(0, d_idle))
                    cpu_pct = round(min(100.0, busy * 100.0 / d_total), 1)
            self._prev_cpu = cpu_now

        rx_bps: float | None = None
        tx_bps: float | None = None
        iface: str | None = None
        rx_bytes: int | None = None
        tx_bytes: int | None = None
        if net_now is not None:
            iface = net_now["interface"]
            rx_bytes = net_now["rx_bytes"]
            tx_bytes = net_now["tx_bytes"]
            if self._prev_net is not None and self._prev_net[0] == iface:
                dt = now_mono - self._prev_net[3]
                if dt > 0.01:
                    d_rx = rx_bytes - self._prev_net[1]
                    d_tx = tx_bytes - self._prev_net[2]
                    rx_bps = round(d_rx / dt, 1) if d_rx >= 0 else 0.0
                    tx_bps = round(d_tx / dt, 1) if d_tx >= 0 else 0.0
            self._prev_net = (iface, rx_bytes, tx_bytes, now_mono)

        mem = _read_meminfo()
        disk = _read_disk(self.disk_mount)
        load1, load5, load15 = _read_loadavg()
        return {
            "at": ts_int,
            "hostname": socket.gethostname()[:64],
            "os": f"{platform.system()} {platform.release()}"[:64],
            "uptime_seconds": _read_uptime_seconds(),
            "cpu": {
                "used_pct": cpu_pct,
                "cores": os.cpu_count() or 1,
                "load1": load1,
                "load5": load5,
                "load15": load15,
            },
            "memory": mem,
            "disk": disk,
            "network": {
                "interface": iface,
                "rx_bytes": rx_bytes,
                "tx_bytes": tx_bytes,
                "rx_bps": rx_bps,
                "tx_bps": tx_bps,
            },
        }


def compact_probe_row(sample: dict[str, Any]) -> dict[str, Any]:
    """Flatten a full probe sample to the compact dict stored in SQLite."""
    cpu = sample.get("cpu") or {}
    mem = sample.get("memory") or {}
    disk = sample.get("disk") or {}
    net = sample.get("network") or {}
    return {
        "at": int(sample["at"]),
        "cpu_pct": cpu.get("used_pct"),
        "mem_pct": mem.get("used_pct"),
        "disk_pct": disk.get("used_pct"),
        "iface": net.get("interface"),
        "rx_bytes": net.get("rx_bytes"),
        "tx_bytes": net.get("tx_bytes"),
        "rx_bps": net.get("rx_bps"),
        "tx_bps": net.get("tx_bps"),
    }


def summarize_billing(
    series: list[dict[str, Any]],
    latest: dict[str, Any],
    *,
    window_key: str,
    window_seconds: int,
    traffic_price_cny: float = 0.80,
    bw_tier1_cny: float = 23.0,
    bw_tier2_cny: float = 80.0,
) -> dict[str, Any]:
    """Build traffic billing, bandwidth billing, and time-series payload for #fleet."""
    end = latest["at"]
    start = end - window_seconds
    step = PROBE_WINDOWS[window_key][1]
    buckets: dict[int, dict[str, Any]] = {}
    tx_mbps_samples: list[Fraction] = []
    rx_mbps_samples: list[float] = []
    window_tx_bytes = 0
    window_rx_bytes = 0
    observed_seconds = 0

    previous = None
    for row in series:
        at = row.get("at")
        if type(at) is not int or not start <= at <= end:
            continue
        if previous is not None and at <= previous["at"]:
            continue

        # Bill only whole, consecutive intervals on the same NIC. A baseline,
        # reset or interface switch has no interval rate, even if the sampler
        # supplied a separate instantaneous reading.
        tx_mbps = rx_mbps = None
        iface = row.get("iface")
        if previous is not None and iface and iface == previous.get("iface"):
            tx, rx = row.get("tx_bytes"), row.get("rx_bytes")
            old_tx, old_rx = previous.get("tx_bytes"), previous.get("rx_bytes")
            if (
                all(type(v) is int and v >= 0 for v in (tx, rx, old_tx, old_rx))
                and tx >= old_tx
                and rx >= old_rx
            ):
                dt = at - previous["at"]
                d_tx, d_rx = tx - old_tx, rx - old_rx
                window_tx_bytes += d_tx
                window_rx_bytes += d_rx
                observed_seconds += dt
                tx_mbps = Fraction(d_tx * 8, dt * 1_000_000)
                rx_mbps = d_rx * 8 / (dt * 1_000_000)
                tx_mbps_samples.append(tx_mbps)
                rx_mbps_samples.append(rx_mbps)
        previous = row

        # The chart keeps only the last observation of each right-closed
        # bucket. Its resolution must not hide resets or peaks from billing.
        bucket = (at - start + step - 1) // step
        buckets[bucket] = {
            "at": at,
            "cpu_pct": row.get("cpu_pct"),
            "mem_pct": row.get("mem_pct"),
            "disk_pct": row.get("disk_pct"),
            "tx_mbps": round(float(tx_mbps), 3) if tx_mbps is not None else None,
            "rx_mbps": round(rx_mbps, 3) if rx_mbps is not None else None,
        }

    points = list(buckets.values())
    net = latest.get("network") or {}
    cur_tx_bps = net.get("tx_bps")
    cur_rx_bps = net.get("rx_bps")
    cur_tx_mbps = round(cur_tx_bps * 8.0 / 1_000_000.0, 3) if isinstance(cur_tx_bps, (int, float)) else 0.0
    cur_rx_mbps = round(cur_rx_bps * 8.0 / 1_000_000.0, 3) if isinstance(cur_rx_bps, (int, float)) else 0.0

    if not tx_mbps_samples and isinstance(cur_tx_bps, (int, float)):
        tx_mbps_samples.append(Fraction(cur_tx_bps) * 8 / 1_000_000)
    if not rx_mbps_samples and isinstance(cur_rx_bps, (int, float)):
        rx_mbps_samples.append(cur_rx_mbps)

    if observed_seconds > 0:
        avg_tx_bps = window_tx_bytes / observed_seconds
        avg_rx_bps = window_rx_bytes / observed_seconds
    else:
        avg_tx_bps = float(cur_tx_bps) if isinstance(cur_tx_bps, (int, float)) else 0.0
        avg_rx_bps = float(cur_rx_bps) if isinstance(cur_rx_bps, (int, float)) else 0.0

    avg_tx_mbps = round(avg_tx_bps * 8.0 / 1_000_000.0, 3)
    avg_rx_mbps = round(avg_rx_bps * 8.0 / 1_000_000.0, 3)
    # Round only for display, after selecting the whole-Mbps tiers.
    p95_tx_mbps = _percentile(tx_mbps_samples, 95)
    peak_tx_mbps = max(tx_mbps_samples, default=Fraction(0))
    peak_rx_mbps = round(max(rx_mbps_samples) if rx_mbps_samples else cur_rx_mbps, 3)

    window_tx_gib = window_tx_bytes / _GIB
    window_rx_gib = window_rx_bytes / _GIB
    tx_gib_per_hour = (avg_tx_bps * 3600.0) / _GIB
    projected_tx_gib_per_day = tx_gib_per_hour * 24.0
    projected_tx_gib_per_month = (avg_tx_bps * _SECONDS_PER_MONTH) / _GIB

    window_cost_cny = round(window_tx_gib * traffic_price_cny, 4)
    projected_traffic_month_cny = round(projected_tx_gib_per_month * traffic_price_cny, 2)

    peak_recommended_mbps = max(1, math.ceil(peak_tx_mbps))
    p95_recommended_mbps = max(1, math.ceil(p95_tx_mbps))
    peak_bw_month_cny = bandwidth_monthly_cost_cny(
        peak_recommended_mbps, tier1_cny=bw_tier1_cny, tier2_cny=bw_tier2_cny
    )
    p95_bw_month_cny = bandwidth_monthly_cost_cny(
        p95_recommended_mbps, tier1_cny=bw_tier1_cny, tier2_cny=bw_tier2_cny
    )

    if projected_traffic_month_cny <= peak_bw_month_cny:
        recommended_mode = "traffic"
        monthly_savings_cny = round(peak_bw_month_cny - projected_traffic_month_cny, 2)
    else:
        recommended_mode = "bandwidth"
        monthly_savings_cny = round(projected_traffic_month_cny - peak_bw_month_cny, 2)

    return {
        "at": latest.get("at"),
        "window": window_key,
        "window_seconds": window_seconds,
        "observed_seconds": observed_seconds,
        "samples": len(points),
        "available": latest.get("memory") is not None or latest.get("disk") is not None,
        "host": {
            "hostname": latest.get("hostname"),
            "os": latest.get("os"),
            "uptime_seconds": latest.get("uptime_seconds"),
            "interface": net.get("interface"),
        },
        "probes": {
            "cpu": latest.get("cpu"),
            "memory": latest.get("memory"),
            "disk": latest.get("disk"),
        },
        "traffic_billing": {
            "window_tx_bytes": window_tx_bytes,
            "window_rx_bytes": window_rx_bytes,
            "window_tx_mib": round(window_tx_bytes / _MIB, 2),
            "window_rx_mib": round(window_rx_bytes / _MIB, 2),
            "window_tx_gib": round(window_tx_gib, 4),
            "window_rx_gib": round(window_rx_gib, 4),
            "total_tx_bytes": net.get("tx_bytes"),
            "total_rx_bytes": net.get("rx_bytes"),
            "tx_gib_per_hour": round(tx_gib_per_hour, 4),
            "projected_gib_per_day": round(projected_tx_gib_per_day, 2),
            "projected_gib_per_month": round(projected_tx_gib_per_month, 2),
            "unit_price_cny_per_gib": traffic_price_cny,
            "window_cost_cny": window_cost_cny,
            "projected_month_cost_cny": projected_traffic_month_cny,
        },
        "bandwidth_billing": {
            "current_tx_mbps": cur_tx_mbps,
            "current_rx_mbps": cur_rx_mbps,
            "avg_tx_mbps": avg_tx_mbps,
            "avg_rx_mbps": avg_rx_mbps,
            "p95_tx_mbps": round(float(p95_tx_mbps), 3),
            "peak_tx_mbps": round(float(peak_tx_mbps), 3),
            "peak_rx_mbps": peak_rx_mbps,
            "recommended_mbps": peak_recommended_mbps,
            "p95_recommended_mbps": p95_recommended_mbps,
            "tier1_cny_per_mbps": bw_tier1_cny,
            "tier2_cny_per_mbps": bw_tier2_cny,
            "peak_month_cost_cny": peak_bw_month_cny,
            "p95_month_cost_cny": p95_bw_month_cny,
        },
        "recommendation": {
            "mode": recommended_mode,
            "monthly_savings_cny": monthly_savings_cny,
        },
        "series": points,
    }


def demo_host_probe_snapshot(at: int) -> dict[str, Any]:
    """Deterministic realistic probe sample for demo mode."""
    phase = (at % 3600) / 3600.0 * math.tau
    cpu_pct = round(18.0 + 9.5 * math.sin(phase) + 4.0 * math.cos(phase * 3), 1)
    mem_total = 8 * _GIB
    mem_used = int(mem_total * (0.51 + 0.03 * math.sin(phase * 0.5)))
    disk_total = 40 * _GIB
    disk_used = int(disk_total * 0.745)
    tx_bps = round(340_000.0 + 180_000.0 * (0.5 + 0.5 * math.sin(phase * 2)), 1)
    rx_bps = round(1_250_000.0 + 420_000.0 * (0.5 + 0.5 * math.cos(phase * 1.5)), 1)
    base_tx = 34_000_000_000 + max(0, at - 1_700_000_000) * 42_000
    base_rx = 198_000_000_000 + max(0, at - 1_700_000_000) * 145_000
    return {
        "at": at,
        "hostname": "proofmesh-demo-prod",
        "os": "Linux 6.8.0 (demo)",
        "uptime_seconds": 432_100,
        "cpu": {
            "used_pct": cpu_pct,
            "cores": 4,
            "load1": round(0.45 + 0.35 * abs(math.sin(phase)), 2),
            "load5": 0.58,
            "load15": 0.62,
        },
        "memory": {
            "total_bytes": mem_total,
            "used_bytes": mem_used,
            "available_bytes": mem_total - mem_used,
            "used_pct": round(mem_used * 100.0 / mem_total, 1),
            "swap_total_bytes": 0,
            "swap_used_bytes": 0,
        },
        "disk": {
            "mount": "/",
            "total_bytes": disk_total,
            "used_bytes": disk_used,
            "free_bytes": disk_total - disk_used,
            "used_pct": round(disk_used * 100.0 / disk_total, 1),
        },
        "network": {
            "interface": "eth0",
            "rx_bytes": int(base_rx),
            "tx_bytes": int(base_tx),
            "rx_bps": rx_bps,
            "tx_bps": tx_bps,
        },
    }


def demo_host_probe_series(start: int, end: int, step: int) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    t = start
    while t < end:
        rows.append(compact_probe_row(demo_host_probe_snapshot(t)))
        t += step
    rows.append(compact_probe_row(demo_host_probe_snapshot(end)))
    return rows
