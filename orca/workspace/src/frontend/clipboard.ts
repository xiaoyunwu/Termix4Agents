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
    // Leave Ctrl+C and Ctrl+V to the shell on Unix. Windows Terminal
    // also sends Ctrl+C to the foreground process without a selection.
    if (
      !shiftKey &&
      (!platform.startsWith("Win") || (key === "c" && !selected))
    )
      return;
  }
  if (key === "c") return "copy";
  if (key === "v") return "paste";
}

export async function runClipboardAction(
  term: Terminal,
  action: Action,
  current: () => boolean,
) {
  if (action === "copy") {
    const text = term.getSelection();
    if (text) await navigator.clipboard.writeText(text);
  } else {
    const text = await navigator.clipboard.readText();
    // The view can switch to another account while the clipboard is read.
    if (text && current()) term.paste(text);
  }
}
