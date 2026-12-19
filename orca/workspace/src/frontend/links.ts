import { WebLinksAddon } from "@xterm/addon-web-links";
import type { Terminal } from "@xterm/xterm";

export function webAddress(text: string): string | undefined {
  if (!/^https?:\/\//i.test(text) || /[\s\x00-\x1f\x7f\\]/.test(text)) return;
  try {
    const url = new URL(text);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // Terminal output can contain incomplete URLs.
  }
}

export function installLinks(
  term: Terminal,
  node: HTMLElement,
  active: () => boolean,
) {
  function activate(event: MouseEvent, text: string) {
    if (
      !event.isTrusted ||
      event.button !== 0 ||
      !active() ||
      term.hasSelection()
    )
      return;
    const url = webAddress(text);
    if (!url) return;
    event.preventDefault();
    // The plugin frame forwards this user action to the system browser.
    window.open(url, "_blank", "noopener,noreferrer");
  }
  // OSC 8 captions can hide their destination. Show the address on hover.
  term.options.linkHandler = {
    activate,
    hover: (_, text) => {
      node.title = webAddress(text) ?? "";
    },
    leave: () => node.removeAttribute("title"),
  };
  term.loadAddon(new WebLinksAddon(activate));
}
