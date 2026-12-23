import type { Terminal } from "@xterm/xterm";

// Match the live Codex menu, never a question in scrollback or a partial PTY frame.
export function hasCodexQuestion(lines: string[]) {
  const text = lines.join("\n").trimEnd();
  // Codex can queue a question while work continues. The numbered
  // menu isn't rendered until the user opens it with Shift+Left.
  const bottom = text.split("\n").slice(-20).join("\n");
  if (
    /^• +Queued follow-up inputs *\n +\? +[1-9]\d* +questions? *\n +shift\+(?:←|left) +to answer *$/im.test(
      bottom,
    )
  )
    return true;
  // Inline Codex questions have a leading question mark, prose and
  // unnumbered options. A submitted reply or new turn ends the prompt.
  const start = lines.findLastIndex((line) => /^\?\s+\S/.test(line));
  if (start >= 0) {
    const after = lines
      .slice(start + 1)
      .filter(
        (line) =>
          !/^[›_]\s*(?:Ask Codex to do anything)?\s*$/i.test(line) &&
          !(/^[•_]/.test(line) && hasCodexProgress([line])),
      );
    const first = after.findIndex((line) => /^\s+[•_]\s+\S/.test(line));
    if (
      first >= 0 &&
      after.filter((line) => /^\s+[•_]\s+\S/.test(line)).length >= 2 &&
      !after.some((line) => /^[›?_•]|^\s*\$ /.test(line)) &&
      after.slice(first).every((line) => !line.trim() || /^\s/.test(line))
    )
      return true;
  }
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
    /\(\d+[hms][^()]*[•·_]\s*esc to interrupt\)/i.test(line),
  );
}

// A plain question can end Claude's reply without opening a choice menu.
// Look immediately above its empty composer, skipping the turn summary.
function endsWithQuestion(lines: string[]) {
  const rows = lines.map((line) => line.trim()).filter(Boolean);
  const prompt = rows.lastIndexOf("❯");
  if (
    prompt < 2 ||
    prompt < rows.length - 5 ||
    !/^─{4,}$/.test(rows[prompt - 1])
  )
    return false;
  let end = prompt - 2;
  if (/^[✢✳✶✻✽*·] .*(?:\bfor \d|· done\b)/i.test(rows[end])) end--;
  if (end < 0 || !/[?？][”’"')\]*_\x60]*$/u.test(rows[end])) return false;
  // Exclude a question typed by the user or printed by a tool.
  for (let i = end; i >= 0; i--) {
    if (/^(?:❯|⎿|›|> |─{4})/.test(rows[i])) return false;
    if (rows[i].startsWith("●")) return true;
  }
  // The beginning of a long reply may be above the visible terminal.
  return end === prompt - 3;
}

export function claudeStatus(lines: string[]) {
  const screen = lines.join("\n").trimEnd();
  const bottom = screen.split("\n").slice(-3).join("\n");
  const footer = bottom.replace(/\s+/g, " ").trim();
  const waiting =
    /Esc to cancel(?: · Tab to amend)?$/i.test(footer) &&
    /^\s*❯\s+(?:\d+\.|\[[ x✓]\]|☐|☑|Submit)\s*/mu.test(screen) &&
    (/Enter to (?:select|submit)|to navigate|Tab to amend/i.test(footer) ||
      /(?:Do you want to|Would you like to|Allow )[^\n]*\?/i.test(screen));

  // Claude reuses the spinner glyph in completed turn summaries. Only
  // the live animation has a trailing ellipsis after the verb.
  const lastSpinner = lines.findLast((line) => /^\s*[·✢✳✶✻✽*] +/u.test(line));
  const working =
    /^\s*[·✢✳✶✻✽*] +[\p{L}][^\n…]{0,75}…(?:\s|$)/u.test(lastSpinner ?? "") ||
    /(?:^|·)\s*esc to interrupt(?:\s*·.*)?$/im.test(bottom);
  return { working, waiting: waiting || endsWithQuestion(lines) };
}

export function watchQuestions(
  term: Terminal,
  tabId: string,
  relay?: (flag: "working" | "waiting", value: boolean) => void,
) {
  let waiting = false;
  let working = false;
  function progress(next: boolean) {
    if (working === next) return;
    working = next;
    relay?.("working", next);
    window.dispatchEvent(
      new CustomEvent("orca-working", { detail: { tabId, working } }),
    );
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  function publish(next: boolean) {
    if (next === waiting) return;
    waiting = next;
    relay?.("waiting", next);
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
      const claude = claudeStatus(lines);
      progress(claude.working || hasCodexProgress(lines));
      publish(claude.waiting || hasCodexQuestion(lines));
    }, 350);
  });
  function attend(event: Event) {
    if ((event as CustomEvent).detail !== tabId || !waiting) return;
    term.scrollToBottom();
    term.focus();
  }
  function focusQuestion() {
    if (waiting) term.scrollToBottom();
  }
  window.addEventListener("focus", focusQuestion);
  window.addEventListener("orca-attend", attend);
  return () => {
    clearTimeout(timer);
    subscription.dispose();
    window.removeEventListener("focus", focusQuestion);
    window.removeEventListener("orca-attend", attend);
    progress(false);
    publish(false);
  };
}
