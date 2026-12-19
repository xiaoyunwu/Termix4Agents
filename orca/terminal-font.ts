export type TerminalFont = { size: number; family: string };
export const defaultFont: TerminalFont = { size: 15, family: "" };
export const fontKey = (id: string) => "termix.agents.font." + id;

export function loadFont(id: string): TerminalFont {
  try {
    const value = JSON.parse(localStorage.getItem(fontKey(id)) || "null");
    if (
      Number.isInteger(value?.size) &&
      value.size >= 10 &&
      value.size <= 32 &&
      typeof value.family === "string" &&
      value.family.length <= 128
    )
      return { size: value.size, family: value.family };
  } catch {
    // A damaged preference should never block terminal startup.
  }
  return defaultFont;
}

export function fontFamily(family: string) {
  return family ? JSON.stringify(family) + ", monospace" : "monospace";
}

// FrameStateSync mirrors the root style into sandboxed terminal tabs.
const property = "--termix-agents-font";
export function currentFont(): TerminalFont {
  const value = document.documentElement.style.getPropertyValue(property);
  if (!value) return defaultFont;
  try {
    return JSON.parse(decodeURIComponent(value));
  } catch {
    return defaultFont;
  }
}
export function applyFont(font: TerminalFont) {
  document.documentElement.style.setProperty(
    property,
    encodeURIComponent(JSON.stringify(font)),
  );
}
