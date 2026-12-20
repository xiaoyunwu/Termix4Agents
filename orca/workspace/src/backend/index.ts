import type {
  PluginContext,
  PluginWebSocketConnection,
} from "@termix-ssh/plugin-sdk/backend";
import type { Router, Request } from "express";
import type { Client, ClientChannel } from "ssh2";
import type { WebSocket } from "ws";
import {
  checkTarget,
  connectionError,
  create,
  list,
  remoteAttach,
  remoteHost,
  remove,
  recover,
  scopeOf,
  type Session,
  type HostId,
} from "./sessions.js";

async function desktop(ctx: PluginContext) {
  if (!(await ctx.desktop.local.available()))
    throw Error("Embedded desktop required");
}

function size(n: unknown, max: number) {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 2 || n > max)
    throw Error("Invalid terminal size");
  return n;
}

export async function attach(
  ctx: PluginContext,
  connection: PluginWebSocketConnection,
) {
  const ws = connection.socket as WebSocket;
  let stop = () => {};
  ws.once("close", () => stop());
  ws.on("error", () => ws.close());
  const send = (data: string) => {
    if (ws.readyState === 1) ws.send(data);
  };
  try {
    if (
      !connection.userId ||
      !connection.isDataUnlocked() ||
      !(await ctx.rbac.hasFor(connection.userId, "use"))
    )
      throw Error("Access denied");
    await desktop(ctx);
    const query = new URL(
      (connection.request as Request).url,
      "http://localhost",
    ).searchParams;
    const session: Session = JSON.parse(query.get("session") || "null");
    const { host, scope, target } = session;
    checkTarget(target);
    const cols = size(Number(query.get("cols")), 500),
      rows = size(Number(query.get("rows")), 300);
    let write: (data: string) => void, resize: (c: number, r: number) => void;
    if (
      (host === 0 && scope === "local") ||
      (typeof host === "string" && /^ts-[a-zA-Z0-9_-]+$/.test(host))
    ) {
      const pty = await ctx.desktop.local.pty.spawn({
        tmuxTarget: target,
        ...(typeof host === "string"
          ? { tailscalePeer: { id: host, scope } }
          : {}),
        cols,
        rows,
      });
      stop = () => pty.kill();
      if (pty.shell !== "tmux") {
        stop();
        throw Error("Desktop lacks exact attach");
      }
      pty.onData(send);
      pty.onExit(() => ws.close());
      write = pty.write;
      resize = pty.resize;
    } else {
      if (typeof host !== "number") throw Error("Unknown host");
      if ((await remoteHost(ctx, host)) !== scope) throw Error("Host changed");
      const conn = await ctx.ssh.connect<Client>(host, {
        purpose: "tmux",
        profile: "terminal",
      });
      stop = () => conn.dispose();
      conn.client.once("close", () => ws.close());
      if (ws.readyState !== 1) {
        stop();
        return;
      }
      if (scopeOf(conn.host) !== scope) throw Error("Account changed");
      const channel = await new Promise<ClientChannel>((resolve, reject) => {
        conn.client.exec(
          remoteAttach(target),
          { pty: { term: "xterm-256color", cols, rows } },
          (err, ch) => (err ? reject(err) : resolve(ch)),
        );
      });
      channel.setEncoding("utf8");
      channel.on("data", send);
      channel.on("error", () => ws.close());
      channel.on("close", () => ws.close());
      write = (data) => channel.write(data);
      resize = (c, r) => channel.setWindow(r, c, 0, 0);
    }
    if (ws.readyState !== 1) {
      stop();
      return;
    }
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "detach") {
          stop();
          stop = () => {};
          ws.close();
        } else if (
          msg.type === "input" &&
          typeof msg.data === "string" &&
          msg.data.length <= 65536
        )
          write(msg.data);
        else if (msg.type === "resize")
          resize(size(msg.cols, 500), size(msg.rows, 300));
        else ws.close(1008);
      } catch {
        ws.close(1008);
      }
    });
  } catch (e) {
    ws.close(1008, connectionError(e));
  }
}

export function activate(ctx: PluginContext) {
  let checkpointError = "";
  let restoredTarget: string | undefined;
  let hadSessions = false;
  let checking: Promise<void> | undefined;
  async function checkpoint(action: "check" | "save" = "save") {
    try {
      await desktop(ctx);
      const result = await recover(ctx, action);
      checkpointError = result.warnings.join(". ");
      if (result.created) restoredTarget = result.targets[0];
      hadSessions = result.saved > 0 && !result.warnings.length;
    } catch {
      checkpointError = "Checkpoint failed. Previous recovery data kept.";
    }
  }
  // Run once per desktop launch. Wait for recovery before serving the first
  // inventory, but don't hold up plugin activation while restoring many panes.
  let startup: Promise<void> | undefined;
  async function sessions(host: HostId) {
    if (host !== 0) return list(ctx, host);
    let rows = await list(ctx, 0);
    // Only check after the live list disappears. The helper independently
    // verifies that the server stopped before it creates any shells.
    if (!rows.length && hadSessions) {
      checking ??= checkpoint("check").finally(() => {
        checking = undefined;
      });
      await checking;
      rows = await list(ctx, 0);
    }
    hadSessions = rows.length > 0;
    return rows;
  }
  const router = ctx.http.router<Router>();
  router.use(ctx.rbac.require("use") as never);
  function handle(
    fn: (req: Request) => Promise<unknown>,
  ): import("express").RequestHandler {
    return async (req, res) => {
      try {
        await desktop(ctx);
        await (startup ??= checkpoint("check"));
        res.json({ result: await fn(req) });
      } catch (e) {
        res.json({
          error: e instanceof Error ? e.message : "Session request failed",
        });
      }
    };
  }
  router.get(
    "/local/username",
    handle(async () => ctx.desktop.local.localUsername?.() ?? ""),
  );
  router.get(
    "/peers",
    handle(async () => ctx.desktop.local.tailscalePeers?.() ?? []),
  );
  router.get(
    "/sessions/:id",
    handle((req) => {
      const id = String(req.params.id);
      return sessions(id.startsWith("ts-") ? (id as HostId) : Number(id));
    }),
  );
  router.post(
    "/peers/:id/username",
    handle(async (req) => {
      if (!ctx.desktop.local.tailscaleSetUsername)
        throw Error("Tailscale unavailable");
      return ctx.desktop.local.tailscaleSetUsername(
        String(req.params.id),
        req.body?.username,
      );
    }),
  );
  router.post(
    "/peers/:id/verify",
    handle((req) => {
      const id = String(req.params.id);
      if (!id.startsWith("ts-")) throw Error("Unknown peer");
      return list(ctx, id as HostId, true);
    }),
  );
  router.post(
    "/local/create",
    handle(async (req) => {
      const session = await create(ctx, req.body);
      // A checkpoint failure must never prompt the caller to create twice.
      await checkpoint();
      return session;
    }),
  );
  router.get(
    "/local/checkpoint",
    handle(async () => ({ error: checkpointError, restoredTarget })),
  );
  router.post(
    "/local/delete",
    handle(async (req) => {
      const result = await remove(ctx, req.body);
      hadSessions = result.saved > 0;
      if (req.body.target === restoredTarget) restoredTarget = undefined;
      checkpointError = "";
    }),
  );
  ctx.ws.route("/attach", (conn) => attach(ctx, conn));
}
