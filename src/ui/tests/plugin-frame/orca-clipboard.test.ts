import { afterEach, describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import {
  clipboardShortcut,
  runClipboardAction,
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
