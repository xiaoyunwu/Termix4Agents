import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import type { ShellTabState } from "@termix-ssh/plugin-sdk/frontend";
import {
  claudeStatus,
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

it("distinguishes Claude Code progress, completed turns and approval prompts", () => {
  const approval = [
    "Do you want to proceed?",
    "❯ 1. Yes",
    "  2. No",
    "Esc to cancel · Tab to amend",
  ];
  expect(claudeStatus(approval)).toEqual({ working: false, waiting: true });
  for (const frame of "·✢✳✶✻✽*") {
    expect(
      claudeStatus([frame + " Thinking… (32s · ↓ 250 tokens)", ...approval]),
    ).toEqual({ working: true, waiting: true });
  }
  expect(
    claudeStatus(["✻ Worked for 51s · 7:03 PM", "❯ ", "? for shortcuts"]),
  ).toEqual({ working: false, waiting: false });
  expect(claudeStatus(["❯", "  esc to interrupt"])).toEqual({
    working: true,
    waiting: false,
  });
});
it("clears a Claude Code choice when its menu closes", () => {
  const menu = [
    "Which directory?",
    "❯ 1. Root",
    "  2. Home",
    "Enter to select · ↑/↓ to navigate · Esc to cancel",
  ];
  expect(claudeStatus(menu)).toEqual({ working: false, waiting: true });
  expect(claudeStatus([...menu, "❯ "]).waiting).toBe(false);
  expect(claudeStatus(question)).toEqual({ working: false, waiting: false });
});

it("flags a queued Codex question before its menu opens", () => {
  const queue = [
    "• Queued follow-up inputs",
    "  ? 1 question",
    "    shift+← to answer",
  ];
  const live = [
    "• Working (13s • esc to interrupt)",
    ...queue,
    "",
    "› ",
    "",
    "  context left",
  ];
  expect(hasCodexQuestion(live)).toBe(true);
  expect(hasCodexProgress(live)).toBe(true);
  expect(hasCodexQuestion([queue[0], "  ? 2 questions", queue[2]])).toBe(true);
  expect(hasCodexQuestion(queue.slice(0, 2))).toBe(false);
  expect(
    hasCodexQuestion([
      "• Queued follow-up inputs",
      "  edit last queued message",
    ]),
  ).toBe(false);
  expect(hasCodexQuestion(queue.map((line) => "  " + line))).toBe(false);
  expect(hasCodexQuestion([...queue, ...Array(24).fill("later output")])).toBe(
    false,
  );
});

it("recognizes differently worded Claude questions only at the live composer", () => {
  const composer = ["──────────", "❯ ", "──────────", "  ⏵⏵ auto mode on"];
  const reply = [
    "● Here is the plan.",
    "  Do you approve P1–P7, with P4 as written and P7 limited to completed",
    "  build workflows, so I can change the production code?",
    "",
    "✻ Brewed for 4m 44s · done 5:40 AM",
  ];
  expect(claudeStatus([...reply, ...composer]).waiting).toBe(true);
  expect(
    claudeStatus(["● Which environment should I use?", ...composer]).waiting,
  ).toBe(true);
  expect(
    claudeStatus([...reply, "❯ I approve", "● Approved.", ...composer]).waiting,
  ).toBe(false);
  expect(claudeStatus(["● Why?", "  Here is why.", ...composer]).waiting).toBe(
    false,
  );
  expect(claudeStatus(["❯ What happened?", ...composer]).waiting).toBe(false);
  expect(
    claudeStatus(["● Read a file", "⎿  Continue?", ...composer]).waiting,
  ).toBe(false);
});

it.each(["•", "_"])(
  "recognizes inline questions and progress over tmux (%s)",
  (bullet) => {
    const progress =
      bullet +
      " Working (6m 16s " +
      bullet +
      " esc to interrupt) · 1 background terminal running";
    const choices = [
      "? May I publish the change?",
      "  Only one service needs it.",
      "",
      "  " + bullet + " Push to dev",
      "  " + bullet + " Keep local",
    ];
    expect(hasCodexProgress([progress])).toBe(true);
    expect(hasCodexQuestion([progress, ...choices])).toBe(true);
    expect(
      hasCodexQuestion([...choices, progress, "› Ask Codex to do anything"]),
    ).toBe(true);
    expect(hasCodexQuestion([...choices, "› push to dev", progress])).toBe(
      false,
    );
    expect(hasCodexQuestion([...choices, "_ push to dev"])).toBe(false);
    expect(hasCodexQuestion(choices.slice(1))).toBe(false);
  },
);
