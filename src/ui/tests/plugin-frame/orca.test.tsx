import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createFrameApp } from "@/plugin-frame/frame-app";
import {
  Hosts,
  NewSession,
} from "../../../../orca/workspace/src/frontend/Hosts";
import { activate } from "../../../../orca/workspace/src/frontend";
import { activate as layout } from "../../../../orca/layout/src/frontend";
import manifest from "../../../../orca/workspace/manifest.json";
const { get, post, openTab } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  openTab: vi.fn(),
}));
vi.mock("@termix-ssh/plugin-sdk/frontend", () => ({
  useHosts: () => ({
    hosts: [
      {
        id: "7",
        name: "Linux",
        enableSsh: true,
        pluginSettings: { "orca-workspace": { enableOrca: true } },
      },
      { id: "8", name: "Excluded", enableSsh: true },
    ],
  }),
  usePluginApi: () => ({ get, post }),
  useTabs: () => ({ openTab }),
}));
vi.mock("@termix-ssh/plugin-sdk/ui", () => ({ useConfirm: () => vi.fn() }));
vi.mock("../../../../orca/workspace/src/frontend/View", () => ({
  View: vi.fn(),
}));

describe("Orca workspace", () => {
  it("registers a framed panel and tab while the layout needs page access", () => {
    const register = vi.fn();
    const { app, dispose } = createFrameApp({
      pluginId: manifest.id,
      manifest: manifest as never,
      role: "background",
      register,
      unregister: vi.fn(),
      call: vi.fn(),
      api: {} as never,
      fetch: vi.fn(),
      wsUrl: vi.fn(),
    });
    activate(app);
    expect(register.mock.calls.map((c) => c[1])).toEqual(
      expect.arrayContaining(["panel", "tab", "component"]),
    );
    expect(() => layout(app)).toThrow(/layouts/);
    dispose();
  });
  it("only creates locally and refuses stale remote rows", async () => {
    const local = {
      host: 0,
      scope: "local",
      target: "1/22/33/$0",
      name: "Fix",
    };
    const remote = { ...local, host: 7, name: "Other", scope: "remote" };
    get.mockImplementation(async (path) => ({
      data: { result: path.endsWith("7") ? [remote] : [local] },
    }));
    post.mockResolvedValue({ data: { result: local } });
    const open = vi.fn();
    render(
      <Hosts
        onNew={open}
        indicators={[{ ...remote, working: true, needsInput: true }]}
      />,
    );
    expect(await screen.findByText("Fix")).toBeTruthy();
    expect(screen.queryByText("Excluded")).toBeNull();
    fireEvent.click(screen.getByText("Linux"));
    const section = (await screen.findByText("Other")).closest("li")!;
    expect(section.contains(screen.getByLabelText("Needs input"))).toBe(true);
    expect(section.contains(screen.getByLabelText("Working"))).toBe(true);
    expect(screen.getByLabelText("No visible progress")).toBeTruthy();
    expect(
      within(section).queryByLabelText(/New session|Delete|Restore/),
    ).toBeNull();
    get.mockResolvedValueOnce({ data: { result: [] } });
    fireEvent.click(screen.getByText("Other"));
    await screen.findByText(/Session changed/);
    expect(openTab).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("New session"));
    expect(open).toHaveBeenCalledOnce();
    render(<NewSession launchDirectory="/tmp/test project" />);
    fireEvent.change(screen.getByLabelText("Agent"), {
      target: { value: "codex" },
    });
    fireEvent.change(screen.getByLabelText("Label"), {
      target: { value: "Fix" },
    });
    fireEvent.click(screen.getByText("Start"));
    await waitFor(() =>
      expect(openTab).toHaveBeenCalledWith(
        null,
        "orca_terminal",
        expect.objectContaining({
          data: expect.objectContaining({ session: local }),
        }),
      ),
    );
    expect(post).toHaveBeenCalledWith("/local/create", {
      label: "Fix",
      directory: "/tmp/test project",
      agent: "codex",
      command: "codex --yolo",
      instruction: "",
    });
  });
  it("opens a recovered local shell only once, with no restore control", async () => {
    openTab.mockClear();
    const local = {
      host: 0,
      name: "Recovered",
      target: "1/22/33/$2",
      scope: "local",
    };
    get.mockImplementation(async (path) => ({
      data: {
        result:
          path === "/local/checkpoint"
            ? { error: "", restoredTarget: local.target }
            : path === "/sessions/0"
              ? [local]
              : [],
      },
    }));
    render(<Hosts />);
    await waitFor(() => expect(openTab).toHaveBeenCalledOnce());
    expect(screen.queryByText(/Restore previous/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Refresh This computer"));
    await screen.findByText("Recovered");
    expect(openTab).toHaveBeenCalledOnce();
  });
  it("keeps host and session rows free of copy buttons", async () => {
    get.mockImplementation(async (path) => ({
      data: {
        result:
          path === "/sessions/0"
            ? [{ host: 0, name: "Fix login", target: "one" }]
            : [],
      },
    }));
    render(<Hosts />);
    await screen.findByRole("button", { name: "Fix login" });
    expect(screen.queryByRole("button", { name: /copy/i })).toBeNull();
    expect(screen.getByLabelText("Delete Fix login")).toBeTruthy();
  });
  it("clears stale sessions silently when tmux is missing and keeps other errors visible", async () => {
    get.mockImplementation(async (path) => ({
      data: {
        result:
          path === "/sessions/7"
            ? [{ host: 7, target: "one", scope: "remote", name: "Work" }]
            : [],
      },
    }));
    render(<Hosts />);
    fireEvent.click(screen.getByText("Linux"));
    const work = await screen.findByText("Work");
    get.mockResolvedValueOnce({ data: { error: "tmux missing" } });
    fireEvent.click(work);
    await waitFor(() => expect(screen.queryByText("Work")).toBeNull());
    expect(
      screen.queryByText(/tmux missing|No sessions|Session changed/i),
    ).toBeNull();
    get.mockResolvedValueOnce({ data: { error: "SSH denied" } });
    fireEvent.click(screen.getByLabelText("Refresh Linux"));
    await screen.findByText(/SSH denied/);
  });
  it("keeps empty and offline hosts in the same list", async () => {
    const peers = [
      { id: "ts-one", name: "Laptop", online: true, own: true },
      { id: "ts-two", name: "Desktop", online: false, own: true },
    ];
    get.mockImplementation(async (path) => ({
      data:
        path === "/sessions/7"
          ? { error: "Host offline" }
          : { result: path === "/peers" ? peers : [] },
    }));
    render(<Hosts hideHeading />);
    expect(screen.queryByRole("heading", { name: "Termix4Agents" })).toBeNull();
    const list = within(screen.getByRole("list", { name: "Hosts" }));
    await list.findByRole("button", { name: "Laptop" });
    const rows = list.getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(within(rows[1]).queryByText("No sessions")).toBeNull();
    const desktop = within(rows[2]).getByRole("button", {
      name: /Desktop Offline/,
    });
    expect(desktop.hasAttribute("disabled")).toBe(true);
    expect(rows[2].classList.contains("text-muted-foreground")).toBe(true);
    expect(get).not.toHaveBeenCalledWith("/sessions/ts-two");
    fireEvent.click(list.getByText("Linux"));
    await list.findByRole("button", { name: /Linux Offline/ });
    expect(list.queryByText(/Error: Host offline/)).toBeNull();
  });
  it("shows the local OS account immediately before refresh", async () => {
    get.mockImplementation(async (path) => ({
      data: { result: path === "/local/username" ? "local-user" : [] },
    }));
    render(<Hosts />);
    const label = await screen.findByText("local-user");
    expect(label.nextElementSibling).toBe(
      screen.getByLabelText("Refresh This computer"),
    );
    expect(label.closest("button")).toBeNull();
  });
  it("edits the SSH username and reloads a denied peer", async () => {
    let denied = true;
    get.mockImplementation(async (path) => ({
      data:
        path === "/peers"
          ? {
              result: [
                {
                  id: "ts-one",
                  name: "Laptop",
                  username: "old",
                  online: true,
                  own: true,
                },
              ],
            }
          : path === "/sessions/ts-one" && denied
            ? { error: "SSH denied" }
            : { result: [] },
    }));
    post.mockImplementationOnce(async () => {
      denied = false;
      return { data: { result: "other" } };
    });
    render(<Hosts />);
    await screen.findByText(/SSH denied for old/);
    fireEvent.click(screen.getByLabelText("SSH username for Laptop"));
    fireEvent.change(screen.getByLabelText("SSH username"), {
      target: { value: "other" },
    });
    fireEvent.click(screen.getByText("Save"));
    await screen.findByText("other");
    expect(post).toHaveBeenCalledWith("/peers/ts-one/username", {
      username: "other",
    });
    expect(screen.queryByText(/SSH denied/)).toBeNull();
  });
  it("discovers owned peers and only resumes the exact previous session", async () => {
    openTab.mockClear();
    const remote = {
      host: "ts-one",
      name: "Remote work",
      target: "1/22/33/$2",
      scope: "same-account",
    };
    localStorage.setItem("termix.remoteView", JSON.stringify(remote));
    const replies: Record<string, unknown> = {
      "/peers": [{ id: remote.host, name: "Laptop", online: true, own: true }],
      "/sessions/ts-one": [remote],
      "/local/checkpoint": { error: "" },
    };
    get.mockImplementation(async (path) => ({
      data: { result: replies[path] ?? [] },
    }));
    const view = render(<Hosts />);
    await screen.findByText("Remote work");
    expect(openTab).toHaveBeenCalledOnce();
    view.unmount();
    replies["/sessions/ts-one"] = [{ ...remote, scope: "different" }];
    render(<Hosts />);
    await screen.findByText(/Previous remote session changed/);
    expect(openTab).toHaveBeenCalledOnce();
    expect(localStorage.getItem("termix.remoteView")).toBeNull();
  });
  it("keeps the default YOLO flag editable and specific to Codex", () => {
    render(<NewSession />);
    const choose = (value: string) =>
      fireEvent.change(screen.getByLabelText("Agent"), { target: { value } });
    choose("codex");
    const command = screen.getByLabelText("CLI command") as HTMLInputElement;
    expect(command.value).toBe("codex --yolo");
    fireEvent.change(command, { target: { value: "codex" } });
    expect(command.value).toBe("codex");
    choose("claude");
    expect(command.value).toBe("claude");
    choose("custom");
    expect(command.value).toBe("");
  });
  it("defaults to raw tmux and resets to the directory Termix was launched from", async () => {
    post.mockClear();
    post.mockResolvedValue({ data: { result: { host: 0, name: "Test" } } });
    render(
      <NewSession
        launchDirectory="/tmp/test project"
        chooseDirectory={async () => "/tmp/other"}
      />,
    );
    expect((screen.getByLabelText("Agent") as HTMLSelectElement).value).toBe(
      "",
    );
    expect(screen.queryByLabelText("CLI command")).toBeNull();
    fireEvent.click(screen.getByLabelText("Choose home directory"));
    await screen.findByText("/tmp/other");
    fireEvent.click(screen.getByText("Reset to launch directory"));
    expect(screen.getByText("/tmp/test project")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Label"), {
      target: { value: "Test" },
    });
    fireEvent.click(screen.getByText("Start"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/local/create", {
        label: "Test",
        agent: null,
        directory: "/tmp/test project",
      }),
    );
  });
  it("keeps a selected directory on picker cancellation and omits agent fields for raw tmux", async () => {
    get.mockResolvedValue({ data: { result: [] } });
    post.mockClear();
    post.mockResolvedValue({ data: { result: { host: 0, name: "Shell" } } });
    const chooseDirectory = vi
      .fn()
      .mockResolvedValueOnce("/tmp/work folder")
      .mockResolvedValueOnce(null);
    render(<NewSession chooseDirectory={chooseDirectory} />);
    const picker = screen.getByRole("button", {
      name: "Choose home directory",
    });
    fireEvent.click(picker);
    await screen.findByText("/tmp/work folder");
    fireEvent.click(picker);
    await waitFor(() => expect(picker.hasAttribute("disabled")).toBe(false));
    expect(screen.getByText("/tmp/work folder")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Label"), {
      target: { value: "Shell" },
    });
    fireEvent.change(screen.getByLabelText("Agent"), {
      target: { value: "claude" },
    });
    fireEvent.change(screen.getByLabelText("Instruction (optional)"), {
      target: { value: "do not run" },
    });
    fireEvent.change(screen.getByLabelText("Agent"), { target: { value: "" } });
    expect(screen.queryByLabelText("CLI command")).toBeNull();
    expect(screen.queryByLabelText("Instruction (optional)")).toBeNull();
    fireEvent.click(screen.getByText("Start"));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/local/create", {
        label: "Shell",
        directory: "/tmp/work folder",
        agent: null,
      }),
    );
  });
});

