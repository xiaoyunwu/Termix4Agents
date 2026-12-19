import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  useHosts,
  usePluginApi,
  useTabs,
  type TabProps,
} from "@termix-ssh/plugin-sdk/frontend";
import { useConfirm } from "@termix-ssh/plugin-sdk/ui";
import {
  FolderOpen,
  Plus,
  RefreshCw,
  Trash2,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { View } from "./View";
import "./hosts.css";
import type { Session, Start, HostId } from "../backend/sessions";

const lastView = "termix.remoteView";
function previous(): Session | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(lastView) || "null");
    return value?.host ? value : undefined;
  } catch {
    return undefined;
  }
}
type Peer = { id: `ts-${string}`; name: string; online: boolean; own: boolean };
type Reply<T> = { result: T; error?: string };
function unwrap<T>({ data }: { data: Reply<T> }) {
  if (data.error) throw Error(data.error);
  return data.result;
}

type SessionActions = {
  onSession?: (session: Session, title: string) => void;
  onDelete?: (session: Session) => void;
};
function Host({
  id,
  title,
  auto,
  onSession,
  onDelete,
  onNew,
  revision,
}: SessionActions & {
  id: HostId;
  title: string;
  auto?: boolean;
  onNew?: () => void;
  revision?: number;
}) {
  const local = id === 0;
  const api = usePluginApi(),
    tabs = useTabs(),
    confirm = useConfirm();
  const [resume] = useState(previous);
  const [expanded, toggle] = useState(local || !!auto || resume?.host === id);
  const [sessions, set] = useState<Session[]>([]);
  const [busy, lock] = useState(false);
  const [notice, report] = useState("");
  const [checkpointError, warn] = useState("");
  const serial = useRef(0);
  const openedRecovery = useRef<string | undefined>(undefined);
  async function refresh() {
    const n = ++serial.current;
    try {
      const rows = unwrap(await api.get<Reply<Session[]>>("/sessions/" + id));
      if (serial.current === n) {
        set(rows);
        if (!local && resume?.host === id && !openedRecovery.current) {
          openedRecovery.current = resume.target;
          const match = rows.find(
            (row) =>
              row.host === id &&
              row.scope === resume.scope &&
              row.target === resume.target,
          );
          if (previous()?.host === id && previous()?.target === resume.target) {
            if (match) show(match);
            else {
              localStorage.removeItem(lastView);
              report("Previous remote session changed or ended.");
              return rows;
            }
          }
        }
        if (local)
          void api
            .get<Reply<{ error: string; restoredTarget?: string }>>(
              "/local/checkpoint",
            )
            .then((r) => {
              if (serial.current !== n) return;
              const { error, restoredTarget } = unwrap(r);
              warn(error);
              const restored = rows.find(
                (row) => row.target === restoredTarget,
              );
              if (
                restored &&
                !previous() &&
                openedRecovery.current !== restored.target
              ) {
                openedRecovery.current = restored.target;
                show(restored);
              }
            })
            .catch(() => warn("Checkpoint status unavailable"));
        report(rows.length ? "" : "No sessions");
      }
      return rows;
    } catch (e) {
      if (serial.current === n) {
        set([]);
        report(String(e));
      }
      return [];
    }
  }
  const poll = useEffectEvent(() => void refresh());
  useEffect(() => {
    if (!expanded) return;
    poll();
    const timer = setInterval(() => poll(), 30000);
    return () => {
      clearInterval(timer);
    };
  }, [id, expanded, revision]);
  function show(session: Session) {
    if (session.host === 0) localStorage.removeItem(lastView);
    else {
      const { host, scope, target } = session;
      localStorage.setItem(lastView, JSON.stringify({ host, scope, target }));
    }
    if (onSession) return onSession(session, title);
    tabs.openTab(null, "orca_terminal", {
      label: session.name,
      data: { session },
    });
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    lock(true);
    try {
      await fn();
    } catch (e) {
      report(String(e));
    } finally {
      lock(false);
    }
  }
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <section className="mb-2">
      <div className="flex items-center gap-2 px-2">
        <button
          className="flex flex-1 items-center gap-1 py-2 text-left font-medium"
          onClick={() => toggle(!expanded)}
        >
          <Chevron size={15} />
          {title}
        </button>
        {expanded && (
          <button
            aria-label={"Refresh " + title}
            onClick={() => void refresh()}
          >
            <RefreshCw size={14} />
          </button>
        )}
        {local && onNew && (
          <button
            disabled={busy}
            aria-label="New session"
            onClick={() => {
              toggle(true);
              onNew?.();
            }}
          >
            <Plus size={17} />
          </button>
        )}
      </div>
      {expanded && (
        <div className="pl-5 pr-2">
          {local && checkpointError && (
            <p role="alert" className="text-xs text-destructive">
              {checkpointError}
            </p>
          )}
          {notice && (
            <p role="status" className="text-xs text-muted-foreground">
              {notice}
            </p>
          )}
          {notice.includes("SSH recheck required") && (
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  report("Complete the Tailscale SSH check in your browser.");
                  unwrap(
                    await api.post<Reply<Session[]>>(
                      "/peers/" + id + "/verify",
                      {},
                    ),
                  );
                  await refresh();
                })
              }
            >
              Verify access with Tailscale
            </button>
          )}
          {sessions.map((s) => (
            <div
              key={s.target}
              className="termix-session-row flex items-center gap-2 hover:bg-muted rounded-md px-2"
            >
              <button
                className="flex-1 truncate py-2 text-left font-mono text-sm"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const rows = await refresh();
                    const current = rows.find(
                      (r) => r.target === s.target && r.scope === s.scope,
                    );
                    if (current) show(current);
                    else
                      report((old) =>
                        old && old !== "No sessions"
                          ? old
                          : "Session changed or ended. List refreshed.",
                      );
                  })
                }
              >
                {s.name}
              </button>
              {local && (
                <button
                  disabled={busy}
                  className="termix-session-delete"
                  aria-label={"Delete " + s.name}
                  onClick={() =>
                    run(async () => {
                      if (
                        await confirm({
                          title: "Delete " + s.name + "?",
                          description:
                            "All running work in this local session will stop.",
                          confirmLabel: "Delete",
                        })
                      ) {
                        unwrap(await api.post<Reply<void>>("/local/delete", s));
                        onDelete?.(s);
                        await refresh();
                      }
                    })
                  }
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type FormProps = {
  launchDirectory?: string;
  onClose?: (created: boolean) => void;
  chooseDirectory?: () => Promise<string | null>;
};

export function NewSession({
  onClose,
  chooseDirectory,
  launchDirectory = "",
}: FormProps) {
  const [directory, setDirectory] = useState(launchDirectory);
  const [label, setLabel] = useState("");
  const [agent, setAgent] = useState<Start["agent"]>(null);
  const [command, setCommand] = useState("");
  const [instruction, setInstruction] = useState("");
  const api = usePluginApi();
  const tabs = useTabs();
  const [busy, lock] = useState(false);
  const [error, report] = useState("");
  const [starting, setStarting] = useState(false);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    lock(true);
    report("");
    try {
      await fn();
    } catch (e) {
      report(String(e));
    } finally {
      setStarting(false);
      lock(false);
    }
  }
  return (
    <form
      className="flex flex-col gap-4 bg-background text-foreground text-sm p-6"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) onClose?.(false);
      }}
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          setStarting(true);
          const session = unwrap(
            await api.post<Reply<Session>>("/local/create", {
              label: label.trim(),
              ...(directory ? { directory } : {}),
              ...(agent === null
                ? { agent: null }
                : { agent, command: command.trim(), instruction }),
            }),
          );
          localStorage.removeItem(lastView);
          tabs.openTab(null, "orca_terminal", {
            label: session.name,
            data: { session },
          });
          onClose?.(true);
        });
      }}
    >
      <h3 className="text-xl font-semibold">New session</h3>
      <label>
        Label
        <input
          autoFocus
          required
          maxLength={64}
          className="mt-1 w-full rounded border bg-background p-2"
          placeholder="Fix login"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <div>
        Home directory
        <button
          type="button"
          aria-label="Choose home directory"
          title={directory || "Your home directory"}
          className="mt-1 flex w-full items-center gap-2 rounded border bg-background p-2 text-left"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              if (!chooseDirectory) throw Error("Directory picker unavailable");
              const path = await chooseDirectory();
              if (path) setDirectory(path);
            })
          }
        >
          <FolderOpen className="shrink-0" size={16} />
          <span className="break-all">{directory || "~"}</span>
        </button>
        {directory !== launchDirectory && (
          <button
            type="button"
            className="mt-1 text-xs underline"
            onClick={() => setDirectory(launchDirectory)}
          >
            Reset to launch directory
          </button>
        )}
      </div>
      <label>
        Agent
        <select
          className="mt-1 w-full rounded border bg-background p-2"
          value={agent ?? ""}
          onChange={(e) => {
            const next = (e.target.value || null) as Start["agent"];
            setAgent(next);
            if (next !== null) setCommand(next === "custom" ? "" : next);
          }}
        >
          <option value="">None (raw tmux)</option>
          <option value="codex">Codex</option>
          <option value="claude">Claude Code</option>
          <option value="custom">Custom CLI</option>
        </select>
      </label>
      {agent !== null ? (
        <>
          <label>
            CLI command
            <input
              required
              maxLength={512}
              className="mt-1 w-full rounded border bg-background p-2 font-mono"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
          </label>
          <label>
            Instruction (optional)
            <textarea
              rows={4}
              maxLength={16384}
              className="mt-1 w-full rounded border bg-background p-2"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            {agent === "custom"
              ? "Leave the instruction blank to start interactively."
              : `If prompted, sign in to ${agent === "codex" ? "OpenAI" : "Claude"} in the terminal.`}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          Start a normal tmux shell.
        </p>
      )}
      {starting && <p role="status">Starting the tmux server…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-5">
        <button type="button" disabled={busy} onClick={() => onClose?.(false)}>
          Cancel
        </button>
        <button
          disabled={busy}
          className="rounded bg-primary px-5 py-2 text-primary-foreground"
        >
          Start
        </button>
      </div>
    </form>
  );
}

