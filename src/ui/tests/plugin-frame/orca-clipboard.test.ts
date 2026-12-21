import { afterEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import {
  clipboardShortcut,
  installTerminalSelection,
  runClipboardAction,
  writeTerminalOutput,
} from "../../../../orca/workspace/src/frontend/clipboard";

describe("terminal clipboard", () => {
  const ctrl = { ctrlKey: true };
  const ctrlShift = { ...ctrl, shiftKey: true };
  const cmd = { metaKey: true };
  it.each([
    ["Linux", "C", ctrlShift, true, "copy"],
    ["Linux", "V", ctrlShift, false, "paste"],
    ["Linux", "c", ctrl, true, "copy"],
    ["Linux", "c", ctrl, false, undefined],
    ["Linux", "v", ctrl, false, "paste"],
    ["Linux", "Insert", ctrl, true, "copy"],
    ["Linux", "Insert", { shiftKey: true }, false, "paste"],
    ["Linux", "v", { ...ctrlShift, altKey: true }, false, undefined],
    ["MacIntel", "c", cmd, true, "copy"],
    ["MacIntel", "v", cmd, false, "paste"],
    ["MacIntel", "c", ctrl, true, undefined],
    ["Win32", "c", ctrl, true, "copy"],
    ["Win32", "c", ctrl, false, undefined],
    ["Win32", "v", ctrl, false, "paste"],
    ["Win32", "V", ctrlShift, false, "paste"],
  ] as const)(
    "%s %s %o with selection %s",
    (platform, key, modifiers, selected, action) => {
      const event = new KeyboardEvent("keydown", { key, ...modifiers });
      expect(clipboardShortcut(event, platform, selected)).toBe(action);
    },
  );

  afterEach(() => vi.unstubAllGlobals());

  it.each(["Linux", "MacIntel"])(
    "reserves drags for text selection in mouse mode on %s",
    (platform) => {
      vi.stubGlobal("navigator", { platform });
      const node = document.createElement("div");
      const screen = document.createElement("div");
      screen.className = "xterm-screen";
      node.append(screen);
      document.body.append(node);
      const term = {
        modes: { mouseTrackingMode: "drag" },
        focus: vi.fn(),
        hasSelection: () => true,
      } as unknown as Terminal;
      const remove = installTerminalSelection(term, node);
      const down = vi.fn();
      screen.addEventListener("mousedown", down);
      const press = () =>
        screen.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, detail: 1, buttons: 1 }),
        );
      try {
        press();
        expect(down).not.toHaveBeenCalled();
        screen.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 15,
            buttons: 1,
          }),
        );
        document.dispatchEvent(new MouseEvent("mouseup"));
        expect(down).toHaveBeenCalledTimes(1);
        expect(down.mock.calls[0][0].shiftKey).toBe(platform === "Linux");
        expect(down.mock.calls[0][0].altKey).toBe(platform === "MacIntel");
        screen.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, button: 2 }),
        );
        expect(down).toHaveBeenCalledTimes(1);
        press();
        document.dispatchEvent(new MouseEvent("mouseup"));
        expect(down).toHaveBeenCalledTimes(2);
        expect(down.mock.calls[1][0].shiftKey).toBe(false);
        expect(down.mock.calls[1][0].altKey).toBe(false);
      } finally {
        remove();
        node.remove();
      }
    },
  );

  it.each([false, true])(
    "keeps right-click out of tmux with selection=%s",
    (selected) => {
      const node = document.createElement("div");
      const term = {
        hasSelection: () => selected,
        modes: { mouseTrackingMode: "any" },
      } as unknown as Terminal;
      const remove = installTerminalSelection(term, node);
      const toPty = vi.fn();
      const menu = vi.fn();
      node.addEventListener("mousedown", toPty);
      node.addEventListener("contextmenu", menu);
      const screen = document.createElement("div");
      node.append(screen);
      const press = new MouseEvent("mousedown", {
        bubbles: true,
        button: 2,
        cancelable: true,
      });
      screen.dispatchEvent(press);
      screen.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, button: 2 }),
      );
      expect(press.defaultPrevented).toBe(true);
      expect(toPty).not.toHaveBeenCalled();
      expect(menu).toHaveBeenCalledTimes(1);
      remove();
    },
  );

  it("keeps mouse tracking from clearing a completed selection on hover", () => {
    const node = document.createElement("div");
    const screen = document.createElement("div");
    node.append(screen);
    const hover = vi.fn();
    screen.addEventListener("mousemove", hover);
    const selected = vi.fn().mockReturnValue(true);
    const term = {
      modes: { mouseTrackingMode: "any" },
      hasSelection: selected,
    } as unknown as Terminal;
    const remove = installTerminalSelection(term, node);
    screen.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(hover).not.toHaveBeenCalled();
    selected.mockReturnValue(false);
    screen.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    expect(hover).toHaveBeenCalledTimes(1);
    remove();
  });

  it.each(["Hello", "other"])(
    "restores a selection only over identical output after a redraw (%s)",
    (after) => {
      const term = {
        modes: { mouseTrackingMode: "any" },
        cols: 80,
        buffer: { active: { length: 24 } },
        getSelectionPosition: () => ({
          start: { x: 78, y: 4 },
          end: { x: 3, y: 5 },
        }),
        getSelection: vi
          .fn()
          .mockReturnValueOnce("Hello")
          .mockReturnValue(after),
        hasSelection: () => false,
        clearSelection: vi.fn(),
        select: vi.fn(),
        write: (_data: string, parsed: () => void) => parsed(),
      } as unknown as Terminal;
      writeTerminalOutput(term, "\x1b[?1003h");
      expect(term.select).toHaveBeenCalledWith(78, 4, 5);
      expect(term.clearSelection).toHaveBeenCalledTimes(
        after === "Hello" ? 0 : 1,
      );
    },
  );

  it("reports an empty system clipboard instead of silently pasting nothing", async () => {
    vi.stubGlobal("navigator", { clipboard: { readText: async () => "" } });
    const term = { paste: vi.fn() } as unknown as Terminal;
    await expect(runClipboardAction(term, "paste", () => true)).rejects.toThrow(
      "Clipboard contains no text",
    );
    expect(term.paste).not.toHaveBeenCalled();
  });

  it("copies the selected text even if opening the context menu changes focus", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const term = { getSelection: () => "" } as unknown as Terminal;
    await runClipboardAction(term, "copy", () => true, "terminal output");
    expect(writeText).toHaveBeenCalledWith("terminal output");
  });

  it("copies only the selection and sends paste through xterm only to the original session", async () => {
    const writeText = vi.fn();
    const readText = vi.fn().mockResolvedValue("first\nsecond");
    vi.stubGlobal("navigator", { clipboard: { writeText, readText } });
    const paste = vi.fn();
    const getSelection = vi
      .fn()
      .mockReturnValueOnce("")
      .mockReturnValue("selected");
    const term = { getSelection, paste } as unknown as Terminal;
    await runClipboardAction(term, "copy", () => true);
    expect(writeText).not.toHaveBeenCalled();
    await runClipboardAction(term, "copy", () => true);
    expect(writeText).toHaveBeenCalledWith("selected");
    await runClipboardAction(term, "paste", () => false);
    expect(paste).not.toHaveBeenCalled();
    await runClipboardAction(term, "paste", () => true);
    expect(paste).toHaveBeenCalledExactlyOnceWith("first\nsecond");
  });
});
