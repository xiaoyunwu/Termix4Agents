"""Recovery uses real tmux under a private home and socket."""
import json
import os
import runpy
import shutil
from unittest.mock import patch
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "recover"


class Recovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.env = {**os.environ, "HOME": tmp.name, "TMUX_TMPDIR": tmp.name, "SHELL": "/bin/sh"}
        self.env.pop("TMUX", None)
        self.addCleanup(self.run_cmd, "tmux", "-L", "default", "kill-server", check=False)

    def run_cmd(self, *args, check=True):
        return subprocess.run(args, env=self.env, capture_output=True, text=True, check=check, timeout=12)

    def tmux(self, *args):
        return self.run_cmd("tmux", "-L", "default", *args).stdout.strip()

    def recover(self, *args):
        return json.loads(self.run_cmd(SCRIPT, *args, "--json").stdout)

    def file(self):
        return next((self.home / ".termix-orca").glob("*.json"))

    def wait(self, predicate):
        for _ in range(80):
            if predicate():
                return
            time.sleep(.05)
        self.fail("Bash history did not reach the expected state")

    @unittest.skipUnless(os.uname().sysname == "Linux", "macOS adds Homebrew to PATH")
    def test_missing_tmux_is_not_a_history_error(self):
        with patch.dict(self.env, PATH=str(self.home)):
            result = self.run_cmd(SCRIPT, "new", "-L", "default", "new-session",
                                  "-d", "-s", "Job", check=False)
        self.assertEqual(result.returncode, 127)
        self.assertIn("tmux not found", result.stderr)
        self.assertFalse(list((self.home / ".termix-orca").glob("history*/*")))

    def test_mac_process_identity(self):
        marker = runpy.run_path(str(SCRIPT))["server_marker"]
        marker.__globals__["MAC"] = True
        with patch("subprocess.run") as ps:
            ps.return_value = subprocess.CompletedProcess([], 0, "S  Sat Dec 19 10:41:32 2026", "")
            original = marker("42")
            self.assertEqual(original, marker("42"))
            ps.return_value.stdout = "S  Sat Dec 19 11:41:32 2026"
            self.assertNotEqual(original, marker("42"))
            ps.return_value = subprocess.CompletedProcess([], 1, "", "")
            self.assertIsNone(marker("42"))

    def test_replay_running_command_once_in_original_directory(self):
        self.env["SHELL"] = "/bin/bash"
        work = self.home / "project files"
        work.mkdir()
        self.run_cmd(SCRIPT, "new", "-L", "default", "new-session", "-d", "-s", "Job",
                     "-c", str(self.home))
        self.tmux("split-window", "-t", "Job:", "-c", str(self.home))
        self.recover("save")
        self.tmux("send-keys", "-t", "Job:", "cd 'project files'", "Enter",
                  "echo 'start #1' >> count; sleep 60", "Enter")
        count = work / "count"
        self.wait(count.exists)
        self.tmux("kill-server")
        time.sleep(.15)
        self.assertEqual(self.recover()["created"], 1)
        self.wait(lambda: count.read_text().count("start #1") >= 2)
        self.assertEqual(self.recover("restore")["reused"], 1)
        self.assertEqual(self.tmux("display", "-pt", "Job:", "#{pane_current_command}"), "sleep")
        self.assertEqual(count.read_text(), "start #1\n" * 2)
        self.assertFalse((self.home / "count").exists())
        self.tmux("kill-server")
        time.sleep(.15)
        work.rename(self.home / "moved")
        result = self.recover()
        self.assertEqual(result["created"], 1)
        self.assertTrue(any("Skipped command" in w for w in result["warnings"]))
        self.wait(lambda: self.tmux("display", "-pt", "Job:", "#{pane_current_command}") == "bash")
        self.assertFalse((self.home / "count").exists())

    def test_legacy_history_exit_and_profile_override(self):
        self.env["SHELL"] = "/bin/bash"
        self.run_cmd(SCRIPT, "new", "-L", "default", "new-session", "-d", "-s", "Legacy",
                     "-c", str(self.home))
        self.recover("save")
        self.tmux("kill-server")
        time.sleep(.15)
        history = next((self.home / ".termix-orca").glob("history-*/*/commands"))
        history.write_text("echo previous >> count\necho latest >> count\n")
        self.assertEqual(self.recover()["created"], 1)
        count = self.home / "count"
        self.wait(count.exists)
        self.assertEqual(count.read_text(), "latest\n")
        self.tmux("kill-server")
        time.sleep(.15)
        history.write_text("exit\n")
        self.assertEqual(self.recover()["created"], 1)
        self.wait(lambda: "$" in self.tmux("capture-pane", "-pt", "Legacy:"))
        self.tmux("kill-server")
        time.sleep(.15)
        history.write_text("echo local >> count\n")
        (self.home / ".bash_profile").write_text('HISTFILE="$HOME/.bash_history"\n')
        (self.home / ".bash_history").write_text("echo global >> count\n")
        self.assertEqual(self.recover()["created"], 1)
        self.wait(lambda: "$" in self.tmux("capture-pane", "-pt", "Legacy:"))
        self.assertEqual(count.read_text(), "latest\n")

    def test_private_bash_history_survives_server_loss(self):
        self.env["SHELL"] = "/bin/bash"

        def new(name):
            self.run_cmd(SCRIPT, "new", "-L", "default", "new-session", "-d", "-P", "-s", name,
                         "-c", str(self.home))
            key = self.tmux("display", "-pt", name + ":", "#{@termix-recovery-id}")
            self.assertRegex(key, "^[a-f0-9]{32}$")
            return next((self.home / ".termix-orca").glob("history-*/" + key + "/commands"))

        first = new("First")
        second = new("Second")
        self.assertNotEqual(first, second)
        self.assertEqual(first.stat().st_mode & 0o777, 0o600)
        self.assertEqual(first.parent.stat().st_mode & 0o777, 0o700)
        for label, file, command in [
                ("First", first, "echo first-marker >> counter"),
                ("Second", second, "echo second-marker")]:
            self.tmux("send-keys", "-t", label + ":", command, "Enter")
            self.wait(lambda: command in file.read_text())
        self.assertNotIn("second-marker", first.read_text())
        self.assertNotIn("first-marker", second.read_text())
        self.tmux("rename-session", "-t", "First", "Renamed")
        self.recover("save")
        self.assertNotIn("first-marker", self.file().read_text())
        self.assertNotIn("first-marker", (self.home / ".termix-orca/recover.log").read_text())
        self.tmux("kill-server")
        time.sleep(.15)
        self.assertEqual(self.recover()["created"], 2)
        self.wait(lambda: self.tmux("display", "-pt", "Renamed:", "#{pane_current_command}") == "bash")
        self.wait(lambda: (self.home / "counter").read_text().count("first-marker") == 2)
        self.wait(lambda: "second-marker" in self.tmux("capture-pane", "-pt", "Second:"))
        self.assertEqual(self.recover("restore")["reused"], 2)
        self.tmux("send-keys", "-t", "Renamed:", "C-l", "Up")
        self.wait(lambda: "first-marker" in self.tmux("capture-pane", "-pt", "Renamed:").splitlines()[0])
        self.assertEqual((self.home / "counter").read_text(), "first-marker\n" * 2)
        self.assertNotIn("second-marker", self.tmux("capture-pane", "-pt", "Renamed:"))
        target = self.tmux("display", "-pt", "Renamed:", "#{uid}/#{pid}/#{start_time}/#{session_id}")
        self.recover("delete", "--target", target)
        self.assertFalse(first.exists())
        self.assertTrue(second.exists())
        replacement = new("Renamed")
        self.assertNotEqual(first, replacement)
        self.assertEqual(replacement.read_text(), "")

    def test_relaunch_and_reboot(self):
        folder = self.home / "test project #() ;"
        folder.mkdir()
        self.tmux("new-session", "-ds", "Demo", "-c", str(folder).replace("#", "##")+"/.",
                  "/bin/sh", "-c", "echo private-marker; exec sleep 90")
        self.tmux("split-window", "-h", "-t", "Demo", "-c", "/tmp")
        self.tmux("split-window", "-v", "-t", "Demo", "-c", "/")
        self.tmux("new-window", "-t", "Demo:4", "-c", "/tmp")
        time.sleep(.15)
        fmt = "#{window_index} #{window_layout} #{pane_current_path} #{pane_active} #{window_active}"
        before = self.tmux("list-panes", "-aF", fmt)
        pid = self.tmux("list-panes", "-aF", "#{pane_pid}")
        self.assertEqual(self.recover("save")["saved"], 1)
        self.assertEqual(self.file().stat().st_mode & 0o777, 0o600)
        self.assertNotIn("private-marker", self.file().read_text())
        log = self.home / ".termix-orca/recover.log"
        self.assertEqual(log.stat().st_mode & 0o777, 0o600)
        self.assertIn("save saved=1", log.read_text())
        self.assertNotIn("Demo", log.read_text())
        self.assertNotIn("private-marker", log.read_text())
        self.assertEqual(self.recover("restore")["created"], 0)
        self.assertEqual(self.tmux("list-panes", "-aF", "#{pane_pid}"), pid)
        self.tmux("kill-server")
        time.sleep(.12)
        self.assertEqual(self.recover("save")["saved"], 1)
        self.assertNotEqual(self.run_cmd("tmux", "-N", "ls", check=False).returncode, 0)
        children = [subprocess.Popen([SCRIPT, "restore", "--json"], env=self.env,
                                     stdout=subprocess.PIPE, text=True) for _ in range(2)]
        results = [json.loads(child.communicate(timeout=10)[0]) for child in children]
        self.assertEqual(sum(r["created"] for r in results), 1, results)
        time.sleep(.12)
        self.assertEqual(self.tmux("list-panes", "-aF", fmt), before)
        self.assertNotIn("sleep", self.tmux("list-panes", "-aF", "#{pane_current_command}"))
        self.assertEqual(self.recover("restore")["created"], 0)
        self.recover("delete", "--target", results[0]["targets"][0])
        self.assertEqual(self.recover("restore")["saved"], 0)

    def test_conflict_missing_directory_and_stale_id(self):
        folder = self.home / "gone"
        folder.mkdir()
        self.tmux("new-session", "-ds", "First")
        self.tmux("new-session", "-ds", "Second", "-c", str(folder))
        time.sleep(.12)
        old = self.recover("restore")["targets"][0]
        self.tmux("kill-server")
        time.sleep(.12)
        folder.rmdir()
        self.tmux("new-session", "-ds", "First")
        pid = self.tmux("display", "-p", "#{pane_pid}")
        result = self.recover("restore")
        self.assertEqual((result["created"], len(result["warnings"])), (1, 2), result)
        self.assertNotEqual(self.run_cmd(SCRIPT, "delete", "--target", old, check=False).returncode, 0)
        self.assertEqual(self.tmux("display", "-pt", "First:", "#{pane_pid}"), pid)
        self.assertEqual(self.tmux("display", "-pt", "Second:", "#{pane_current_path}"), str(self.home))
        self.assertEqual(self.recover("restore")["created"], 0)

    def test_automatic_restart_only_after_server_loss(self):
        self.assertEqual(self.recover("check")["created"], 0)
        self.tmux("new-session", "-ds", "Survivor")
        self.tmux("new-session", "-ds", "Missing")
        self.assertEqual(self.recover("check")["saved"], 2)
        self.tmux("kill-session", "-t", "Missing")
        self.assertEqual(self.recover("check")["created"], 0)
        self.assertEqual(self.tmux("ls", "-F", "#{session_name}"), "Survivor")
        # An unlinked UNIX socket is not confirmation the server died.
        socket = Path(self.tmux("display", "-p", "#{socket_path}"))
        hidden = socket.with_name("unlinked")
        socket.rename(hidden)
        try:
            self.assertNotEqual(self.run_cmd(SCRIPT, "check", check=False).returncode, 0)
            self.assertFalse(socket.exists())
        finally:
            hidden.rename(socket)
        self.tmux("kill-server")
        time.sleep(.12)
        self.assertEqual(self.recover("check")["created"], 2)
        self.assertEqual(self.recover("check")["created"], 0)
        self.assertEqual(self.recover("restore")["reused"], 2)

    def test_partial_failure_and_retry(self):
        self.tmux("new-session", "-ds", "Split")
        self.tmux("split-window", "-t", "Split")
        self.tmux("new-session", "-ds", "Other")
        self.recover("save")
        self.tmux("kill-server")
        time.sleep(.1)
        fake = self.home / "tmux"
        fake.write_text("""#!/bin/sh
case " $* " in
  *" split-window "*) exit 1 ;;
esac
exec "$REAL_TMUX" "$@"
""")
        fake.chmod(0o700)
        self.env["REAL_TMUX"] = shutil.which("tmux")
        self.env["PATH"] = str(self.home) + ":" + self.env["PATH"]
        result = self.recover("check")
        self.assertEqual((result["created"], len(result["warnings"])), (1, 1), result)
        self.assertEqual(self.tmux("ls", "-F", "#{session_name}"), "Other")
        fake.unlink()
        self.assertEqual(self.recover("restore")["created"], 1)
        self.assertEqual(self.tmux("display", "-pt", "Split:", "#{window_panes}"), "2")

    def test_invalid_checkpoint_and_failed_probe(self):
        self.tmux("new-session", "-ds", "Keep")
        self.recover("save")
        checkpoint = self.file()
        good = checkpoint.read_bytes()
        self.tmux("kill-server")
        time.sleep(.12)
        fake = self.home / "tmux"
        fake.write_text("#!/bin/sh\necho 'Permission denied' >&2\nexit 1\n")
        fake.chmod(0o700)
        orig = self.env["PATH"]
        self.env["PATH"] = str(self.home) + ":" + orig
        for action in ("save", "restore"):
            self.assertNotEqual(self.run_cmd(SCRIPT, action, check=False).returncode, 0)
            self.assertEqual(checkpoint.read_bytes(), good)
        self.env["PATH"] = orig
        checkpoint.write_text('{"version":1}')
        self.assertNotEqual(self.run_cmd(SCRIPT, "restore", check=False).returncode, 0)
        self.assertNotEqual(self.run_cmd("tmux", "-N", "ls", check=False).returncode, 0)
        self.assertEqual(checkpoint.read_text(), '{"version":1}')


if __name__ == "__main__":
    unittest.main()
