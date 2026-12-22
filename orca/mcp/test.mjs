import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("MCP controls only the current parent's local sub-sessions", async (t) => {
  const dir = mkdtempSync("/tmp/termix-mcp-");
  const folder = dir + "/tmux-" + process.getuid();
  mkdirSync(folder, { mode: 0o700 });
  const env = {
    HOME: dir,
    TMUX_TMPDIR: dir,
    PATH: process.env.PATH,
    SHELL: "/bin/sh",
    LANG: "C.UTF-8",
  };
  const socket = folder + "/default";
  const tmux = (...args) =>
    execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], {
      env,
      encoding: "utf8",
    }).trim();
  const [pid, pane] = tmux(
    "new-session",
    "-d",
    "-P",
    "-F",
    "#{pid} #{pane_id}",
    "-s",
    "Parent",
    "-c",
    dir,
  ).split(" ");
  t.after(() => {
    // Only the disposable socket created in this private directory.
    const sessions = tmux("list-sessions", "-F", "#{session_id}").split("\n");
    for (const sid of sessions) tmux("kill-session", "-t", sid);
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(
    execFileSync(
      "tmux",
      ["-N", "-L", "default", "display-message", "-p", "#{pid}"],
      { env, encoding: "utf8" },
    ).trim(),
    pid,
  );
  tmux("new-session", "-d", "-s", "Other");
  async function connect(args, extra = {}) {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          fileURLToPath(new URL("./server.mjs", import.meta.url)),
          ...args,
        ],
        env: { ...env, ...extra },
      }),
    );
    t.after(() => client.close());
    return client;
  }
  const main = await connect([], {
    TMUX: socket + "," + pid + ",0",
    TMUX_PANE: pane,
  });
  const other = await connect(["--parent", "Other"]);
  const call = (client, name, args = {}) =>
    client.callTool({
      name: name + "_subsession" + (name === "list" ? "s" : ""),
      arguments: args,
    });
  async function ok(name, args) {
    const result = await call(main, name, args);
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent;
  }
  assert.equal((await main.listTools()).tools.length, 6);
  assert.deepEqual((await ok("list")).sessions, []);
  assert.equal(
    (await call(main, "create", { name: "bad;name" })).isError,
    true,
  );
  const missing = await connect(["--parent", "Missing"]);
  assert.equal((await call(missing, "list")).isError, true);
  assert.equal(
    (
      await call(main, "create", {
        name: "Worker",
        directory: dir + "/missing",
      })
    ).isError,
    true,
  );
  const { id } = await ok("create", { name: "Worker" });
  const reopened = await connect(["--parent", "Parent"]);
  assert.deepEqual((await call(reopened, "list")).structuredContent.sessions, [
    { id, name: "Worker" },
  ]);
  assert.equal((await call(main, "create", { name: "Worker" })).isError, true);
  assert.equal(
    (await call(main, "send", { id: "bad;name", text: "x" })).isError,
    true,
  );
  assert.deepEqual((await ok("list")).sessions, [{ id, name: "Worker" }]);
  assert.equal(
    tmux("display-message", "-pt", "=Worker:", "#{pane_current_path}"),
    dir,
  );
  assert.equal((await call(other, "read", { id })).isError, true);
  assert.equal(
    (await call(other, "close", { id, confirm: true })).isError,
    true,
  );
  assert.equal(
    (await call(main, "send", { id, text: "echo unexpected\n" })).isError,
    true,
  );
  const marker = dir + "/done";
  await ok("send", { id, text: "printf 'hello %s' '世界' > done;" });
  await delay(100);
  assert.ok(!existsSync(marker));
  await ok("send", { id, text: " cat done", enter: true });
  for (let n = 0; n < 40 && !existsSync(marker); n++) await delay(50);
  assert.ok(existsSync(marker));
  assert.match((await ok("read", { id })).output, /hello 世界/);
  await ok("interrupt", { id });
  const otherPane = tmux(
    "split-window",
    "-d",
    "-P",
    "-F",
    "#{pane_id}",
    "-t",
    "=Worker:",
  );
  assert.equal((await call(main, "send", { id, text: "x" })).isError, true);
  tmux("kill-pane", "-t", otherPane);
  assert.equal((await call(main, "close", { id })).isError, true);
  await ok("close", { id, confirm: true });
  assert.deepEqual((await ok("list")).sessions, []);
  tmux("new-session", "-d", "-s", "Worker");
  assert.equal((await call(main, "read", { id })).isError, true);
  assert.equal(
    (await call(main, "close", { id, confirm: true })).isError,
    true,
  );
  assert.ok(tmux("list-sessions", "-F", "#{session_name}").includes("Worker"));
  tmux("kill-session", "-t", "=Parent:");
  tmux("new-session", "-d", "-s", "Parent");
  assert.equal(
    (await call(reopened, "create", { name: "Replacement" })).isError,
    true,
  );
});
