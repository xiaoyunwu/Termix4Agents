import { NeedsInput, Activity } from "../../../SessionIndicators";
import { Reminders } from "./Reminders";
import { ProfileButton, UserSettings, useProfile } from "./UserSettings";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  useShell,
  usePluginComponent,
  useTabs,
  type ShellTabState,
} from "@termix-ssh/plugin-sdk/frontend";
import {
  SurfaceScope,
  ShellConfirmCapture,
  TabStage,
} from "@termix-ssh/plugin-sdk/ui";

type Session = {
  host: number | string;
  scope: string;
  target: string;
  name: string;
};
function sessionOf(tab: ShellTabState) {
  return tab.data?.session as Session | undefined;
}
function findSession(tabs: ShellTabState[], session: Session) {
  return tabs.find((tab) => {
    const other = sessionOf(tab);
    return (
      other &&
      other.host === session.host &&
      other.scope === session.scope &&
      other.target === session.target
    );
  });
}

function useSessionFlag(channel: string, flag: string) {
  const [ids, setIds] = useState(new Set<string>());
  useEffect(() => {
    function update(event: Event) {
      const detail = (event as CustomEvent).detail;
      setIds((old) => {
        const next = new Set(old);
        if (detail[flag]) next.add(detail.tabId);
        else next.delete(detail.tabId);
        return next;
      });
    }
    window.addEventListener(channel, update);
    return () => window.removeEventListener(channel, update);
  }, [channel, flag]);
  return ids;
}

