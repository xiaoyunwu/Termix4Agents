import type { Terminal } from "@xterm/xterm";

export type Action = "copy" | "paste";

export function clipboardShortcut(
  event: KeyboardEvent,
  platform: string,
  selected: boolean,
): Action | undefined {
  if (event.altKey || event.isComposing || event.defaultPrevented) return;
  const { ctrlKey, shiftKey, metaKey } = event;
  const key = event.key.toLowerCase();
  if (/Mac|iPhone|iPad/.test(platform)) {
    if (!metaKey || ctrlKey || shiftKey) return;
  } else {
    if (metaKey) return;
    if (key === "insert" && ctrlKey !== shiftKey)
      return ctrlKey ? "copy" : "paste";
    if (!ctrlKey) return;
    // Preserve the shell interrupt when there is nothing to copy.
    if (!shiftKey && key === "c" && !selected) return;
  }
  if (key === "c") return "copy";
  if (key === "v") return "paste";
}

export async function runClipboardAction(
  term: Terminal,
  action: Action,
  current: () => boolean,
  selection?: string,
) {
  if (action === "copy") {
    const text = selection ?? term.getSelection();
    if (text) await navigator.clipboard.writeText(text);
  } else {
    const text = await navigator.clipboard.readText();
    // The view can switch to another account while the clipboard is read.
    if (!current()) return;
    if (!text) throw new Error("Clipboard contains no text");
    term.paste(text);
  }
}

// Mouse-aware programs normally take over dragging. Wait until the pointer
// moves before choosing between a normal click and xterm's selection gesture.
export function installTerminalSelection(term: Terminal, node: HTMLElement) {
  const doc = node.ownerDocument;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  let pending: MouseEvent | undefined;
  let replaying = false;
  function cancel() {
    pending = undefined;
    doc.removeEventListener("mousemove", move, true);
    doc.removeEventListener("mouseup", up, true);
    doc.defaultView?.removeEventListener("blur", cancel);
  }
  function replay(select: boolean) {
    const event = pending;
    cancel();
    if (!event?.target) return;
    replaying = true;
    try {
      event.target.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
          view: event.view,
          clientX: event.clientX,
          clientY: event.clientY,
          button: 0,
          buttons: 1,
          detail: event.detail,
          shiftKey: select && !mac,
          altKey: select && mac,
        }),
      );
    } finally {
      replaying = false;
    }
  }
  function move(event: MouseEvent) {
    if (!pending) return;
    if (!(event.buttons & 1)) return cancel();
    if (
      Math.abs(event.clientX - pending.clientX) +
        Math.abs(event.clientY - pending.clientY) >=
      3
    )
      replay(true);
  }
  function up(event: MouseEvent) {
    if (event.button === 0) replay(false);
  }
  function down(event: MouseEvent) {
    // The menu owns right-click even without a selection. Otherwise xterm
    // sends a button press to Codex, which tries to paste on the tmux host.
    if (event.button === 2) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (
      replaying ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      term.modes.mouseTrackingMode === "none" ||
      !(event.target instanceof Element) ||
      !event.target.closest(".xterm-screen")
    )
      return;
    cancel();
    event.preventDefault();
    event.stopPropagation();
    term.focus();
    pending = event;
    if (event.detail > 1) return replay(true);
    doc.addEventListener("mousemove", move, true);
    doc.addEventListener("mouseup", up, true);
    doc.defaultView?.addEventListener("blur", cancel);
  }
  function hover(event: MouseEvent) {
    // In all-motion mode xterm treats hover reports as user input, which
    // clears the selection on the way to the Copy menu.
    if (
      !event.buttons &&
      term.modes.mouseTrackingMode === "any" &&
      term.hasSelection()
    )
      event.stopPropagation();
  }
  node.addEventListener("mousemove", hover, true);
  node.addEventListener("mousedown", down, true);
  return () => {
    cancel();
    node.removeEventListener("mousemove", hover, true);
    node.removeEventListener("mousedown", down, true);
  };
}

// Re-enabling mouse tracking during a tmux redraw clears xterm's selection.
// Restore only a completed selection over the same text in the same buffer.
export function writeTerminalOutput(term: Terminal, data: string) {
  const range = term.getSelectionPosition();
  if (!range || term.modes.mouseTrackingMode === "none") {
    term.write(data);
    return;
  }
  const { start, end } = range;
  const cols = term.cols;
  const buffer = term.buffer.active;
  const text = term.getSelection();
  term.write(data, () => {
    if (
      term.hasSelection() ||
      !text ||
      term.cols !== cols ||
      term.buffer.active !== buffer ||
      end.y >= buffer.length
    )
      return;
    term.select(start.x, start.y, (end.y - start.y) * cols + end.x - start.x);
    if (term.getSelection() !== text) term.clearSelection();
  });
}
