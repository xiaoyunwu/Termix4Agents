import json
from pathlib import Path
import runpy
import subprocess
import unittest
from unittest.mock import patch

probe = runpy.run_path(Path(__file__).resolve().parents[2] / "electron/claude-usage.py")


class ClaudeUsage(unittest.TestCase):
    def test_windows_and_privacy(self):
        result = dict(rate_limits=dict(
            five_hour=dict(utilization=0, resets_at="2040-01-01T00:00:00Z"),
            seven_day=dict(utilization=51.5), seven_day_opus=dict(utilization=80)),
            session={"private": True})
        event = dict(type="control_response", response=dict(
            subtype="success", request_id="usage", response=result))
        output = "{}\n" + json.dumps(event)
        with patch("subprocess.run", side_effect=[
            subprocess.CompletedProcess([], 0, '{"loggedIn":true}', ""),
            subprocess.CompletedProcess([], 0, output, ""),
        ]) as run:
            self.assertEqual(probe["usage"](), dict(kind="member",
                fiveHour=dict(percent=0, reset=2208988800),
                weekly=dict(percent=51.5, reset=None)))
            request = json.loads(run.call_args.kwargs["input"])
            self.assertEqual(request["type"], "control_request")
            self.assertEqual(request["request"], {"subtype": "get_usage", "skip_behaviors": True})

    def test_expired_and_invalid(self):
        for value in [None, False, -1, 101, "20"]:
            self.assertIsNone(probe["window"](dict(utilization=value)))
        for reset in ["invalid", "2020-01-01T00:00:00Z", "2040-01-01"]:
            self.assertIsNone(probe["window"](dict(utilization=75, resets_at=reset)))
        self.assertIsNone(probe["report"]('{"type":"other"}'))

    def test_no_query_without_plan(self):
        for status, error, kind in [
            ({}, "error: unknown option '--safe-mode'", "outdated"),
            ({"loggedIn": False}, "", "signedOut"),
            ({"loggedIn": True, "authMethod": "api_key"}, "", "noPlan"),
        ]:
            with patch("subprocess.run", return_value=subprocess.CompletedProcess(
                    [], 0, json.dumps(status), error)) as run:
                self.assertEqual(probe["usage"](), {"kind": kind})
                run.assert_called_once()


if __name__ == "__main__":
    unittest.main()
