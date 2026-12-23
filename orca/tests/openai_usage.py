import json
import os
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest
from unittest.mock import patch


probe = runpy.run_path(Path(__file__).resolve().parents[2] / "electron/openai-usage.py")


class Usage(unittest.TestCase):
    def test_weekly_window_in_either_slot(self):
        for key in ("primary", "secondary"):
            other = "secondary" if key == "primary" else "primary"
            limits = {other: {"windowDurationMins": 300, "usedPercent": 92},
                      key: {"windowDurationMins": 10080, "usedPercent": 0}}
            self.assertEqual(probe["membership"]({"rateLimits": limits}),
                             {"kind": "member", "weekly": {"percent": 0, "reset": None},
                              "fiveHour": {"percent": 92, "reset": None}})

    def test_selects_codex_and_skips_expired_or_invalid_usage(self):
        for values in ({"usedPercent": 90, "resetsAt": 1}, {"usedPercent": 101},
                       {"usedPercent": "50"}, {"usedPercent": None}):
            result = {"rateLimits": {"primary": {"windowDurationMins": 10080, "usedPercent": 66}},
                      "rateLimitsByLimitId": {
                          "codex": {"secondary": {"windowDurationMins": 10080, **values}}}}
            self.assertIsNone(probe["membership"](result)["weekly"])

    def test_api_excludes_memberships_legacy_and_other_providers(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, CODEX_HOME=root):
            self.assertIsNone(probe["api_usage"]()["tokens"])
            conn = sqlite3.connect(Path(root) / "state_5.sqlite")
            conn.execute("""CREATE TABLE threads (rollout_path, tokens_used, model_provider,
                          creator_account_id, creator_user_id)""")
            for i, (provider, payload, account) in enumerate([
                ("openai", {"account_scoped": False}, None),
                ("openai", {"account_scoped": False}, None),
                ("openai", {}, None),
                ("openai", {"account_scoped": True}, "member"),
                ("other", {"account_scoped": False}, None),
            ]):
                file = Path(root) / f"{i}.jsonl"
                file.write_text(json.dumps(dict(type="session_meta", payload=payload)))
                conn.execute("INSERT INTO threads VALUES (?, ?, ?, ?, NULL)",
                             (str(file), 100 + i, provider, account))
            conn.commit()
            conn.close()
            self.assertEqual(probe["api_usage"](), {"kind": "api", "tokens": 201})


if __name__ == "__main__":
    unittest.main()
