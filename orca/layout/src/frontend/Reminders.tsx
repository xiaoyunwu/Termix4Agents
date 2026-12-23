import type { ShellTabState } from "@termix-ssh/plugin-sdk/frontend";
import { useEffect, useState } from "react";

type Desktop = {
  questionNotice?(id: string, title: string | null): void;
  onAttendQuestion?(callback: (id: string) => void): () => void;
};

function Reminder({
  title,
  attend,
  dismiss,
}: {
  title: string;
  attend: () => void;
  dismiss: () => void;
}) {
  const desktop = (window as unknown as { electronAPI?: Desktop }).electronAPI;
  const [id] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const off = desktop?.onAttendQuestion?.((selected) => {
      if (selected === id) attend();
    });
    return () => off?.();
  }, [desktop, id, attend]);
  useEffect(() => {
    desktop?.questionNotice?.(id, title.slice(0, 160));
    return () => desktop?.questionNotice?.(id, null);
  }, [desktop, id, title]);
  return (
    <section
      role="status"
      className="rounded-xl border bg-background p-4 text-sm shadow-xl"
    >
      <strong>Session needs your input</strong>
      <p className="my-2 truncate" title={title}>
        {title}
      </p>
      <div className="flex justify-end gap-2">
        <button className="rounded px-3 py-1 hover:bg-muted" onClick={dismiss}>
          Dismiss
        </button>
        <button
          className="rounded bg-primary px-3 py-1 text-primary-foreground"
          onClick={attend}
        >
          Attend
        </button>
      </div>
    </section>
  );
}

export function Reminders({
  tabs,
  current,
  onAttend,
}: {
  tabs: ShellTabState[];
  current?: string;
  onAttend: (id: string) => void;
}) {
  const [waiting, setWaiting] = useState<string[]>([]);
  const [focused, setFocused] = useState(() => document.hasFocus());
  function dismiss(id: string) {
    setWaiting((old) => old.filter((key) => key !== id));
  }
  useEffect(() => {
    function change(event: Event) {
      const { tabId, waiting } = (event as CustomEvent).detail;
      if (waiting)
        setWaiting((old) => (old.includes(tabId) ? old : [...old, tabId]));
      else dismiss(tabId);
    }
    const focus = () => setFocused(true);
    const blur = () => setFocused(false);
    window.addEventListener("orca-question", change);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("orca-question", change);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    };
  }, []);
  if (!waiting.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 grid max-h-[75vh] w-80 gap-2 overflow-auto">
      {waiting.map((id) => {
        const tab = tabs.find((t) => t.id === id);
        if (!tab || (focused && current === id)) return null;
        const session = tab.data?.session as { name: string };
        const title =
          session.name + " · " + String(tab.data?.hostTitle ?? "This computer");
        return (
          <Reminder
            key={id}
            title={title}
            dismiss={() => dismiss(id)}
            attend={() => {
              dismiss(id);
              onAttend(id);
            }}
          />
        );
      })}
    </div>
  );
}