export function Hosts({
  onNew,
  revision,
  activeSession,
  ...actions
}: SessionActions & {
  activeSession?: Session;
  onNew?: () => void;
  revision?: number;
}) {
  const { hosts } = useHosts();
  // Preserve the most recently focused remote view across app restarts.
  // An empty stage on startup must not erase a pending remote selection.
  const hadActive = useRef(false);
  useEffect(() => {
    if (activeSession?.host) {
      const { host, scope, target } = activeSession;
      localStorage.setItem(lastView, JSON.stringify({ host, scope, target }));
    } else if (activeSession || hadActive.current) {
      localStorage.removeItem(lastView);
    }
    hadActive.current = !!activeSession;
  }, [activeSession?.host, activeSession?.scope, activeSession?.target]);
  const api = usePluginApi();
  const [peers, setPeers] = useState<Peer[]>([]);
  const [offline, setOffline] = useState(false);
  const discover = useEffectEvent(async (signal: AbortSignal) => {
    try {
      const rows = unwrap(await api.get<Reply<Peer[]>>("/peers"));
      if (signal.aborted) return;
      setPeers(
        rows.filter((p) => typeof p.id === "string" && p.id.startsWith("ts-")),
      );
      setOffline(false);
    } catch {
      if (!signal.aborted) setOffline(true);
    }
  });
  useEffect(() => {
    const ctrl = new AbortController();
    void discover(ctrl.signal);
    const timer = setInterval(() => void discover(ctrl.signal), 30000);
    return () => {
      ctrl.abort();
      clearInterval(timer);
    };
  }, []);
  return (
    <div className="p-2 text-sm">
      <h2 className="p-2 text-lg font-semibold">Hosts</h2>
      <Host
        {...actions}
        id={0}
        title="This computer"
        onNew={onNew}
        revision={revision}
      />
      {offline && <p role="status">Tailscale discovery unavailable</p>}
      {peers.map((p) =>
        p.online ? (
          <Host {...actions} key={p.id} id={p.id} title={p.name} auto={p.own} />
        ) : (
          <p className="px-2 text-muted-foreground" key={p.id}>
            {p.name} · Offline
          </p>
        ),
      )}
      {hosts
        .filter(
          (h) =>
            h.enableSsh &&
            h.pluginSettings?.["orca-workspace"]?.enableOrca === true &&
            Number(h.id) > 0,
        )
        .map((h) => (
          <Host
            {...actions}
            key={h.id}
            id={Number(h.id)}
            title={h.name || h.ip}
          />
        ))}
    </div>
  );
}

export function Workspace({ tab, isVisible }: TabProps) {
  const session = tab.data?.session as Session | undefined;
  return session ? (
    <View session={session} visible={isVisible} />
  ) : (
    <p>Select a session in Hosts.</p>
  );
}
