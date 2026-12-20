import { strict as assert } from "node:assert";
import { spawn, execFileSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import ssh from "ssh2";
import pty from "node-pty";
import { spawnLocalPty } from "../../src/backend/plugins/desktop-local/local-pty.ts";
import { runExec } from "../../src/backend/plugins/ctx-ssh-exec.ts";
import { activate, attach } from "../workspace/src/backend/index.ts";
import {
  list,
  create,
  remove,
  remoteList,
  remoteAttach,
  createArgs,
  inventory,
  guarded,
  type Session,
} from "../workspace/src/backend/sessions.ts";
import type {
  PluginContext,
  PluginWebSocketConnection,
} from "@termix-ssh/plugin-sdk/backend";

import {
  peers,
  setPeerUsername,
  localUsername,
  listPeer,
  attachPeer,
} from "../../src/backend/plugins/desktop-local/tailscale.ts";
const root = mkdtempSync(tmpdir() + "/orca-");
const local = root + "/local",
  peer = root + "/peer";
for (const dir of [local, peer]) mkdirSync(dir);
delete process.env.TMUX;
process.env.TMUX_TMPDIR = local;
process.env.HOME = root;
const env = (dir: string) => ({
  ...process.env,
  TMUX_TMPDIR: dir,
  TERM: "xterm-256color",
  SHELL: "/bin/sh",
});
function tmux(dir: string, ...args: string[]) {
  return execFileSync("tmux", ["-L", "default", ...args], {
    env: env(dir),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
async function until(test: () => boolean, reason: string) {
  for (let i = 0; i < 100; i++) {
    if (test()) return;
    await delay(40);
  }
  throw Error(reason);
}
const key = ssh.utils.generateKeyPairSync("ed25519");
const hostKey = key.private;
const pub = Buffer.from(key.public.split(" ")[1], "base64");
const password = randomUUID();
const allowed = new Set([remoteList]);
import { userInfo } from "node:os";
let requireUser = userInfo().username;
const server = new ssh.Server({ hostKeys: [hostKey] }, (client) => {
  client.on("error", () => {});
  client.on("authentication", (auth) => {
    if (auth.method === "none" && auth.username === requireUser) auth.accept();
    else if (auth.method === "password" && auth.password === password)
      auth.accept();
    else auth.reject();
  });
  client.on("ready", () =>
    client.on("session", (accept) => {
      const session = accept();
      session.on("pty", (ok) => ok());
      session.on("exec", (accept, reject, { command }) => {
        if (!allowed.has(command)) {
          reject();
          return;
        }
        const stream = accept();
        if (command === remoteList) {
          const child = spawn("/bin/sh", ["-c", command], { env: env(peer) });
          child.stdout.on("data", (s) => stream.write(s));
          child.stderr.on("data", (s) => stream.stderr.write(s));
          child.on("close", (code) => {
            stream.exit(code ?? 1);
            stream.end();
          });
        } else {
          const term = pty.spawn("/bin/sh", ["-c", command], {
            env: env(peer),
          });
          term.onData((s) => stream.write(s));
          term.onExit(() => stream.end());
          stream.on("data", (s) => term.write(s.toString()));
          stream.on("close", () => term.kill());
          client.once("close", () => term.kill());
        }
      });
    }),
  );
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const host = {
  id: 7,
  ip: "127.0.0.1",
  port: server.address().port,
  username: "test",
};
let active: ssh.Client;
async function connect() {
  const client = new ssh.Client();
  client.connect({
    host: host.ip,
    port: host.port,
    username: host.username,
    password,
    hostVerifier: (k) => k.equals(pub),
  });
  await once(client, "ready");
  active = client;
  return { client, host, dispose: () => client.end() };
}
const ctx = {
  desktop: { local: { available: () => true, pty: { spawn: spawnLocalPty } } },
  rbac: { hasFor: () => true },
  settings: { getHost: () => true },
  hosts: { get: () => host },
  process: {
    run(file: string, args: string[], options: { cwd?: string }) {
      const child = spawn(file, args, { env: env(local), cwd: options.cwd });
      const output = { stdout: "", stderr: "", truncated: false };
      child.stdout.on("data", (chunk) => (output.stdout += chunk));
      child.stderr.on("data", (chunk) => (output.stderr += chunk));
      return {
        exited: once(child, "close").then(([code]) => ({ code, output })),
      };
    },
  },
  ssh: {
    connect,
    async exec(id: number, command: string) {
      assert.equal(id, host.id);
      const { client, dispose } = await connect();
      try {
        return await runExec(client as never, command);
      } finally {
        dispose();
      }
    },
  },
} as unknown as PluginContext;

class Socket extends EventEmitter {
  readyState = 1;
  data = "";
  send(s: string) {
    this.data += s;
  }
  close() {
    if (this.readyState === 1) {
      this.readyState = 3;
      this.emit("close");
    }
  }
  input() {
    this.emit("message", JSON.stringify({ type: "input", data: "go\r" }));
  }
}
const sockets: Socket[] = [];
async function open(s: Session) {
  const socket = new Socket();
  sockets.push(socket);
  const request = {
    url:
      "/attach?cols=80&rows=24&session=" +
      encodeURIComponent(JSON.stringify(s)),
  };
  await attach(ctx, {
    socket,
    request,
    userId: "test",
    isDataUnlocked: () => true,
  } as unknown as PluginWebSocketConnection);
  return socket;
}
async function verifyCheckpointEvents() {
  type Handler = (
    req: { body: unknown; params: { id: string } },
    res: { json: (reply: { result?: unknown; error?: string }) => void },
  ) => Promise<void>;
  const routes = new Map<string, Handler>();
  const register = (path: string, handler: Handler) =>
    routes.set(path, handler);
  // No schedule API here. Startup and mutation routes own the checkpoints.
  activate({
    ...ctx,
    http: { router: () => ({ use: () => {}, get: register, post: register }) },
    rbac: { require: () => () => {} },
    ws: { route: () => {} },
  } as unknown as PluginContext);
  async function request(path: string, body?: unknown) {
    let result: unknown;
    await routes.get(path)!(
      { body, params: { id: "0" } },
      {
        json: (reply) => {
          assert.equal(reply.error, undefined);
          result = reply.result;
        },
      },
    );
    return result;
  }
  assert(!routes.has("/local/restore"));
  await delay(100);
  assert(!existsSync(root + "/.termix-orca/recover.log"));
  const events = () =>
    readFileSync(root + "/.termix-orca/recover.log", "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(" ").slice(1, 3).join(" "));
  await request("/sessions/:id");
  const session = await request("/local/create", {
    agent: null,
    label: "EventTest",
  });
  await request("/sessions/:id");
  await request("/local/checkpoint");
  assert.deepEqual(events(), ["check saved=0", "save saved=1"]);
  tmux(local, "kill-server");
  await delay(150);
  const [restored] = (await request("/sessions/:id")) as Session[];
  assert.equal(restored.name, "EventTest");
  assert.notEqual(restored.target, (session as Session).target);
  assert.equal(
    ((await request("/local/checkpoint")) as any).restoredTarget,
    restored.target,
  );
  await request("/local/delete", restored);
  assert.deepEqual(await request("/sessions/:id"), []);
  assert.deepEqual(await request("/sessions/:id"), []);
  assert.deepEqual(events(), [
    "check saved=0",
    "save saved=1",
    "check saved=1",
    "delete saved=0",
  ]);
}
try {
  await verifyCheckpointEvents();
  const cli = root + "/agent";
  writeFileSync(
    cli,
    '#!/bin/sh\necho "marker:$#:$1"\ni=0\nwhile read line; do i=$((i+1)); echo "counter=$i pid=$$"; done\n',
    { mode: 0o700 },
  );
  const start = {
    agent: "custom" as const,
    label: "Same name",
    command: cli,
    instruction: "literal $(false) ' ;",
  };
  assert.throws(() => createArgs({ ...start, command: "codex; exit" }));
  assert.throws(() => guarded("1/2/3/$4;kill-server", "kill-session"));
  assert.throws(() =>
    inventory({ code: 1, stdout: "", stderr: "Permission denied" }, 0, "local"),
  );
  assert.deepEqual(await list(ctx, 0), []);
  const a = await create(ctx, start);
  assert.equal(
    tmux(local, "display", "-p", "#{socket_path}"),
    local + "/tmux-" + process.getuid!() + "/default",
  );
  await assert.rejects(create(ctx, start), /already/);
  for (const agent of ["codex", "claude"] as const) {
    const command = root + "/" + agent;
    writeFileSync(
      command,
      `#!/bin/sh
case "$*" in
  --help) echo '  auth   Manage login' ;;
  "login status"|"auth status") test -f "$0.ok" ;;
  login|"auth login") echo SIGNIN; test -f "$0.allow" && touch "$0.ok" ;;
  *) echo "RUN:$#:$1" ;;
esac
`,
      { mode: 0o700 },
    );
    for (const step of ["failed", "first", "reuse"]) {
      if (step === "first") writeFileSync(command + ".allow", "");
      const label = agent + step;
      const session = await create(ctx, {
        agent,
        command,
        label,
        instruction: "test task",
      });
      const pane = () => tmux(local, "capture-pane", "-pt", label + ":");
      await until(
        () =>
          pane().includes(
            step === "failed" ? "Sign-in failed" : "RUN:1:test task",
          ),
        label,
      );
      assert.equal(pane().includes("SIGNIN"), step !== "reuse");
      assert.equal(pane().includes("RUN:"), step !== "failed");
      await remove(ctx, session);
    }
  }
  const b = await create(ctx, { ...start, label: "Blank", instruction: "" });
  const directory = root + "/project with spaces #() ;";
  mkdirSync(directory);
  assert.throws(() => createArgs({ ...start, directory: "relative" }));
  const project = await create(ctx, { ...start, label: "Project", directory });
  const raw = await create(ctx, { agent: null, label: "Shell", directory });
  for (const label of ["Project", "Shell"]) {
    // tmux can report the server's cwd until the new pane finishes chdir.
    await until(
      () =>
        tmux(local, "display", "-pt", label + ":", "#{pane_current_path}") ===
        directory,
      label + " did not enter the selected directory",
    );
  }
  await remove(ctx, project);
  const shell = await open(raw);
  await until(() => shell.data.length > 0, "raw attach");
  shell.emit(
    "message",
    JSON.stringify({ type: "input", data: "printf 'raw-%s\\n' shell\r" }),
  );
  await until(() => shell.data.includes("raw-shell"), "raw shell input");
  assert.equal(
    tmux(
      local,
      "display-message",
      "-p",
      "-t",
      raw.name,
      "#{pane_current_path}",
    ),
    directory,
  );
  shell.close();
  await remove(ctx, raw);
  const blank = await open(b);
  await until(
    () => blank.data.includes("marker:0:"),
    "blank instruction passed an argument",
  );
  blank.close();
  function assertBlankStatus(dir: string, name: string) {
    const option = (key: string) =>
      tmux(dir, "show-options", "-v", "-t", "=" + name + ":", key);
    assert.equal(option("status"), "on");
    assert.equal(option("status-format[0]"), "");
    assert.equal(option("status-style"), "default");
  }
  tmux(local, "set-option", "-t", "=" + a.name + ":", "status", "off");
  const first = await open(a);
  await until(
    () => first.data.includes("marker:1:" + start.instruction),
    "literal local marker missing " + first.data,
  );
  assertBlankStatus(local, a.name);
  assert.equal(tmux(local, "show-options", "-gv", "status"), "on");
  first.input();
  await until(() => first.data.includes("counter=1"), "local input");
  first.close();
  await until(() => tmux(local, "list-clients") === "", "local detach");
  tmux(peer, "new-session", "-d", "-s", start.label, cli, "remote");
  const [r] = await list(ctx, 7);
  allowed.add(remoteAttach(r.target));
  await assert.rejects(remove(ctx, r), /Local/);
  const remote = await open(r);
  await until(
    () => remote.data.includes("marker:1:remote"),
    "remote marker missing",
  );
  assertBlankStatus(peer, r.name);
  assert(!remote.data.includes("literal"));
  remote.input();
  await until(() => remote.data.includes("counter=1"), "remote input");
  const pid = remote.data.match(/counter=1 pid=(\d+)/)![1];
  active.destroy();
  await until(() => tmux(peer, "list-clients") === "", "SSH disconnect");
  const back = await open(r);
  await until(() => back.data.includes("marker:1:remote"), "reconnect");
  back.input();
  await until(
    () => back.data.includes("counter=2 pid=" + pid),
    "original process missing",
  );
  back.close();
  assert.deepEqual(await list(ctx, 7), [r]);
  // Route a private CLI fixture into the real loopback SSH server.
  process.env.TERMIX_PREVIEW_CLI = root + "/test-cli";
  process.env.ELECTRON_USER_DATA = root;
  assert.equal(await localUsername(), userInfo().username);
  assert.equal(
    readFileSync(root + "/tailscale/ssh-users/local-" + userInfo().uid, "utf8"),
    userInfo().username,
  );
  const fixture = (sshKey: string, os = "linux", owner = 1, api = true) =>
    writeFileSync(
      root + "/test-cli",
      `#!/usr/bin/python3 -I
import os,socket,sys
if sys.argv[1]!="--socket=${root}/tailscale/daemon.sock":sys.exit(1)
if sys.argv[2]=="status":
 print('${JSON.stringify({ BackendState: "Running", Self: { ID: "self", Online: true, UserID: 1 }, Peer: { linux: { ID: "abc", OS: os, HostName: "Test", Online: true, UserID: owner, PeerAPIURL: api ? ["http://100.64.0.1:5678"] : [], sshHostKeys: [sshKey.trim()], TailscaleIPs: ["100.64.0.1"] }, other: { OS: "linux" } } })}')
elif sys.argv[2:]==["nc","100.64.0.1","5678"]:
 assert sys.stdin.readline().startswith("GET /v0/termix-username HTTP/1.0")
 sys.stdout.write("HTTP/1.0 204 No Content\\r\\nX-Termix-Username: remoteuser\\r\\n\\r\\n")
elif sys.argv[2:]==["nc","100.64.0.1","22"]:
 import select
 s=socket.create_connection(("127.0.0.1",${host.port}))
 while True:
  for src in select.select([0,s],[],[])[0]:
   data=os.read(0,65536) if src==0 else s.recv(65536)
   if not data: sys.exit()
   if src==0:s.sendall(data)
   else:os.write(1,data)
`,
      { mode: 0o700 },
    );
  fixture(key.public);
  assert.deepEqual(await peers(), [
    {
      id: "ts-abc",
      name: "Test",
      online: true,
      own: true,
      username: "remoteuser",
    },
  ]);
  fixture(key.public, "linux", 2);
  assert.equal((await peers())[0]?.username, userInfo().username);
  fixture(key.public, "macOS", 1, false);
  assert.equal((await peers())[0]?.username, "remoteuser");
  await assert.rejects(setPeerUsername("ts-abc", "bad name"), /Invalid/);
  await assert.rejects(setPeerUsername("ts-unknown", "someone"), /Unknown/);
  requireUser = "anotheruser";
  assert.equal(await setPeerUsername("ts-abc", requireUser), requireUser);
  assert.equal((await peers())[0]?.username, requireUser);
  assert.equal((await peers())[0]?.id, "ts-abc");
  const remoteInventory = await listPeer("ts-abc");
  assert(remoteInventory.stdout.includes(r.target));
  const selected = { id: "ts-abc", scope: remoteInventory.scope };
  const tunnel = await attachPeer(selected, r.target);
  let screen = "";
  tunnel.onData((data) => (screen += data));
  await until(
    () => screen.includes("counter=2 pid=" + pid),
    "Tailscale SSH reattach",
  );
  tunnel.kill();
  assert.equal(await setPeerUsername("ts-abc", ""), "remoteuser");
  await assert.rejects(attachPeer(selected, r.target), /changed/);
  await setPeerUsername("ts-abc", requireUser);
  fixture(ssh.utils.generateKeyPairSync("ed25519").public);
  await assert.rejects(attachPeer(selected, r.target), /changed/);
  await assert.rejects(listPeer("ts-abc"), /host key changed/i);
  const again = await open(a);
  await until(() => again.data.includes("counter=1"), "local state lost");
  again.close();
  await remove(ctx, a);
  const replacement = await create(ctx, start);
  const stale = await open(a);
  await until(() => stale.readyState === 3, "stale attachment");
  assert(!stale.data.includes("marker:"));
  await assert.rejects(remove(ctx, a));
  assert.deepEqual(await list(ctx, 0), [b, replacement]);
  tmux(peer, "kill-server");
  await delay(100);
  tmux(peer, "new-session", "-d", "-s", start.label, cli, "replacement");
  const old = await open(r);
  await until(() => old.readyState === 3, "server generation reused");
  assert(!old.data.includes("replacement"));
  assert.equal((await list(ctx, 7)).length, 1);
  console.log(
    "PASS local create, literal and empty prompts, switch, detach, stale delete/open, loopback SSH reconnect, generation change",
    { local: a.target, remote: r.target, pid },
  );
} finally {
  sockets.forEach((s) => s.close());
  server.close();
  for (const dir of [local, peer]) {
    try {
      tmux(dir, "kill-server");
    } catch {}
  }
  rmSync(root, { recursive: true, force: true });
}
