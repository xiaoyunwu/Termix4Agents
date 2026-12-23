import type { Terminal } from "@xterm/xterm";

// Match the live Codex menu, never a question in scrollback or a partial PTY frame.
export function hasCodexQuestion(lines: string[]) {
  const text = lines.join("\n").trimEnd();
  const footer = text
    .split("\n")
    .slice(-3)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!/^\s*›\s*\d+\.\s+\S/mu.test(text)) return false;
  if (/enter to submit (?:answer|all)\b(?:.*interrupt)?$/i.test(footer))
    return /^\s*Question \d+\/\d+\b/im.test(text);
  return (
    /Press enter to confirm or esc to (?:cancel|go back)$/i.test(footer) &&
    /(?:Would you like to|Implement this plan\?|Submit with unanswered questions\?|tell Codex what to do differently)/i.test(
      text,
    )
  );
}

// The question footer can also say "esc to interrupt". Require the timed
// progress row so a question alone never counts as work.
export function hasCodexProgress(lines: string[]) {
  return lines.some((line) =>
    /\(\d+[hms][^()]*[•·]\s*esc to interrupt\)/i.test(line),
  );
}

export function watchQuestions(term: Terminal, tabId: string) {
  let waiting = false;
  let working = false;
  function progress(next: boolean) {
    if (working === next) return;
    working = next;
    window.dispatchEvent(
      new CustomEvent("orca-working", { detail: { tabId, working } }),
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  function publish(next: boolean) {
    if (next === waiting) return;
    waiting = next;
    window.dispatchEvent(
      new CustomEvent("orca-question", { detail: { tabId, waiting } }),
    );
  }
  const subscription = term.onWriteParsed(() => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      const screen = term.buffer.active;
      const lines: string[] = [];
      for (let row = Math.max(0, term.rows - 48); row < term.rows; row++)
        lines.push(
          screen.getLine(screen.baseY + row)?.translateToString(true) ?? "",
        );
      progress(hasCodexProgress(lines));
      publish(hasCodexQuestion(lines));
    }, 350);
  });
  function attend(event: Event) {
    if ((event as CustomEvent).detail !== tabId || !waiting) return;
    term.scrollToBottom();
    term.focus();
  }
  window.addEventListener("orca-attend", attend);
  return () => {
    clearTimeout(timer);
    subscription.dispose();
    window.removeEventListener("orca-attend", attend);
    progress(false);
    publish(false);
  };
}
