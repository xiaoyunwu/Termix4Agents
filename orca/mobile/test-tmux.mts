import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import pty from "node-pty";
import { pathToFileURL } from "node:url";
const mobile = process.argv[2] ?? "../Termix4Agents4Mobile";
const { attach, listSessions, sessions } = await import(
  pathToFileURL(join(mobile, "src/agents/tmux.ts")).href
);

const root = mkdtempSync(join(tmpdir(), "agents-test-"));
const env = {
  ...process.env,
  HOME: root,
  TMUX_TMPDIR: root,
  TERM: "xterm-256color",
};
delete env.TMUX;
const tmux = (...args: string[]) =>
  execFileSync("tmux", args, { env, encoding: "utf8" }).trim();
const run = (cmd: string) =>
  execFileSync("/bin/bash", ["-c", cmd], { env, encoding: "utf8" });
const count = () => tmux("list-sessions", "-F", "#{session_attached}");
try {
  tmux("new-session", "-d", "-s", "Mobile test", "sleep", "90");
  const [row] = sessions(run(listSessions));
  assert.equal(row.name, "Mobile test");
  const pid = tmux("list-panes", "-F", "#{pane_pid}");
  const client = pty.spawn("/bin/bash", ["-c", attach(row.target)], { env });
  client.onData(() => {});
  for (let i = 0; i < 80 && count() !== "1"; i++) await sleep(40);
  assert.equal(count(), "1");
  assert.equal(tmux("show-options", "-v", "status"), "on");
  assert.equal(tmux("show-options", "-v", "status-style"), "default");
  assert.equal(tmux("show-options", "-v", "status-format[0]"), "");
  client.kill();
  for (let i = 0; i < 80 && count() !== "0"; i++) await sleep(40);
  assert.equal(count(), "0");
  assert.equal(tmux("list-panes", "-F", "#{pane_pid}"), pid);
  tmux("rename-session", "-t", "Mobile test", "Old");
  tmux("new-session", "-d", "-s", "Mobile test");
  tmux("kill-session", "-t", "Old");
  assert.match(run(attach(row.target)), /stale/);
  assert.equal(count(), "0");
  console.log(
    "PASS existing process survives detach and stale identity cannot attach to a replacement",
  );
} finally {
  tmux("kill-server");
  rmSync(root, { recursive: true, force: true });
}
