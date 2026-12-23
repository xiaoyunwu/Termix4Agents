import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import type { ShellTabState } from "@termix-ssh/plugin-sdk/frontend";
import {
  hasCodexQuestion,
  hasCodexProgress,
  watchQuestions,
} from "../../../../orca/workspace/src/frontend/questions";
import { Reminders } from "../../../../orca/layout/src/frontend/Reminders";

const question = [
  "Question 1/2 (2 unanswered)",
  "Which directory?",
  "  1. Project root",
  "› 2. Home",
  "tab to add notes | enter to submit answer",
  "←/→ to navigate questions | esc to interrupt",
];
it("detects work independently of a pending choice", () => {
  const both = ["• Working (1m 5s • esc to interrupt)", ...question];
  expect(hasCodexProgress(question)).toBe(false);
  expect(hasCodexProgress(both)).toBe(true);
  expect(hasCodexQuestion(both)).toBe(true);
});
it("requires an active Codex menu with its footer", () => {
  expect(hasCodexQuestion(question)).toBe(true);
  expect(hasCodexQuestion([...question, "Working…"])).toBe(false);
  expect(hasCodexQuestion(question.slice(0, 4))).toBe(false);
  expect(
    hasCodexQuestion(["› 1. Item", "Press enter to confirm or esc to cancel"]),
  ).toBe(false);
  expect(
    hasCodexQuestion([
      "Implement this plan?",
      "› 1. Yes",
      "  2. No",
      "Press enter to confirm or esc to go back",
    ]),
  ).toBe(true);
  expect(
    hasCodexQuestion([
      "Would you like to run the following command?",
      "› 1. Yes, proceed (y)",
      "  2. No",
      "Press enter to confirm or esc to cancel",
    ]),
  ).toBe(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it.each(["popup", "desktop", "answered", "dismiss", "detach"])(
  "handles a live question via %s",
  (mode) => {
    vi.useFakeTimers();
    let native!: (id: string) => void;
    const notice = vi.fn();
    vi.stubGlobal("electronAPI", {
      questionNotice: notice,
      onAttendQuestion: (fn: typeof native) => {
        native = fn;
      },
    });
    const tabs = ["local", "remote"].map((id) => ({
      id,
      data: { session: { name: "Build" }, hostTitle: id },
    })) as ShellTabState[];
    const onAttend = vi.fn((id: string) =>
      window.dispatchEvent(new CustomEvent("orca-attend", { detail: id })),
    );
    render(<Reminders tabs={tabs} current="local" onAttend={onAttend} />);
    let parsed!: () => void;
    let lines = question;
    const term = {
      onWriteParsed(fn: () => void) {
        parsed = fn;
        return { dispose: vi.fn() };
      },
      rows: 10,
      buffer: {
        active: {
          baseY: 100,
          getLine: (y: number) => ({
            translateToString: () => lines[y - 100] ?? "",
          }),
        },
      },
      focus: vi.fn(),
      scrollToBottom: vi.fn(),
    };
    const stop = watchQuestions(term as unknown as Terminal, "remote");
    function refresh() {
      act(() => {
        parsed();
        vi.advanceTimersByTime(400);
      });
    }
    refresh();
    refresh();
    expect(notice).toHaveBeenCalledTimes(1);
    const id = notice.mock.calls[0][0];
    expect(notice).toHaveBeenCalledWith(id, "Build · remote");
    if (mode === "answered") {
      lines = ["Working…"];
      refresh();
    }
    if (mode === "detach") act(stop);
    if (mode === "desktop") act(() => native(id));
    if (mode === "popup" || mode === "dismiss")
      fireEvent.click(
        screen.getByText(mode === "popup" ? "Attend" : "Dismiss"),
      );
    if (mode === "popup" || mode === "desktop") {
      expect(onAttend).toHaveBeenCalledWith("remote");
      expect(term.scrollToBottom).toHaveBeenCalledOnce();
      expect(term.focus).toHaveBeenCalledOnce();
    } else expect(onAttend).not.toHaveBeenCalled();
    expect(screen.queryByText("Attend")).toBeNull();
    expect(notice).toHaveBeenLastCalledWith(id, null);
    if (mode !== "detach") act(stop);
  },
);
