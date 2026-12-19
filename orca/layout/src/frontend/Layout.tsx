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

export function Layout() {
  const shell = useShell();
  const tabs = useTabs();
  const profile = useProfile();
  const [settings, setSettings] = useState(false);
  function back() {
    setSettings(false);
    requestAnimationFrame(() => selected.current?.focus());
  }
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [shell?.tabs.activeId]);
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
    <div className="flex h-dvh w-screen bg-background text-foreground">
      <aside className="flex w-64 flex-col border-r">
        <div className="min-h-0 flex-1 overflow-auto">
          {Hosts ? (
            <Hosts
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
          {sessions.length > 0 && (
            <nav
              aria-label="Terminal sessions"
              onMouseDown={(event) => {
                if (event.button === 0) event.preventDefault();
              }}
              className="flex shrink-0 overflow-x-auto bg-muted/40 border-b"
            >
              {sessions.map((tab) => {
                const current = tab.id === active?.id;
                const session = sessionOf(tab);
                const label = session?.name ?? tab.label;
                const host = String(tab.data?.hostTitle ?? "This computer");
                const title = session?.host ? label + " · " + host : label;
                return (
                  <div
                    key={tab.id}
                    className={
                      "flex shrink-0 items-center border-r border-t-2 text-sm " +
                      (current
                        ? "border-t-primary bg-background text-foreground"
                        : "border-t-transparent text-muted-foreground hover:bg-muted")
                    }
                  >
                    <button
                      ref={current ? selected : undefined}
                      aria-current={current ? "page" : undefined}
                      className="max-w-64 truncate pl-4 pr-2 py-2 text-left"
                      title={title}
                      onClick={() => stage.setActive(tab.id)}
                    >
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
          <SurfaceScope kind="tab">
            <ShellConfirmCapture />
            <TabStage />
          </SurfaceScope>
          {!sessions.length && (
            <div className="absolute inset-0 overflow-auto bg-background p-6">
              Choose a session from Hosts
            </div>
          )}
        </div>
        {settings && profile && <UserSettings profile={profile} back={back} />}
      </main>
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
