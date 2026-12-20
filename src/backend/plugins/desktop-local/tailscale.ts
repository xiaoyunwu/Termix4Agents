import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, rename, unlink } from "node:fs/promises";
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
  Tags?: string[];
  PeerAPIURL?: string[];
  TailscaleIPs: string[];
  sshHostKeys?: string[];
};
function socket() {
  return (
    "--socket=" +
    path.join(process.env.ELECTRON_USER_DATA!, "tailscale", "daemon.sock")
  );
}
function validateUsername(value: string) {
  if (
    typeof value !== "string" ||
    (value && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}[$]?$/.test(value))
  ) {
    throw Error("Invalid SSH username");
  }
  return value;
}

async function savedUsername(file: string) {
  try {
    return validateUsername(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

// The desktop always runs local tmux as the OS account. Refresh the
// private record on launch so an account rename cannot change the login used.
export async function localUsername() {
  const { uid, username } = userInfo();
  const file = path.join(
    process.env.ELECTRON_USER_DATA!,
    "tailscale",
    "ssh-users",
    "local-" + uid,
  );
  if ((await readFile(file, "utf8").catch(() => "")) !== username)
    await storeUsername(file, username);
  return username;
}

export async function setPeerUsername(id: string, value: string) {
  const username = validateUsername(value);
  const peer = (await inventory(id)).find((p) => p.id === id);
  if (!peer) throw Error("Unknown Tailscale peer");
  await storeUsername(peer.usernameFile, username);
  return (
    username ||
    (await inventory(id)).find((p) => p.id === id)?.username ||
    userInfo().username
  );
}

async function storeUsername(file: string, username: string) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  await writeFile(tmp, username, { flag: "wx", mode: 0o600 });
  try {
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

const lookups = new Map<string, { until: number; value: Promise<string> }>();
// Only contact the authenticated peer's advertised IPv4 PeerAPI via the
// embedded daemon. No system HTTP proxy, DNS lookup or redirects.
function lookup(peer: Peer, address: string, file: string): Promise<string> {
  const endpoint = peer.PeerAPIURL?.find((url) =>
    url.startsWith("http://" + address + ":"),
  );
  const port = endpoint?.slice(("http://" + address + ":").length);
  if (!port || !/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    return Promise.resolve("");
  const key = file + ":" + endpoint;
  const now = Date.now();
  for (const [id, entry] of lookups) if (entry.until <= now) lookups.delete(id);
  const cached = lookups.get(key);
  if (cached) return cached.value;
  const value = new Promise<string>((resolve) => {
    const child = execFile(
      process.env.TERMIX_PREVIEW_CLI!,
      [socket(), "nc", address, port],
      { timeout: 2000, maxBuffer: 4096, encoding: "utf8" },
      (error, data) => {
        if (error || !/^HTTP\/1\.[01] 204 /.test(data)) return resolve("");
        const name = /^X-Termix-Username: ([^\r\n]+)\r?$/im.exec(
          data.split("\r\n\r\n")[0],
        )?.[1];
        try {
          resolve(validateUsername(name || ""));
        } catch {
          resolve("");
        }
      },
    );
    child.stdin?.on("error", () => resolve(""));
    child.stdin?.write(
      "GET /v0/termix-username HTTP/1.0\r\nHost: " +
        address +
        ":" +
        port +
        "\r\nConnection: close\r\n\r\n",
    );
  }).then(async (name) => {
    if (name && name !== (await savedUsername(file)))
      await storeUsername(file, name);
    return name;
  });
  lookups.set(key, { until: now + 60000, value });
  return value;
}

async function inventory(only?: string) {
  const { stdout } = await promisify(execFile)(
    process.env.TERMIX_PREVIEW_CLI!,
    [socket(), "status", "--json"],
    { timeout: 4000, maxBuffer: 8 * 1024 * 1024 },
  );
  const info = JSON.parse(stdout);
  if (info.BackendState !== "Running" || !info.Self?.Online)
    throw Error("Tailscale offline");
  const eligible = (Object.values(info.Peer ?? {}) as Peer[]).flatMap(
    (peer) => {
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
      return only && only !== id ? [] : [{ id, keys, address, peer }];
    },
  );
  const localUsername = userInfo().username;
  return Promise.all(
    eligible.map(async ({ id, keys, address, peer }) => {
      // Scope overrides to the signed-in account and stable node, never a hostname or IP.
      const key = createHash("sha256")
        .update(JSON.stringify([info.Self.UserID, id]))
        .digest("hex");
      const usernameFile = path.join(
        process.env.ELECTRON_USER_DATA!,
        "tailscale",
        "ssh-users",
        key,
      );
      const own =
        Number.isSafeInteger(peer.UserID) &&
        peer.UserID > 0 &&
        peer.UserID === info.Self.UserID &&
        !peer.Tags?.length &&
        !info.Self.Tags?.length;
      let username = await savedUsername(usernameFile);
      if (!username && own) {
        const remembered = usernameFile + ".discovered";
        if (peer.Online)
          username = await lookup(peer, address, remembered).catch(() => "");
        username ||= await savedUsername(remembered);
      }
      username ||= localUsername;
      const scope = createHash("sha256")
        .update(
          JSON.stringify([info.Self.ID, info.Self.UserID, id, username, keys]),
        )
        .digest("hex");
      return {
        id,
        usernameFile,
        username,
        address,
        keys,
        scope,
        name: peer.HostName || address,
        online: !!peer.Online,
        own,
      };
    }),
  );
}
export async function peers() {
  return (await inventory()).map(({ id, name, online, own, username }) => ({
    username,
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
  const peer = (await inventory(id)).find((p) => p.id === id);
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
      if (
        /tailnet policy does not permit|permission denied|access denied/i.test(
          text,
        )
      ) {
        reject(Error("SSH denied"));
        stop();
        return;
      }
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
    // Wait for buffered SSH banners before classifying a transport close.
    pipe.once("close", () => fail(Error("SSH connection closed")));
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
// AppImage hosts may have no system tmux. Resolve the SSH parent rather
// than searching other users' temporary mount directories.
const remoteTmux =
  'ts_exe=$(readlink "/proc/$PPID/exe" 2>/dev/null || :); case "$ts_exe" in */resources/orca-tailscale/tailscaled) PATH="${ts_exe%/orca-tailscale/tailscaled}/orca-tools/bin:$PATH";; esac; PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin" LC_ALL=C exec tmux ';

export async function listPeer(id: string, verify = false) {
  const conn = await connect(id, undefined, verify);
  try {
    const result = await runExec(
      conn.client,
      remoteTmux +
        "'-L' 'default' '-N' 'list-sessions' '-F' '#{uid}/#{pid}/#{start_time}/#{session_id} #{session_name}'",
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
    remoteTmux +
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
