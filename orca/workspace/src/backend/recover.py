#!/usr/bin/python3 -I
"""Private, per-user checkpoints for the local default tmux server."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import uuid

MAC = sys.platform == "darwin"
if MAC:
    os.environ["PATH"] = os.environ.get("PATH", os.defpath) + ":/opt/homebrew/bin:/usr/local/bin"
HOME = Path.home()
UID = os.getuid()
SOCKET_PATH = Path(os.environ.get("TMUX_TMPDIR") or "/tmp") / f"tmux-{UID}" / "default"
SOCKET = SOCKET_PATH.parent.parent.resolve() / SOCKET_PATH.parent.name / "default"
ROOT = HOME / ".termix-orca"
LOG = ROOT / "recover.log"
suffix = "" if SOCKET.parent.parent == Path("/tmp").resolve() else "-" + hashlib.sha256(os.fsencode(SOCKET)).hexdigest()[:16]
FILE = ROOT / ("recover" + suffix + ".json")
TARGET = "#{uid}/#{pid}/#{start_time}/#{session_id}"
TAG = "@termix-recovery-id"
SEP = uuid.uuid4().hex
FIELDS = SEP.join([TARGET, "#{socket_path}", "#{session_name}", "#{"+TAG+"}",
                    "#{window_index}", "#{window_layout}", "#{window_active}",
                    "#{pane_active}", "#{pane_current_path}", "#{session_last_attached}"])
SHELL = ["/bin/sh", "-c", 'exec "${SHELL:-/bin/sh}" -l']


def require(ok, message="Invalid checkpoint or incomplete tmux inventory"):
    if not ok:
        raise ValueError(message)


def tmux(*args, probe=False, start=False):
    cmd = ["tmux", "-L", "default"] + ([] if start else ["-N"]) + list(args)
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=8,
                            env={**os.environ, "LC_ALL": "en_US.UTF-8" if MAC else "C.UTF-8"}, encoding="utf-8")
    if result.returncode:
        err = result.stderr.strip()
        if probe and err == "no sessions":
            return ""
        # On macOS /tmp is an alias for /private/tmp. tmux versions may
        # report either spelling when the default server is absent.
        if probe and any(err in (f"no server running on {path}",
                                 f"error connecting to {path} (No such file or directory)")
                         for path in (SOCKET_PATH, SOCKET)):
            return None
        raise RuntimeError("tmux " + args[0] + " failed")
    return result.stdout.rstrip("\n")


def clean(text):
    return isinstance(text, str) and 0 < len(text) <= 4096 and not re.search(r"[\x00-\x1f\x7f]", text)


def validate(item):
    require(isinstance(item, dict) and set(item) == {"name", "windows", "last"})
    name = item["name"]
    require(clean(name) and not name.endswith(";") and ":" not in name and "." not in name)
    require(type(item["last"]) is int and item["last"] >= 0)
    windows = item["windows"]
    require(isinstance(windows, list) and 0 < len(windows) <= 256)
    for index, win in enumerate(windows):
        require(isinstance(win, dict) and set(win) == {"index", "layout", "active", "pane", "dirs"})
        require(type(win["index"]) is int and 0 <= win["index"] < 2**31)
        require(index == 0 or win["index"] > windows[index-1]["index"])
        require(type(win["active"]) is bool and type(win["pane"]) is int)
        require(isinstance(win["dirs"], list) and 0 <= win["pane"] < len(win["dirs"]) <= 256)
        require(all(clean(d) and os.path.isabs(d) for d in win["dirs"]))
        layout = win["layout"]
        require(clean(layout) and re.fullmatch(r"[0-9a-f]{4},[0-9x,{}\[\]]+", layout))
        require(re.match(r"^....,[1-9]\d{0,3}x[1-9]\d{0,3},", layout))
    require(sum(w["active"] for w in windows) == 1)


def read():
    if not FILE.exists() and not FILE.is_symlink():
        return {"version": 1, "uid": UID, "socket": str(SOCKET), "sessions": {}, "deleted": []}
    info = FILE.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == UID and not info.st_mode & 0o077
            and info.st_size <= 8_000_000, "Unsafe checkpoint file")
    data = json.loads(FILE.read_text())
    require(isinstance(data, dict) and set(data) - {"server"} == {"version", "uid", "socket", "sessions", "deleted"})
    if "server" in data:
        require(isinstance(data["server"], str) and re.fullmatch(r"[0-9a-f-]{36}:\d+:\d+", data["server"]))
    require(data["version"] == 1 and data["uid"] == UID and data["socket"] == str(SOCKET))
    require(isinstance(data["sessions"], dict) and isinstance(data["deleted"], list))
    for key in [*data["sessions"], *data["deleted"]]:
        require(isinstance(key, str) and re.fullmatch("[a-f0-9]{32}", key))
    for entry in data["sessions"].values():
        validate(entry)
    return data


def save(data):
    content = json.dumps(data, sort_keys=True, ensure_ascii=False).encode()
    require(len(content) <= 8_000_000, "Checkpoint too large")
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
            os.replace(temp, FILE)
            fd = os.open(ROOT, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            temp.unlink(missing_ok=True)


def guarded(target, action):
    require(re.fullmatch(r"\d+/\d+/\d+/\$\d+", target))
    sid = target.split("/")[-1]
    result = tmux("if-shell", "-F", "-t", sid, "#{==:" + TARGET + "," + target + "}",
                  action.replace("SID", "'" + sid + "'"), "display-message -p stale")
    require(not result, "Session changed during recovery")


def server_marker(pid):
    # A live server can temporarily lose its socket. Don't start a second one.
    if MAC:
        # Darwin has no procfs. Use the kernel-reported process start time
        # and PID to distinguish a surviving server from a reused PID.
        result = subprocess.run(["/bin/ps", "-p", str(int(pid)), "-o", "state=", "-o", "lstart="],
                                env={**os.environ, "LC_ALL": "C"}, capture_output=True,
                                text=True, timeout=5)
        if result.returncode == 1 and not result.stderr.strip():
            return None
        require(result.returncode == 0, "Cannot check the tmux server")
        state, started = result.stdout.strip().split(None, 1)
        if state.startswith("Z"):
            return None
        return f"{uuid.uuid5(uuid.NAMESPACE_OID, started)}:{pid}:0"
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    except (FileNotFoundError, ProcessLookupError):
        return None
    if fields[0] == "Z":
        return None
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    return f"{boot}:{pid}:{fields[19]}"


def inventory():
    require(SOCKET.parent.parent.is_dir(), "tmux socket folder unavailable")
    if SOCKET.parent.exists():
        folder = SOCKET.parent.lstat()
        require(stat.S_ISDIR(folder.st_mode) and folder.st_uid == UID, "Unsafe tmux socket folder")
    if SOCKET.exists():
        node = SOCKET.lstat()
        require(stat.S_ISSOCK(node.st_mode) and node.st_uid == UID, "Invalid tmux socket")
    live = {}
    rows = tmux("list-panes", "-a", "-F", FIELDS, probe=True)
    if rows is None:
        return None
    if not rows:
        return live
    for row in rows.split("\n"):
        target, socket, name, key, index, layout, active, pane, cwd, last = row.split(SEP)
        require(Path(socket).resolve() == SOCKET and target.startswith(str(UID)+"/"), "Unexpected tmux server")
        require(not key or re.fullmatch("[a-f0-9]{32}", key))
        entry = live.setdefault(target, (key, dict(name=name, windows=[], last=int(last or 0))))[1]
        windows = entry["windows"]
        if not windows or windows[-1]["index"] != int(index):
            windows.append(dict(index=int(index), layout=layout, active=active == "1", pane=-1, dirs=[]))
        win = windows[-1]
        if pane == "1":
            win["pane"] = len(win["dirs"])
        win["dirs"].append(cwd or str(HOME))
    for _, item in live.values():
        validate(item)
    return live


def checkpoint(data):
    live = inventory()
    missing = live is None
    if missing:
        old = data.get("server")
        require(not old or server_marker(old.split(":")[1]) != old,
                "Server is running but its socket is unavailable")
        live = {}
    elif live:
        server = server_marker(next(iter(live)).split("/")[1])
        require(server, "tmux server stopped during inventory")
        data["server"] = server
    saved = data["sessions"]
    by_id = {}
    for target, (key, item) in live.items():
        if not key:
            key = uuid.uuid4().hex
            guarded(target, f"set-option -o -t SID {TAG} {key}")
        require(key not in by_id, "Ambiguous tmux session identity")
        by_id[key] = target
    names = {item["name"]: key for key, item in saved.items()}
    for key, target in by_id.items():
        item = live[target][1]
        if key in data["deleted"]:
            continue
        # Never let an unrelated replacement overwrite a missing session.
        if key not in saved and item["name"] in names:
            continue
        saved[key] = item
    return by_id, live, missing


def directory(path, warnings):
    if not os.path.isdir(path) or not os.access(path, os.X_OK):
        warnings.append("Missing directory, using home")
        path = str(HOME)
    return path.replace("#", "##") + "/."


def history_dir(key):
    require(re.fullmatch("[a-f0-9]{32}", key))
    return ROOT / ("history" + suffix) / key


# Install once at the first Bash prompt. Flush before a foreground program
# can block indefinitely. Respect an existing DEBUG trap from shell startup.
HISTORY_INIT = r"""
PROMPT_COMMAND='history -a'
if [[ -z $(trap -p DEBUG) && $HISTFILE == "$TERMIX_HISTORY_FILE" ]]; then
    __termix_before_command() {
        [[ -o history && $HISTFILE == "$TERMIX_HISTORY_FILE" ]] || return 0
        [[ $1 != "${__termix_saved_number-}" ]] || return 0
        # At a prompt HISTCMD points past the most recent entry. Only record
        # the directory for a newly submitted line, once per compound command.
        [[ $(builtin history 1) =~ ^[[:space:]]*$1[[:space:]*] ]] || return 0
        __termix_saved_number=$1
        builtin history -a
        (umask 077; printf '%s' "$PWD" > "$HISTFILE.cwd")
    }
    trap '__termix_before_command "$HISTCMD"' DEBUG
