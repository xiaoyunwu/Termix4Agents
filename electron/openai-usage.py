"""Report only Codex usage. Never forward raw account responses to the UI."""
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import time


def membership(result):
    limits = (result.get("rateLimitsByLimitId") or {}).get("codex")
    if not limits:
        limits = result.get("rateLimits") or {}
    report = dict(kind="member", fiveHour=None, weekly=None)
    for key in ("primary", "secondary"):
        window = limits.get(key) or {}
        slot = {300: "fiveHour", 10080: "weekly"}.get(window.get("windowDurationMins"))
        if not slot:
            continue
        used, reset = window.get("usedPercent"), window.get("resetsAt")
        if type(used) not in (int, float) or not 0 <= used <= 100:
            continue
        if reset is not None and (type(reset) is not int or reset <= time.time()):
            continue
        report[slot] = dict(percent=used, reset=reset)
    return report


def api_usage():
    # Exclude ChatGPT threads and old records that lack account attribution.
    home = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex").resolve()
    db = home / "state_5.sqlite"
    total = None
    try:
        conn = sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1)
        try:
            rows = conn.execute("""SELECT rollout_path, tokens_used FROM threads
                WHERE model_provider='openai' AND creator_account_id IS NULL
                AND creator_user_id IS NULL AND tokens_used >= 0""")
            for path, tokens in rows:
                file = Path(path).resolve()
                if home not in file.parents or file.suffix != ".jsonl" or not file.is_file():
                    continue
                with file.open("rb") as stream:
                    meta = json.loads(stream.readline(1024 * 1024))
                if meta.get("type") == "session_meta" and meta["payload"].get("account_scoped") is False:
                    total = (total or 0) + tokens
        finally:
            conn.close()
    except (OSError, ValueError, sqlite3.Error):
        total = None
    return dict(kind="api", tokens=total)


def usage():
    with subprocess.Popen(["codex", "app-server"], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, cwd=Path.home()) as proc:
        def call(i, method, params=None):
            print(json.dumps(dict(id=i, method=method, params=params)), file=proc.stdin, flush=True)
            for line in proc.stdout:
                reply = json.loads(line)
                if reply.get("id") == i:
                    return reply["result"]
            raise EOFError()

        try:
            call(1, "initialize", {"clientInfo": {"name": "termix", "version": "1.0"}})
            print('{"method":"initialized"}', file=proc.stdin, flush=True)
            account = call(2, "account/read", {"refreshToken": False}).get("account")
            if not account:
                return dict(kind="signedOut")
            if account["type"] == "apiKey":
                return api_usage()
            if account["type"] == "chatgpt":
                return membership(call(3, "account/rateLimits/read"))
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                proc.kill()


def timeout(*_):
    raise TimeoutError()


if __name__ == "__main__":
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(12)
    try:
        print(json.dumps(usage()))
    except Exception:
        print("null")
