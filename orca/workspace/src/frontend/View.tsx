import { currentFont, fontFamily } from "../../../terminal-font";
import { useEffect, useRef, useState } from "react";
import { invokeAction, usePluginApi } from "@termix-ssh/plugin-sdk/frontend";
import {
  clipboardShortcut,
  installTerminalSelection,
  runClipboardAction,
  writeTerminalOutput,
  type Action,
} from "./clipboard";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  pluginWsUrl,
} from "@termix-ssh/plugin-sdk/ui";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { watchQuestions } from "./questions";
import { installLinks } from "./links";
import "@xterm/xterm/css/xterm.css";
import type { Session } from "../backend/sessions";

// Adapted from Termix SSH Terminal's LocalTerminal and GuestShareTerminal.
// The socket belongs to this plugin so it can run an exact PTY exec.
export function View({
  session,
  tabId,
  visible,
}: {
  session: Session;
  tabId?: string;
  visible: boolean;
}) {
  const api = usePluginApi();
  const mount = useRef<HTMLDivElement>(null);
  const [notice, report] = useState("");
  const [retry, reconnect] = useState(0);
  const live = useRef<Terminal | null>(null);
  const retryingLocal = useRef(false);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    selected: string;
  } | null>(null);
  const [clipboardError, setClipboardError] = useState("");
  function clipboard(action: Action, selection?: string) {
    const term = live.current;
    if (!term) return;
    setClipboardError("");
    void runClipboardAction(
      term,
      action,
      () => active.current && live.current === term,
      selection,
    ).catch((error) => {
      if (live.current === term)
        setClipboardError(
          error?.message === "Clipboard contains no text"
            ? error.message
            : action === "copy"
              ? "Couldn’t copy selected text"
              : "Couldn’t read clipboard text",
        );
    });
  }
  const { host, scope, target } = session;
  const active = useRef(visible);
  const refreshSize = useRef<(() => void) | null>(null);
  useEffect(() => {
    active.current = visible;
    if (!visible) {
      setMenu(null);
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (tabId)
        window.dispatchEvent(new CustomEvent("orca-attend", { detail: tabId }));
      live.current?.focus();
      refreshSize.current?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  useEffect(() => {
    const node = mount.current!;
    const term = new Terminal({
      cursorBlink: true,
      macOptionClickForcesSelection: true,
      fontSize: currentFont().size,
      fontFamily: fontFamily(currentFont().family),
      theme: { background: "#101215" },
    });
    live.current = term;
    setMenu(null);
    setClipboardError("");
    term.attachCustomKeyEventHandler((event) => {
      const action = clipboardShortcut(
        event,
        navigator.platform,
        term.hasSelection(),
      );
      if (!action) return true;
      event.preventDefault();
      if (event.type === "keydown" && !event.repeat) clipboard(action);
      return false;
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    installLinks(term, node, () => active.current && live.current === term);
    term.open(node);
    const stopWatching = tabId
      ? watchQuestions(term, tabId, (flag, value) => {
          // A sandboxed terminal and the shell layout have separate windows.
          if (window.parent !== window)
            void invokeAction(
              "orca-layout.sessionFlag",
              tabId,
              flag,
              value,
            ).catch(() => {});
        })
      : undefined;
    const removeSelection = installTerminalSelection(term, node);
    function fitTerminal() {
      if (!node.clientWidth || !node.clientHeight) return false;
      const dims = fit.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows))
        return false;
      const cols = Math.min(500, dims.cols);
      const rows = Math.max(2, Math.min(300, dims.rows));
      if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
      return true;
    }
    fitTerminal();
    if (active.current) term.focus();
    let socket: WebSocket | undefined,
      disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function resume() {
      if (disposed) return;
      try {
        const { data } = await api.get<{ result: Session[]; error?: string }>(
          "/sessions/" + host,
        );
        if (disposed) return;
        if (data.error) throw Error(data.error);
        if (
          data.result.some(
            (s) => s.host === host && s.scope === scope && s.target === target,
          )
        ) {
          reconnect((n) => n + 1);
        } else
          report("Session changed or ended. Select a session in the sidebar.");
      } catch (error) {
        if (disposed) return;
        report(String(error));
        if (/offline|connection failed|network/i.test(String(error)))
          timer = setTimeout(resume, 10000);
      }
    }
    const send = (msg: unknown) => {
      if (socket?.readyState === 1) socket.send(JSON.stringify(msg));
    };
    term.onData((data) => {
      // Keep large bracketed pastes within the input frame limit.
      for (let start = 0; start < data.length;) {
        let end = Math.min(start + 16384, data.length);
        if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
        send({ type: "input", data: data.slice(start, end) });
        start = end;
      }
    });
    // A resize while connecting cannot reach the PTY. Fit again when the
    // tab is shown and resend even if xterm already has the right dimensions.
    let frame = 0;
    let lastSize = "";
    function scheduleFit() {
      if (disposed || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!active.current || !fitTerminal()) return;
        if (socket?.readyState !== 1) return;
        const { cols, rows } = term;
        const size = cols + "x" + rows;
        if (lastSize === size) return;
        send({ type: "resize", cols, rows });
        lastSize = size;
      });
    }
    function syncSize() {
      lastSize = "";
      scheduleFit();
    }
    // A restored iframe can become active before xterm has cell metrics.
    // Give layout one delayed retry, even if its outer bounds never change.
    let retryFit: ReturnType<typeof setTimeout> | undefined;
    function refreshTerminal() {
      syncSize();
      clearTimeout(retryFit);
      retryFit = setTimeout(() => {
        if (disposed || !active.current) return;
        syncSize();
        term.refresh(0, term.rows - 1);
      }, 350);
    }
    refreshSize.current = refreshTerminal;
    node.addEventListener("pointerdown", syncSize);
    node.addEventListener("focusin", syncSize);
    const observer = new ResizeObserver(scheduleFit);
    observer.observe(node);
    // xterm measures its cells only after a hidden screen becomes visible.
    const screen = term.element?.querySelector(".xterm-screen");
    if (screen) observer.observe(screen);
    window.addEventListener("focus", syncSize);
    document.addEventListener("visibilitychange", syncSize);
    function updateFont() {
      const font = currentFont();
      term.options.fontFamily = fontFamily(font.family);
      term.options.fontSize = font.size;
      scheduleFit();
    }
    const fontObserver = new MutationObserver(updateFont);
    fontObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    report("");
    const query = new URLSearchParams({
      session: JSON.stringify({ host, scope, target }),
      cols: String(term.cols),
      rows: String(term.rows),
    });
    void pluginWsUrl("orca-workspace", "/attach?" + query, { origin: "local" })
      .then((url) => {
        if (disposed) return;
        if (!url) throw Error("Desktop unavailable");
        socket = new WebSocket(url.url, url.protocols);
        socket.onopen = refreshTerminal;
        // A remote PTY can finish attaching after the WebSocket opens.
        let firstOutput = true;
        socket.onmessage = (e) => {
          if (firstOutput) {
            firstOutput = false;
            refreshTerminal();
          }
          retryingLocal.current = false;
          writeTerminalOutput(term, e.data);
        };
        socket.onclose = (e) => {
          stopWatching?.();
          if (disposed) return;
          // Check the host before reconnecting. A failed local attach with no
          // terminal output must not keep spawning new clients.
          if (e.code !== 1008 && (host !== 0 || !retryingLocal.current)) {
            if (host === 0) retryingLocal.current = true;
            report("Checking session…");
            timer = setTimeout(resume, 2500);
            return;
          }
          report(e.reason || "Detached. Select Reconnect to try again.");
        };
      })
      .catch(() => {
        if (!disposed) report("Desktop connection failed");
      });
    return () => {
      disposed = true;
      clearTimeout(timer);
      refreshSize.current = null;
      clearTimeout(retryFit);
      node.removeEventListener("pointerdown", syncSize);
      node.removeEventListener("focusin", syncSize);
      cancelAnimationFrame(frame);
      window.removeEventListener("focus", syncSize);
      document.removeEventListener("visibilitychange", syncSize);
      observer.disconnect();
      fontObserver.disconnect();
      send({ type: "detach" });
      socket?.close();
      stopWatching?.();
      removeSelection();
      term.dispose();
      node.removeAttribute("title");
      live.current = null;
    };
  }, [host, scope, target, retry, tabId]);
  return (
    <div className="flex h-full min-w-0 flex-col bg-[#101215] p-2">
      {(notice || clipboardError) && (
        <div className="flex items-center gap-3 px-3 py-2 text-sm">
          {clipboardError && <span role="status">{clipboardError}</span>}
          {notice && (
            <>
              <span role="status">{notice}</span>
              <button
                onClick={() => {
                  retryingLocal.current = false;
                  reconnect(retry + 1);
                }}
              >
                Reconnect
              </button>
            </>
          )}
        </div>
      )}
      <div
        className="min-h-0 min-w-0 flex-1"
        ref={mount}
        onContextMenuCapture={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenu({
            x: event.clientX,
            y: event.clientY,
            selected: live.current?.getSelection() ?? "",
          });
        }}
      />
      {menu && (
        <DropdownMenu
          open
          modal={false}
          onOpenChange={(open) => {
            if (!open) setMenu(null);
          }}
        >
          <DropdownMenuTrigger
            aria-label="Terminal clipboard"
            tabIndex={-1}
            style={{
              position: "fixed",
              left: menu.x,
              top: menu.y,
              width: 0,
              height: 0,
              pointerEvents: "none",
            }}
          />
          <DropdownMenuContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              live.current?.focus();
            }}
          >
            <DropdownMenuItem
              disabled={!menu.selected}
              onSelect={() => clipboard("copy", menu.selected)}
            >
              Copy
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => clipboard("paste")}>
              Paste
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