fi
""".strip()

# Only the designated pane gets this one-shot prompt. Install normal history
# first so interrupting a replayed command still leaves a usable shell.
REPLAY_INIT = HISTORY_INIT + r"""
if [[ $HISTFILE == "$TERMIX_HISTORY_FILE" && -s $HISTFILE && -o history ]]; then
    __termix_last=$(builtin fc -ln -1 2>/dev/null)
    if [[ -n $__termix_last && ! $__termix_last =~ ^[[:space:]]*(exit|logout)([[:space:]]|$) ]]; then
        # fc -s can remove the last history entry inside PROMPT_COMMAND.
        __termix_last=${__termix_last#$'\t '}
        printf '%s\n' "$__termix_last"
        builtin eval -- "$__termix_last"
    fi
    unset __termix_last
fi
"""


def replay_shell(channel):
    # Don't execute commands from a partial layout that may be rolled back.
    # Pass only fixed shell code through tmux. Bash reads its own last entry.
    return ["/bin/sh", "-c", """
if [ "${SHELL##*/}" = bash ] && /usr/bin/python3 -I -c '
import subprocess, sys
try:
    sys.exit(subprocess.call(["tmux", "wait-for", sys.argv[1]], timeout=30))
except subprocess.TimeoutExpired:
    sys.exit(1)
' "$1"; then
    export PROMPT_COMMAND="$2"
fi
exec "${SHELL:-/bin/sh}" -l
""", "termix-recovery", channel, REPLAY_INIT]


def history_args(key):
    # tmux applies session environment entries before the first shell starts.
    folder = history_dir(key)
    for path in (folder.parent, folder):
        path.mkdir(mode=0o700, exist_ok=True)
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == UID, "Unsafe history directory")
        path.chmod(0o700)
    file = folder / "commands"
    fd = os.open(file, os.O_CREAT | os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == UID and info.st_nlink == 1,
                "Unsafe history file")
        os.fchmod(fd, 0o600)
    finally:
        os.close(fd)
    # Use Bash for the private history hooks, including on zsh-default Macs.
    shell = ["-e", "SHELL=/bin/bash"] if MAC else []
    return [*shell, "-e", "HISTFILE=" + str(file), "-e", "TERMIX_HISTORY_FILE=" + str(file),
            "-e", "PROMPT_COMMAND=" + HISTORY_INIT,
            "-e", "HISTCONTROL=ignorespace"]


def forget_history(key):
    folder = history_dir(key)
    if not folder.parent.exists():
        return
    require(not folder.parent.is_symlink() and not folder.is_symlink(), "Unsafe history directory")
    if folder.exists():
        (folder / "commands").unlink(missing_ok=True)
        (folder / "commands.cwd").unlink(missing_ok=True)
        folder.rmdir()


def new_session(args):
    # The workspace has validated the label and constructed literal tmux argv.
    # Set the recovery tag in the same tmux command queue as creation.
    require(args[:3] == ["-L", "default", "new-session"] and "-s" in args)
    label = args[args.index("-s") + 1]
    key = uuid.uuid4().hex
    if MAC and "--" not in args:
        args.extend(["--", "/bin/bash", "-l"])
    cmd = ["tmux", *args[:3], *history_args(key), *args[3:],
           ";", "set-option", "-t", "=" + label + ":", TAG, key]
    try:
        result = subprocess.run(cmd, capture_output=True)
    except FileNotFoundError:
        forget_history(key)
        print("Cannot start session: tmux not found", file=sys.stderr)
        return 127
    if result.returncode and not result.stdout:
        forget_history(key)
    sys.stdout.buffer.write(result.stdout)
    sys.stderr.buffer.write(result.stderr)
    return result.returncode


def rebuild(key, item, warnings):
    sid = None
    target = None
    history = history_args(key)
    channel = None
    try:
        for win in item["windows"]:
            dirs = [directory(d, warnings) for d in win["dirs"]]
            shells = [SHELL] * len(dirs)
            if win["active"] and (history_dir(key) / "commands").stat().st_size:
                pane = win["pane"]
                cwd = history_dir(key) / "commands.cwd"
                path = win["dirs"][pane]
                if cwd.exists():
                    info = cwd.lstat()
                    if not (stat.S_ISREG(info.st_mode) and info.st_uid == UID and info.st_size <= 4096):
                        path = ""
                    else:
                        path = os.fsdecode(cwd.read_bytes())
                if clean(path) and os.path.isabs(path) and os.path.isdir(path) and os.access(path, os.X_OK):
                    dirs[pane] = directory(path, warnings)
                    channel = "termix-" + uuid.uuid4().hex
                    shells[pane] = replay_shell(channel)
                else:
                    warnings.append("Skipped command because the working directory is unavailable")
            if sid is None:
                width, height = win["layout"].split(",")[1].split("x")
                target, wid = tmux("new-session", "-d", "-P", "-F", TARGET + " #{window_id}",
                                   "-s", item["name"], "-x", width, "-y", height, *history,
                                   "-c", dirs[0], "--", *shells[0], start=True).split()
                sid = target.split("/")[-1]
                guarded(target, f"set-option -t SID {TAG} {key}")
                if int(tmux("display-message", "-pt", wid, "#{window_index}")) != win["index"]:
                    tmux("move-window", "-s", wid, "-t", sid + ":" + str(win["index"]))
            else:
                wid = tmux("new-window", "-d", "-P", "-F", "#{window_id}", "-t",
                           sid + ":" + str(win["index"]), "-c", dirs[0], "--", *shells[0])
            for cwd, shell in zip(dirs[1:], shells[1:]):
                tmux("split-window", "-t", wid, "-c", cwd, "--", *shell)
                tmux("select-layout", "-t", wid, "tiled")
            if len(dirs) > 1:
                tmux("select-layout", "-t", wid, win["layout"])
            panes = tmux("list-panes", "-t", wid, "-F", "#{pane_id}").splitlines()
            tmux("select-pane", "-t", panes[win["pane"]])
            if win["active"]:
                selected = wid
        tmux("select-window", "-t", selected)
        if channel:
            tmux("wait-for", "-S", channel)
        return target
    except Exception:
        if target:
            # Only roll back this attempt's detached, newly created session.
            guarded(target, 'if-shell -F -t SID "#{==:#{session_attached},0}" "kill-session -t SID"')
        raise


def run(action, target):
    data = read()
    before = json.dumps(data, sort_keys=True)
    ids, live, missing = checkpoint(data)
    saved = data["sessions"]
    result = dict(created=0, reused=0, warnings=[], targets=[])
    if action == "delete":
        key = next((k for k, t in ids.items() if t == target), None)
        require(key, "Local session changed or ended")
        saved.pop(key, None)
        if key not in data["deleted"]:
            data["deleted"].append(key)
        save(data)
        guarded(target, "kill-session -t SID")
        forget_history(key)
        data["deleted"].remove(key)
        save(data)
    elif before != json.dumps(data, sort_keys=True):
        save(data)
    if action == "restore" or (action == "check" and missing):
        names = {item["name"] for _, item in live.values()}
        for key, item in sorted(saved.items(), key=lambda pair: -pair[1]["last"]):
            name = item["name"]
            if key in data["deleted"]:
                continue
            if key in ids:
                result["reused"] += 1
                result["targets"].append(ids[key])
            elif name in names:
                result["warnings"].append(name + " already exists with a different identity")
            else:
                try:
                    restored = rebuild(key, item, result["warnings"])
                    result["targets"].append(restored)
                    result["created"] += 1
                    names.add(name)
                    marker = server_marker(restored.split("/")[1])
                    if marker and data.get("server") != marker:
                        data["server"] = marker
                        save(data)
                except (ValueError, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
                    result["warnings"].append(name + " could not be restored: " + type(error).__name__)
    result["saved"] = len(saved)
    return result


def log_event(action, detail):
    # Only fixed event names, counts and exception types. No paths or pane data.
    if LOG.exists() and LOG.lstat().st_size >= 256 * 1024:
        os.replace(LOG, LOG.with_suffix(".log.1"))
    fd = os.open(LOG, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "a") as stream:
        os.fchmod(fd, 0o600)
        print(datetime.now(timezone.utc).isoformat(timespec="seconds"), action, detail, file=stream)


def private_root():
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(ROOT.lstat().st_uid == UID and not ROOT.is_symlink(), "Unsafe checkpoint folder")
    ROOT.chmod(0o700)


def main():
    if sys.argv[1:2] == ["new"]:
        private_root()
        sys.exit(new_session(sys.argv[2:]))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", nargs="?", default="check", choices=["check", "save", "restore", "delete"],
                        help="check restarts a stopped server, save checkpoints only, restore also fills missing sessions")
    parser.add_argument("--target", help="Exact local identity for delete")
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--attach", action="store_true",
                        help="Attach to the most recently used restored session")

    args = parser.parse_args()
    if args.attach and (args.action != "restore" or args.json or os.environ.get("TMUX")):
        parser.error("Use restore --attach in a terminal outside tmux")
    os.umask(0o077)
    private_root()
    lock = os.open(ROOT / "recover.lock", os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock, "w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            result = run(args.action, args.target)
        except Exception as error:
            log_event(args.action, "failed " + type(error).__name__)
            raise
        log_event(args.action, f"saved={result['saved']} recreated={result['created']} "
                  f"reused={result['reused']} warnings={len(result['warnings'])}")
    if args.json:
        print(json.dumps(result))
    else:
        print(f"{result['saved']} saved, {result['created']} recreated, {result['reused']} reused")
        for message in result["warnings"]:
            print(message, file=sys.stderr)
        if result["warnings"]:
            sys.exit(1)
        if args.attach and result["targets"]:
            target = result["targets"][0]
            sid = target.split("/")[-1]
            os.execlp("tmux", "tmux", "-L", "default", "-N", "if-shell", "-F", "-t", sid,
                      "#{==:" + TARGET + "," + target + "}", f"attach-session -t '{sid}'",
                      "display-message -p stale")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        print("Recovery failed:", error if isinstance(error, (ValueError, RuntimeError)) else type(error).__name__,
              file=sys.stderr)
        sys.exit(1)
