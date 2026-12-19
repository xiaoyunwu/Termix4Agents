import { useEffect, useState, type ReactNode } from "react";
import { TitleBar } from "./TitleBar";

type State =
  "checking" | "login" | "waiting" | "approval" | "connected" | "error";
type Bridge = {
  tailscaleStatus(): Promise<State>;
  tailscaleConnect(): Promise<State>;
};

export function TailscaleSignIn({ children }: { children: ReactNode }) {
  const bridge = (window as unknown as { electronAPI: Bridge }).electronAPI;
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (busy || state === "connected" || state === "error" || state === "login")
      return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await bridge.tailscaleStatus();
        if (cancelled) return;
        setState(next);
        if (next === state) timer = setTimeout(poll, 2000);
      } catch {
        if (!cancelled) setState("error");
      }
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [state, busy, bridge]);
  if (state === "connected") return children;
  async function connect() {
    setBusy(true);
    try {
      setState(await bridge.tailscaleConnect());
    } catch {
      setState("error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="fixed inset-0 flex items-center justify-center bg-background text-foreground">
      <TitleBar />
      <section className="flex max-w-sm flex-col items-center gap-5 p-6 text-center">
        <svg width="48" height="48" viewBox="0 0 48 48" aria-hidden="true">
          {Array.from({ length: 9 }, (_, i) => (
            <circle
              key={i}
              cx={8 + 16 * (i % 3)}
              cy={8 + 16 * Math.floor(i / 3)}
              r="6"
              fill="currentColor"
              opacity={[3, 4, 5, 7].includes(i) ? 1 : 0.25}
            />
          ))}
        </svg>
        <button
          className="rounded-md bg-foreground px-5 py-3 text-sm font-medium text-background disabled:opacity-50"
          disabled={busy || state === "checking" || state === "approval"}
          onClick={connect}
        >
          Connect to Tailscale
        </button>
        {state === "approval" && (
          <p role="status" className="text-sm text-muted-foreground">
            Waiting for device approval.
          </p>
        )}
        {state === "error" && !busy && (
          <p role="alert" className="text-sm text-muted-foreground">
            Couldn’t connect to Tailscale.
          </p>
        )}
      </section>
    </main>
  );
}
