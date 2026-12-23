import { Usage } from "../../../../orca/layout/src/frontend/Usage";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Layout } from "../../../../orca/layout/src/frontend/Layout";

const { openTab, setActive, close } = vi.hoisted(() => ({
  openTab: vi.fn(),
  setActive: vi.fn(),
  close: vi.fn(),
}));
const local = { host: 0, scope: "local", target: "1/22/33/$2", name: "Build" };
const remote = { ...local, host: 7, scope: "remote" };
const list = [
  { id: "a", type: "orca_terminal", data: { session: local } },
  {
    id: "b",
    type: "orca_terminal",
    data: { session: remote, hostTitle: "Laptop" },
  },
];
const receivedIndicators = vi.fn();
type Props = {
  indicators: unknown;
  onSession: (s: typeof local, name: string) => void;
  onDelete: (s: typeof local) => void;
};
function Sidebar({ onSession, onDelete, indicators }: Props) {
  receivedIndicators(structuredClone(indicators));
  return (
    <>
      <button onClick={() => onSession(local, "This computer")}>Local</button>
      <button onClick={() => onSession(remote, "Laptop")}>Remote</button>
      <button
        onClick={() => onSession({ ...remote, target: "1/23/45/$2" }, "Laptop")}
      >
        Replacement
      </button>
      <button onClick={() => onDelete(local)}>Deleted</button>
    </>
  );
}
vi.mock("@termix-ssh/plugin-sdk/frontend", () => ({
  useTabs: () => ({ openTab }),
  useShell: () => ({
    tabs: { list, topLevel: list, activeId: "b", setActive, close },
  }),
  usePluginComponent: (name: string) =>
    name === "orca.hosts" ? Sidebar : null,
}));
vi.mock("@termix-ssh/plugin-sdk/ui", () => ({
  SurfaceScope: () => null,
  ShellConfirmCapture: () => null,
  TabStage: () => null,
}));
it("focuses only an exact session and closes the selected tab independently", () => {
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    render(<Layout />);
    const heading = screen.getByRole("heading", { name: "Termix4Agents" });
    const header = screen.getByRole("banner");
    expect(header.classList.contains("termix-titlebar")).toBe(true);
    expect(header.contains(heading)).toBe(true);
    const titles = screen.getByRole("navigation", {
      name: "Terminal sessions",
    });
    expect(titles.parentElement).toBe(header);
    expect(titles.querySelector('[aria-current="page"]')?.textContent).toBe(
      "Build · Laptop",
    );
    expect(
      header.lastElementChild?.classList.contains("agents-window-controls"),
    ).toBe(true);
    const click = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const question = (waiting: boolean) =>
      fireEvent(
        window,
        new CustomEvent("orca-question", { detail: { tabId: "a", waiting } }),
      );
    fireEvent(
      window,
      new CustomEvent("orca-working", {
        detail: { tabId: "a", working: true },
      }),
    );
    question(true);
    const { host, scope, target } = local;
    expect(receivedIndicators).toHaveBeenLastCalledWith([
      { host, scope, target, working: true, needsInput: true },
    ]);
    expect(screen.getByLabelText("Working")).toBeTruthy();
    click("Dismiss");
    expect(screen.getByLabelText("Needs input").closest("button")?.title).toBe(
      "Build",
    );
    question(false);
    expect(receivedIndicators).toHaveBeenLastCalledWith([
      { host, scope, target, working: true, needsInput: false },
    ]);
    expect(screen.queryByLabelText("Needs input")).toBeNull();
    expect(screen.getByLabelText("Working")).toBeTruthy();
    click("Local");
    expect(setActive).toHaveBeenLastCalledWith("a");
    click("Remote");
    expect(setActive).toHaveBeenLastCalledWith("b");
    expect(openTab).not.toHaveBeenCalled();
    click("Replacement");
    expect(openTab).toHaveBeenCalledOnce();
    click("Build");
    expect(setActive).toHaveBeenLastCalledWith("a");
    click("Close Build · Laptop");
    expect(close).toHaveBeenCalledWith("b");
    click("Deleted");
    expect(close).toHaveBeenLastCalledWith("a");
  } finally {
    HTMLElement.prototype.scrollIntoView = scroll;
  }
});

