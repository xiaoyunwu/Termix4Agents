// Exercise the packaged Linux tools without ever contacting the user's server.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { installTools } = require("../../electron/orca-tools.cjs");

const home = fs.mkdtempSync("/tmp/orca-tools-");
const source = path.join(home, "mount");
const socket = path.join(home, "test.sock");
const env = { HOME: home, PATH: "/usr/bin:/bin", SHELL: "/bin/sh" };
try {
  fs.cpSync(process.argv[2], source, { recursive: true });
  const bin = installTools(source, home);
  assert.equal(installTools(source, home), bin);
  const tmux = (...args) =>
    execFileSync(
      path.join(bin, "tmux"),
      ["-S", socket, "-f", "/dev/null", ...args],
      {
        env,
        cwd: home,
        encoding: "utf8",
        timeout: 5000,
      },
    ).trim();
  tmux("new-session", "-d", "-s", "isolated", "sleep 20");
  const pid = tmux("display-message", "-p", "#{pid}");
  fs.appendFileSync(path.join(source, "bin/tmux"), "\n");
  assert.notEqual(installTools(source, home), bin);
  fs.rmSync(source, { recursive: true });
  const maps = fs.readFileSync("/proc/" + pid + "/maps", "utf8");
  for (const lib of ["tmux", "libjemalloc.so.2", "libevent_core-2.1.so.7"]) {
    assert.ok(maps.includes(path.join(bin, "../lib", lib)));
  }
  assert.equal(tmux("display-message", "-p", "#{pid}"), pid);
  tmux("kill-session", "-t", "=isolated");
  console.log("Detached tmux survived tool upgrade and mount removal");
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
