import unittest
from copy import deepcopy

from backend.tools import tools


def rows(cards):
    return {
        card["key"]: {row["label"]: row["value"] for row in card["rows"]}
        for card in cards
    }


class ToolsTests(unittest.TestCase):
    def test_host_scalars_only(self):
        hidden = "sensitive-example"
        raw = {
            "runtime": {
                "version": "4.2.1-demo",
                "commit": "abCDEF012345",
                "capabilities": ["admin", hidden],
                "public_dashboard": False,
                "github_login": True,
                "endpoints": {"private": hidden},
            },
            "settings": {
                "planner_can_create_tasks": {
                    "value": False,
                    "startup": True,
                    "overridden": True,
                    "version": 0,
                },
                "api_token": {"value": hidden},
            },
            "overview": {
                "config": {"deployment": [["地址", hidden]], "persistent": True},
                "github": {
                    "requests": [{"login": hidden}],
                    "legacy": [{"token_hint": hidden}],
                },
            },
            "pool": {
                "online_workers": 0,
                "total_workers": 3,
                "verifier_mode": "remote",
                "jobs": {"QUEUED": 1234, "CLAIMED": 0, hidden: 42},
                "workers": [{"member_id": hidden, "worker_id": hidden}],
            },
        }
        original = deepcopy(raw)
        cards = tools(raw)
        data = rows(cards)
        self.assertEqual(raw, original)
        self.assertNotIn(hidden, repr(cards))
        self.assertEqual(data["runtime"]["Host 版本"], "4.2.1-demo")
        self.assertEqual(data["runtime"]["构建提交"], "abcdef01")
        self.assertEqual(data["runtime"]["接口能力"], "2 项")
        self.assertEqual(data["settings"]["成员 Planner 建题"], "关闭")
        self.assertEqual(data["settings"]["配置版本"], "0")
        self.assertEqual(data["overview"]["GitHub 申请记录"], "1 条")
        self.assertEqual(data["pool"]["在线节点"], "0 个")
        self.assertEqual(data["pool"]["排队作业"], "1,234 项")
        for card in cards:
            self.assertEqual(set(card), {"key", "title", "rows"})
            for row in card["rows"]:
                self.assertEqual(set(row), {"label", "value"})
                self.assertIsInstance(row["value"], str)

    def test_missing_or_invalid_fields_do_not_turn_into_counts(self):
        self.assertEqual(tools({}), [])
        self.assertEqual(
            tools(
                {
                    "runtime": {
                        "version": "4.2.1-secret",
                        "commit": "ABCDEF12\n",
                        "github_login": 1,
                    },
                    "pool": {
                        "online_workers": True,
                        "total_workers": -1,
                        "jobs": {"QUEUED": "4"},
                    },
                    "settings": {
                        "planner_can_create_tasks": {"value": "false", "version": 3.5}
                    },
                    "overview": {"github": {"requests": "private"}},
                    "health": {"scanned_age_seconds": -1, "open_gaps": 3},
                    "reflux": {"records": {}, "threshold_seconds": float("inf")},
                    "breaker": {"tripped_tasks": [], "paused_population": ["private"]},
                    "goldbach": {
                        "mode": [],
                        "submit_format": "private",
                        "candidates": None,
                    },
                    "errors": {"health": "private"},
                }
            ),
            [],
        )

    def test_retired_host_does_not_imply_adapter_health(self):
        raw = {
            "errors": dict.fromkeys(
                ("goldbach", "health", "reflux", "breaker"), "retired"
            ),
            "reflux": {"records": []},
        }
        data = rows(tools(raw))
        self.assertEqual(set(data), {"goldbach"})
        self.assertEqual(data["goldbach"]["独立适配器"], "本面板未接入")

    def test_legacy_host_snapshots(self):
        hidden = "private-example"
        cards = tools(
            {
                "goldbach": {
                    "mode": "before_submit",
                    "submit_format": "source",
                    "account": hidden,
                    "candidates": [hidden],
                    "preflight_candidates": [],
                },
                "health": {
                    "scanned_age_seconds": 45.8,
                    "open_gaps": 7,
                    "missing_total": 1,
                    "last_error": hidden,
                    "created_last_24h": 2,
                    "paused_last_24h": 0,
                },
                "reflux": {
                    "scanned_age_seconds": -1,
                    "threshold_seconds": 7200.0,
                    "records": [{"task_id": hidden, "recommended_action": hidden}],
                },
                "breaker": {
                    "tripped_tasks": {hidden: {}},
                    "paused_population": {
                        "paused_total": 2,
                        "paused_task_ids": [hidden],
                    },
                },
            }
        )
        data = rows(cards)
        self.assertNotIn(hidden, repr(cards))
        self.assertEqual(data["goldbach"]["候选任务"], "1 项")
        self.assertEqual(data["goldbach"]["预检通过"], "0 项")
        self.assertEqual(data["health"]["距上次成功扫描"], "45 秒")
        self.assertEqual(data["health"]["近 24 小时新增"], "2 项")
        self.assertNotIn("距上次成功扫描", data["reflux"])
        self.assertEqual(data["reflux"]["拥堵阈值"], "7,200 秒")
        self.assertEqual(data["breaker"]["触发熔断"], "1 项")
        self.assertEqual(data["breaker"]["暂停任务"], "2 项")

    def test_no_successful_scan_does_not_imply_zero_backlog(self):
        empty = {"scanned_at": 0.0, "scanned_age_seconds": -1}
        data = rows(
            tools(
                {
                    "health": {**empty, "open_gaps": 0, "created_last_24h": 3},
                    "reflux": {**empty, "records": []},
                    "breaker": {
                        **empty,
                        "tripped_tasks": {},
                        "paused_population": {"paused_total": 0},
                    },
                }
            )
        )
        self.assertEqual(data["health"]["扫描状态"], "尚无成功扫描")
        self.assertNotIn("上游未证明", data["health"])
        self.assertEqual(data["health"]["近 24 小时新增"], "3 项")
        self.assertNotIn("拥堵记录", data["reflux"])
        self.assertNotIn("触发熔断", data["breaker"])
        self.assertEqual(data["breaker"]["暂停任务"], "0 项")
