// Only the main process handles device state and login URLs.
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const run = promisify(execFile);

function createClient({ bin, data, open, warn, platform = process.platform }) {
  const cli = path.join(bin, "tailscale");
  const socket = path.join(data, "daemon.sock");
  const args = ["--socket=" + socket];
  let daemon, login, pending, link, profile;
  let stopped = false;
  let sshConfigured = false;
  function alive(child) {
    return (
      child?.pid &&
      child.exitCode === null &&
      !child.signalCode &&
      !child.killed
    );
  }
  async function read() {
    const { stdout } = await run(
      cli,
      [...args, "status", "--json", "--peers=false"],
      { timeout: 3000 },
    );
    return JSON.parse(stdout);
  }
  async function begin() {
    link = undefined;
    profile = undefined;
    sshConfigured = false;
    if (!alive(daemon)) {
      fs.mkdirSync(data, { recursive: true, mode: 0o700 });
      // Override persisted preferences before the daemon can join the network,
      // even when the previous process crashed with SSH enabled.
      const config = path.join(data, "startup.json");
      fs.writeFileSync(
        config,
        JSON.stringify({
          version: "alpha0",
          locked: false,
          enabled: false,
          runSSHServer: false,
          shieldsUp: true,
        }),
        { mode: 0o600 },
      );
      const server = path.join(bin, "tailscaled");
      // A stock userspace daemon would forward unmatched ports to localhost.
      const { stdout } = await run(server, ["--version"], { timeout: 5000 });
      if (stopped || !stdout.includes("1.106.6-termix")) return "error";
      daemon = spawn(
        platform === "darwin" ? server : "/usr/bin/setpriv",
        [
          ...(platform === "darwin"
            ? []
            : ["--pdeathsig", "TERM", "--", server]),
          ...args,
          "--config=" + config,
          "--state=" + path.join(data, "state"),
          "--statedir=" + data,
          "--tun=userspace-networking",
          "--port=0",
          "--no-logs-no-support",
        ],
        {
          // tailscaled exits on EOF if the Mac parent crashes.
          stdio:
            platform === "darwin"
              ? ["ignore", "ignore", "ignore", "pipe"]
              : "ignore",
          ...(platform === "darwin" && {
            env: { ...process.env, TS_PARENT_DEATH_FD: "3" },
          }),
        },
      );
      daemon.on("error", () => {});
    }
    for (let i = 0; i < 50; i++) {
      if (stopped || !alive(daemon)) return "error";
      const info = await read().catch(() => null);
      if (!info || info.BackendState === "NoState") {
        await delay(200);
        continue;
      }
      if (stopped) return "error";
      // Only trust a challenge emitted by this invocation. A cached online
      // status or an old AuthURL does not establish a new app session.
      login = spawn(
        cli,
        [
          ...args,
          "up",
          "--json",
          "--force-reauth",
          "--timeout=5m",
          "--accept-dns=false",
          "--accept-routes=false",
          "--shields-up",
          "--ssh=false",
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      login.on("error", () => {});
      let output = "";
      login.stdout.setEncoding("utf8").on("data", (chunk) => {
        if (output.length < 256 * 1024) output += chunk;
      });
      for (let n = 0; n < 100 && !stopped; n++) {
        const match = /"AuthURL"\s*:\s*"(https:[^"]+)"/.exec(output);
        if (match) {
          const url = new URL(match[1]);
          if (
            url.origin !== "https://login.tailscale.com" ||
            url.username ||
            url.password
          )
            break;
          await open(url.href);
          link = url.href;
          return "waiting";
        }
        if (!alive(login)) break;
        await delay(100);
      }
      if (alive(login)) login.kill();
      return "error";
    }
    return "error";
  }
  async function check(connect) {
    if (stopped) return "error";
    if (
      !login ||
      !link ||
      !alive(daemon) ||
      (!alive(login) && login.exitCode !== 0)
    ) {
      if (alive(login)) login.kill();
      return connect ? begin() : login ? "error" : "login";
    }
    const info = await read();
    if (info.BackendState === "NeedsMachineAuth") return "approval";
    if (alive(login)) {
      if (connect) await open(link);
      return "waiting";
    }
    if (info.BackendState === "Running" && info.Self?.Online) {
      const id = info.Self.UserID;
      const user = info.User?.[id];
      profile = {
        id: id ? String(id) : "",
        name: user?.DisplayName?.trim() || user?.LoginName || "",
        login: user?.LoginName || "",
      };
      if (!sshConfigured && !stopped) {
        try {
          await run(cli, [...args, "set", "--ssh", "--shields-up=false"], {
            timeout: 10000,
          });
          sshConfigured = true;
        } catch {
          // Local work remains available when the tailnet disallows SSH.
          if (!stopped) warn?.();
        }
      }
      return stopped ? "error" : "connected";
    }
    if (["Stopped", "NeedsLogin"].includes(info.BackendState))
      return connect ? begin() : "login";
    return "checking";
  }
  function request(connect) {
    pending ??= check(connect)
      .catch(() => "error")
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }
  return {
    profile: () => (stopped ? undefined : profile),
    status: () => request(false),
    connect: () => request(true),
    stop() {
      stopped = true;
      if (alive(login)) login.kill();
      if (alive(daemon)) daemon.kill();
    },
  };
}
module.exports = { createClient };
