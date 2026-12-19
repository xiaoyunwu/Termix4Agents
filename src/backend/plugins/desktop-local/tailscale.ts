import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { sendToParent } from "../../utils/parent-channel.js";
import { isIP } from "node:net";
import { userInfo } from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { promisify } from "node:util";
import ssh from "ssh2";
import type { PluginLocalPty } from "@termix-ssh/plugin-sdk/backend";
import { runExec } from "../ctx-ssh-exec.js";
import { localTmuxCommand } from "./local-pty.js";

type Peer = {
  ID: string;
  OS: string;
  Online: boolean;
  HostName: string;
  UserID: number;
  TailscaleIPs: string[];
  sshHostKeys?: string[];
};
function socket() {
  return (
    "--socket=" +
    path.join(process.env.ELECTRON_USER_DATA!, "tailscale", "daemon.sock")
  );
}
async function inventory() {
  const { stdout } = await promisify(execFile)(
    process.env.TERMIX_PREVIEW_CLI!,
    [socket(), "status", "--json"],
    { timeout: 4000, maxBuffer: 8 * 1024 * 1024 },
  );
  const info = JSON.parse(stdout);
  if (info.BackendState !== "Running" || !info.Self?.Online)
    throw Error("Tailscale offline");
  return (Object.values(info.Peer ?? {}) as Peer[]).flatMap((peer) => {
    const address = peer.TailscaleIPs?.find((ip) => isIP(ip) === 4);
    if (
      !["linux", "macOS", "darwin"].includes(peer.OS) ||
      !peer.sshHostKeys?.length ||
      !address ||
      !/^[a-zA-Z0-9_-]+$/.test(peer.ID)
    )
      return [];
    const keys = peer.sshHostKeys.map((k) => k.split(" ")[1]).sort();
    const id = "ts-" + peer.ID;
    const username = userInfo().username;
    const scope = createHash("sha256")
      .update(
        JSON.stringify([info.Self.ID, info.Self.UserID, id, username, keys]),
      )
      .digest("hex");
    return [
      {
        id,
        username,
        address,
        keys,
        scope,
        name: peer.HostName || address,
        online: !!peer.Online,
        own: !!peer.UserID && peer.UserID === info.Self.UserID,
      },
    ];
  });
}
export async function peers() {
  return (await inventory()).map(({ id, name, online, own }) => ({
    id,
    name,
    online,
    own,
  }));
}
async function checkPin(id: string, keys: string[], save: boolean) {
  const folder = path.join(
    process.env.ELECTRON_USER_DATA!,
    "tailscale",
    "ssh-pins",
  );
  const file = path.join(folder, id);
  const digest = createHash("sha256")
    .update(JSON.stringify(keys))
    .digest("hex");
  if (save) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    try {
      await writeFile(file, digest, { flag: "wx", mode: 0o600 });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
  try {
    if ((await readFile(file, "utf8")) !== digest)
      throw Error("SSH host key changed");
  } catch (e) {
    if (save || (e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
async function connect(id: string, expected?: string, verify = false) {
  const peer = (await inventory()).find((p) => p.id === id);
  if (!peer?.online) throw Error("Host offline");
  if (expected !== undefined && expected !== peer.scope)
    throw Error("SSH host key or account changed");
  await checkPin(id, peer.keys, false);
  // nc goes through this app's private userspace daemon. Never fall back to
  // public DNS, an SSH agent, passwords or unsigned host keys.
  const pipe = spawn(
    process.env.TERMIX_PREVIEW_CLI!,
    [socket(), "nc", peer.address, "22"],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  // Node accepts a pair of Node streams here in addition to web streams.
  const sock = Duplex.from({
    readable: pipe.stdout,
    writable: pipe.stdin,
  } as unknown as Parameters<typeof Duplex.from>[0]);
  const client = new ssh.Client();
  const stop = () => {
    pipe.kill();
    sock.destroy();
    client.destroy();
  };
  const ready = new Promise<void>((resolve, reject) => {
    client.once("ready", resolve);
    client.on("banner", (text: string) => {
      if (/https:\/\/login\.tailscale\.com\//.test(text)) {
        const url = text.match(
          /https:\/\/login\.tailscale\.com\/a\/[a-zA-Z0-9_-]+(?=\s|$)/,
        )?.[0];
        if (verify && url && sendToParent({ type: "preview-ssh-check", url }))
          return;
        reject(Error("Tailscale SSH recheck required"));
        stop();
      }
    });
    const fail = (e: Error) => {
      reject(e);
      stop();
    };
    pipe.on("error", fail);
    sock.on("error", fail);
    client.on("error", fail);
    client.once("close", () => fail(Error("SSH connection closed")));
    pipe.once("exit", () => fail(Error("Host offline")));
    client.connect({
      sock,
      username: peer.username,
      readyTimeout: verify ? 120000 : 15000,
      keepaliveInterval: 10000,
      keepaliveCountMax: 3,
      hostVerifier: (key: Buffer) => peer.keys.includes(key.toString("base64")),
      authHandler: ["none"],
    });
  });
  try {
    await ready;
    await checkPin(id, peer.keys, true);
  } catch (e) {
    stop();
    throw e;
  }
  return { client, scope: peer.scope, stop, pid: pipe.pid! };
}
export async function listPeer(id: string, verify = false) {
  const conn = await connect(id, undefined, verify);
  try {
    const result = await runExec(
      conn.client,
      "PATH=\"$PATH:/opt/homebrew/bin:/usr/local/bin\" LC_ALL=C exec tmux '-L' 'default' '-N' 'list-sessions' '-F' '#{uid}/#{pid}/#{start_time}/#{session_id} #{session_name}'",
      { timeoutMs: 8000 },
    );
    if (result.timedOut || result.truncated)
      throw Error("Incomplete tmux inventory");
    return { ...result, scope: conn.scope };
  } finally {
    conn.stop();
  }
}
export async function attachPeer(
  peer: { id: string; scope: string },
  target?: string,
  cols = 80,
  rows = 24,
): Promise<PluginLocalPty> {
  if (!peer.scope || !target) throw Error("Invalid session");
  const { args } = localTmuxCommand(target);
  const command =
    'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" LC_ALL=C exec tmux ' +
    args.map((a) => "'" + a.replaceAll("'", "'\\''") + "'").join(" ");
  const { client, stop, pid } = await connect(peer.id, peer.scope);
  return new Promise((resolve, reject) => {
    client.once("close", () => reject(Error("SSH closed")));
    client.exec(
      command,
      { pty: { term: "xterm-256color", cols, rows } },
      (err, channel) => {
        if (err) {
          stop();
          reject(err);
          return;
        }
        channel.on("error", stop);
        channel.once("close", stop);
        channel.setEncoding("utf8");
        resolve({
          shell: "tmux",
          pid,
          kill: stop,
          write: (data) => {
            channel.write(data);
          },
          resize: (width, height) => channel.setWindow(height, width, 0, 0),
          onData(fn) {
            channel.on("data", fn);
            return () => channel.off("data", fn);
          },
          onExit(fn) {
            const exit = () => fn(0);
            client.once("close", exit);
            return () => client.off("close", exit);
          },
        });
      },
    );
  });
}