it("opens user settings, persists fonts by account and keeps sessions open", async () => {
  const scroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const profile = { id: "47", name: "Sam Lee", login: "sam@example.com" };
  vi.stubGlobal("electronAPI", {
    agentsProfile: async () => profile,
    agentsFonts: async () => ["Ubuntu Mono", "DejaVu Sans Mono"],
    agentsUsage: async (provider: string) =>
      provider === "claude"
        ? { kind: "signedOut" }
        : {
            kind: "member",
            fiveHour: null,
            weekly: { percent: 48, reset: 1900000000 },
          },
  });
  const key = "termix.agents.font.47";
  close.mockClear();
  try {
    const page = render(<Layout />);
    fireEvent.click(await screen.findByRole("button", { name: "Sam Lee" }));
    expect(screen.getByRole("heading", { name: "User settings" })).toBeTruthy();
    await screen.findByRole("option", { name: "Ubuntu Mono" });
    expect(screen.getByRole("heading", { name: "Usage" })).toBeTruthy();
    expect(screen.getByText("OpenAI")).toBeTruthy();
    expect(await screen.findByText("48% used")).toBeTruthy();
    expect(
      await screen.findByText("Sign in to Claude Code to see usage."),
    ).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("48");
    fireEvent.change(screen.getByLabelText("Font family"), {
      target: { value: "Ubuntu Mono" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Increase font size" }));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      size: 16,
      family: "Ubuntu Mono",
    });
    expect(screen.getByLabelText("Terminal preview").style.fontSize).toBe(
      "16px",
    );
    fireEvent.click(screen.getByText("Back to workspace"));
    expect(screen.queryByText("User settings")).toBeNull();
    expect(close).not.toHaveBeenCalled();
    page.unmount();
    render(<Layout />);
    fireEvent.click(await screen.findByRole("button", { name: "Sam Lee" }));
    expect(screen.getByText("16 px")).toBeTruthy();
    fireEvent.click(screen.getByText("Reset to defaults"));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
      size: 15,
      family: "",
    });
  } finally {
    localStorage.removeItem(key);
    HTMLElement.prototype.scrollIntoView = scroll;
    vi.unstubAllGlobals();
  }
});

it("refreshes OpenAI usage and switches from membership to local API tokens", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "member",
      weekly: { percent: 0 },
      fiveHour: null,
    })
    .mockResolvedValueOnce({ kind: "api", tokens: 12345 })
    .mockRejectedValueOnce(new Error());
  render(
    <Usage read={read} readClaude={async () => ({ kind: "signedOut" })} />,
  );
  expect(await screen.findByText("0% used")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh OpenAI usage" }));
  expect(
    await screen.findByText((12345).toLocaleString() + " tokens"),
  ).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh OpenAI usage" }));
  expect(await screen.findByText(/Usage unavailable/)).toBeTruthy();
});

it("groups Claude windows and refreshes only Claude", async () => {
  const read = vi.fn().mockResolvedValue({
    kind: "member",
    fiveHour: null,
    weekly: { percent: 33 },
  });
  const readClaude = vi
    .fn()
    .mockResolvedValueOnce({
      kind: "member",
      fiveHour: { percent: 0 },
      weekly: { percent: 62, reset: 1900000000 },
    })
    .mockResolvedValueOnce({ kind: "outdated" });
  render(<Usage read={read} readClaude={readClaude} />);
  const card = screen.getByRole("group", { name: "Claude usage" });
  expect(
    card.contains(await screen.findByLabelText("Claude 5 hours usage")),
  ).toBe(true);
  expect(card.contains(screen.getByLabelText("Claude Weekly usage"))).toBe(
    true,
  );
  expect(card.textContent).toContain("0% used");
  expect(card.textContent).toContain("62% used");
  expect(card.textContent).toContain("Resets");
  fireEvent.click(screen.getByRole("button", { name: "Refresh Claude usage" }));
  await screen.findByText(/Update Claude Code/);
  expect(read).toHaveBeenCalledOnce();
  expect(screen.getByText("33% used")).toBeTruthy();
});