describe("Preview sign-in", () => {
  it("waits for a click before each browser sign-in attempt", async () => {
    const { TailscaleSignIn } = await import("@/shell/TailscaleSignIn");
    const tailscaleStatus = vi
      .fn()
      .mockResolvedValueOnce("login")
      .mockResolvedValue("waiting");
    const tailscaleConnect = vi
      .fn()
      .mockResolvedValueOnce("error")
      .mockResolvedValueOnce("waiting")
      .mockResolvedValue("connected");
    vi.stubGlobal("electronAPI", { tailscaleStatus, tailscaleConnect });
    try {
      render(<TailscaleSignIn>Session list</TailscaleSignIn>);
      const login = await screen.findByRole("button", {
        name: "Connect to Tailscale",
      });
      await waitFor(() => expect(login.hasAttribute("disabled")).toBe(false));
      expect(login.parentElement?.textContent?.trim()).toBe(
        "Connect to Tailscale",
      );
      expect(tailscaleConnect).not.toHaveBeenCalled();
      fireEvent.click(login);
      await screen.findByRole("alert");
      expect(login.textContent).toBe("Connect to Tailscale");
      expect(tailscaleConnect).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Try again")).toBeNull();
      expect(screen.queryByText("Session list")).toBeNull();
      fireEvent.click(login);
      await waitFor(() => expect(tailscaleStatus).toHaveBeenCalledTimes(2));
      expect(login.textContent).toBe("Connect to Tailscale");
      fireEvent.click(login);
      await screen.findByText("Session list");
      expect(tailscaleConnect).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