export function Layout() {
  const shell = useShell();
  const tabs = useTabs();
  const profile = useProfile();
  const waiting = useSessionFlag("orca-question", "waiting");
  const working = useSessionFlag("orca-working", "working");
  const [settings, setSettings] = useState(false);
  function back() {
    setSettings(false);
    requestAnimationFrame(() => selected.current?.focus());
  }
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shell?.tabs.activeId, settings]);
  const Hosts = usePluginComponent("orca.hosts");

  const NewSession = usePluginComponent("orca.newSession");
  const dialog = useRef<HTMLDialogElement>(null);
  const [launchDirectory, setLaunchDirectory] = useState("");
  const desktop = (
    window as unknown as {
      electronAPI: {
        sessionLaunchDirectory(): Promise<string>;
        chooseSessionDirectory(): Promise<string | null>;
      };
    }
  ).electronAPI;
  const [revision, refresh] = useState(0);
  async function open() {
    setSettings(false);
    setLaunchDirectory(await desktop.sessionLaunchDirectory());
    dialog.current?.showModal();
  }
  function close(created: boolean) {
    dialog.current?.close();
    setLaunchDirectory("");
    if (created) refresh((n) => n + 1);
  }
  if (!shell) return null;
  const { tabs: stage } = shell;
  const active = stage.list.find((t) => t.id === stage.activeId);
  const sessions = stage.topLevel.filter((tab) => tab.type === "orca_terminal");
  function show(session: Session, title: string) {
    setSettings(false);
    const existing = findSession(sessions, session);
    if (existing) {
      stage.setActive(existing.id);
      return;
    }
    tabs.openTab(null, "orca_terminal", {
      label: session.name,
      data: { session, hostTitle: title },
    });
  }
  function deleted(session: Session) {
    const existing = findSession(sessions, session);
    if (existing) void stage.close(existing.id);
  }
  return (
    <div className="agents-workspace h-dvh w-screen bg-background text-foreground">
      <header className="termix-titlebar agents-header bg-sidebar">
        <h2 className="agents-hosts-heading flex items-center border-r text-lg font-semibold">
          Termix4Agents
        </h2>
        {!settings && sessions.length > 0 && (
          <nav
            aria-label="Terminal sessions"
            onMouseDown={(event) => {
              if (event.button === 0) event.preventDefault();
            }}
            className="agents-tabs flex min-w-0 overflow-x-auto"
          >
            {sessions.map((tab) => {
              const current = tab.id === active?.id;
              const session = sessionOf(tab);
              const label = session?.name || tab.label || "Terminal";
              const host = String(tab.data?.hostTitle ?? "This computer");
              const title = session?.host ? label + " · " + host : label;
              return (
                <div
                  key={tab.id}
                  className={
                    "flex shrink-0 items-center border-r border-t-2 text-sm " +
                    (current
                      ? "border-t-primary bg-background text-foreground font-semibold"
                      : "border-t-transparent text-muted-foreground hover:bg-muted")
                  }
                >
                  <button
                    ref={current ? selected : undefined}
                    aria-current={current ? "page" : undefined}
                    className="max-w-64 truncate pl-4 pr-2 py-2 text-left"
                    aria-label={title}
                    title={title}
                    onClick={() => stage.setActive(tab.id)}
                  >
                    <Activity working={working.has(tab.id)} />
                    {waiting.has(tab.id) && <NeedsInput />}
                    {title}
                  </button>
                  <button
                    className="mr-1 rounded p-1 hover:bg-accent hover:text-foreground"
                    aria-label={"Close " + title}
                    title="Detach session"
                    onClick={() => void stage.close(tab.id)}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </nav>
        )}
        {/* Electron draws its native controls over this end of the row. */}
        <div className="agents-window-controls" aria-hidden="true" />
      </header>
      <aside className="flex min-h-0 flex-col border-r">
        <div className="min-h-0 flex-1 overflow-auto">
          {Hosts ? (
            <Hosts
              indicators={sessions.flatMap((tab) => {
                const session = sessionOf(tab);
                if (!session || (!working.has(tab.id) && !waiting.has(tab.id)))
                  return [];
                const { host, scope, target } = session;
                return [
                  {
                    host,
                    scope,
                    target,
                    working: working.has(tab.id),
                    needsInput: waiting.has(tab.id),
                  },
                ];
              })}
              hideHeading
              onNew={open}
              revision={revision}
              onSession={show}
              onDelete={deleted}
              activeSession={
                active?.type === "orca_terminal" ? sessionOf(active) : undefined
              }
            />
          ) : (
            "Loading hosts…"
          )}
        </div>
        <ProfileButton
          profile={profile}
          open={settings}
          onClick={() => setSettings(true)}
        />
      </aside>
      <main className="relative flex flex-col flex-1 min-w-0">
        <div
          inert={settings}
          className="relative flex flex-col flex-1 min-h-0"
          style={{ visibility: settings ? "hidden" : "visible" }}
        >
          <SurfaceScope kind="tab">
            <ShellConfirmCapture />
            <TabStage />
          </SurfaceScope>
          {!sessions.length && (
            <div className="absolute inset-0 grid place-items-center overflow-auto bg-background p-6 text-sm text-muted-foreground">
              Choose a session from the sidebar
            </div>
          )}
        </div>
        {settings && profile && <UserSettings profile={profile} back={back} />}
      </main>
      <Reminders
        tabs={sessions}
        current={settings ? undefined : active?.id}
        onAttend={(id) => {
          setSettings(false);
          stage.setActive(id);
          requestAnimationFrame(() =>
            window.dispatchEvent(
              new CustomEvent("orca-attend", { detail: id }),
            ),
          );
        }}
      />
      <dialog
        ref={dialog}
        aria-label="New session"
        onCancel={() => setLaunchDirectory("")}
        className="m-auto max-h-[90vh] w-[480px] max-w-[90vw] overflow-auto rounded-xl border bg-background text-foreground shadow-xl backdrop:bg-black/60"
      >
        {launchDirectory && NewSession && (
          <NewSession
            onClose={close}
            launchDirectory={launchDirectory}
            chooseDirectory={desktop.chooseSessionDirectory}
          />
        )}
      </dialog>
    </div>
  );
}
