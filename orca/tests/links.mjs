// Exercise real xterm pointer events without opening an external browser tab.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

const script = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import { Terminal } from "@xterm/xterm";
      import { installLinks } from "./orca/workspace/src/frontend/links";
      const el = document.querySelector("main");
      const term = new Terminal({cols: 40, rows: 8});
      window.opened = [];
      window.open = (...args) => window.opened.push(args);
      installLinks(term, el, () => true);
      term.open(el);
      term.write("https://example.org/login?mode=1&next=%2Fhome#ok\\r\\n" +
        "\\x1b]8;;http://localhost:5173/demo\\x07preview\\x1b]8;;\\x07\\r\\n" +
        "https://user:pass@example.org/\\r\\n" +
        "\\x1b]8;;file:///tmp/example\\x07blocked\\x1b]8;;\\x07",
        () => window.ready = true);
    `,
  },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || "chrome",
});
try {
  const page = await browser.newPage();
  await page.setContent("<main></main>");
  await page.addStyleTag({ path: "node_modules/@xterm/xterm/css/xterm.css" });
  await page.addScriptTag({ content: script.outputFiles[0].text });
  await page.waitForFunction(() => window.ready);
  const screen = page.locator(".xterm-screen");
  const { x, y, width, height } = await screen.boundingBox();
  const opened = () => page.evaluate(() => window.opened);
  const click = async (row, button = "left") => {
    const px = x + (width * 2.5) / 40,
      py = y + (height * (row + 0.5)) / 8;
    await page.mouse.move(px, py);
    await page.mouse.click(px, py, { button });
  };
  assert.deepEqual(await opened(), []);
  await click(0, "right");
  await click(3);
  await click(4);
  assert.deepEqual(await opened(), []);
  await click(1);
  await click(2);
  assert.deepEqual(await opened(), [
    [
      "https://example.org/login?mode=1&next=%2Fhome#ok",
      "_blank",
      "noopener,noreferrer",
    ],
    ["http://localhost:5173/demo", "_blank", "noopener,noreferrer"],
  ]);
  console.log(
    "PASS wrapped web URL, OSC 8, no automatic launch, blocked credentials and file URLs",
  );
} finally {
  await browser.close();
}
