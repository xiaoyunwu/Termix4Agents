"""Read Claude Code's usage control response without sending a user prompt."""
from datetime import datetime
import json
from pathlib import Path
import subprocess
import time


def window(data):
    if not isinstance(data, dict):
        return None
    used = data.get("utilization")
    if type(used) not in (float, int) or not 0 <= used <= 100:
        return None
    reset = data.get("resets_at")
    if reset is not None:
        if not isinstance(reset, str):
            return None
        try:
            stamp = datetime.fromisoformat(reset.replace("Z", "+00:00"))
            if stamp.tzinfo is None or stamp.timestamp() <= time.time():
                return None
            reset = int(stamp.timestamp())
        except (ValueError, OSError, OverflowError):
            return None
    return dict(percent=used, reset=reset)


def report(output):
    for line in output.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict) or event.get("type") != "control_response":
            continue
        reply = event.get("response") or {}
        if reply.get("request_id") != "usage":
            continue
        if reply.get("subtype") != "success":
            return None
        limits = (reply.get("response") or {}).get("rate_limits") or {}
        return dict(kind="member", fiveHour=window(limits.get("five_hour")),
                    weekly=window(limits.get("seven_day")))


def usage():
    # Safe mode keeps local projects, hooks and plugins out of the probe.
    def run(args, data="", timeout=4):
        return subprocess.run(["claude", "--safe-mode", *args], input=data,
                              capture_output=True, text=True, cwd=Path.home(),
                              timeout=timeout)

    status = run(["auth", "status", "--json"])
    if "unknown option '--safe-mode'" in status.stderr:
        return dict(kind="outdated")
    account = json.loads(status.stdout)
    if account.get("loggedIn") is False:
        return dict(kind="signedOut")
    if status.returncode or account.get("loggedIn") is not True:
        return None
    if account.get("authMethod") in ("api_key", "apiKey", "console", "third_party"):
        return dict(kind="noPlan")

    # Claude Agent SDK get_usage is experimental. Request only plan windows.
    request = dict(type="control_request", request_id="usage",
                   request=dict(subtype="get_usage", skip_behaviors=True))
    result = run(["-p", "--verbose", "--input-format", "stream-json",
                  "--output-format", "stream-json", "--no-session-persistence",
                  "--strict-mcp-config", "--tools", ""], json.dumps(request) + "\n", 9)
    if not result.returncode:
        return report(result.stdout)


if __name__ == "__main__":
    try:
        print(json.dumps(usage()))
    except (OSError, ValueError, AttributeError, TypeError, subprocess.SubprocessError):
        print("null")
