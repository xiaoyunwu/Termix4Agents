import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { View } from "../../../../orca/workspace/src/frontend/View";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@termix-ssh/plugin-sdk/frontend", () => ({
  usePluginApi: () => ({ get }),
}));
vi.mock("@termix-ssh/plugin-sdk/ui", () => ({
  pluginWsUrl: async () => ({ url: "ws://localhost/attach" }),
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    open() {}
    focus() {}
    loadAddon() {}
    onData() {}
    onResize() {}
    attachCustomKeyEventHandler() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  get.mockReset();
});

it.each(["same", "replaced", "closed", "denied"])(
  "checks the local session after disconnect (%s)",
  async (state) => {
    vi.useFakeTimers();
    const sockets: Array<{ onclose?: (e: { code: number }) => void }> = [];
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          sockets.push(this);
        }
        onclose?: (e: { code: number }) => void;
        close() {}
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const session = {
      host: 0,
      name: "Job",
      scope: "local",
      target: "1/2/3/$0",
    };
    get.mockResolvedValue({
      data: {
        result: [
          state === "same" ? session : { ...session, target: "1/4/5/$0" },
        ],
      },
    });
    const view = render(<View session={session} visible />);
    await act(async () => {});
    expect(sockets).toHaveLength(1);
    if (state === "closed") view.unmount();
    await act(async () => {
      sockets[0].onclose!({ code: state === "denied" ? 1008 : 1006 });
      await vi.advanceTimersByTimeAsync(2600);
    });
    if (state === "closed" || state === "denied")
      expect(get).not.toHaveBeenCalled();
    else expect(get).toHaveBeenCalledWith("/sessions/0");
    expect(sockets).toHaveLength(state === "same" ? 2 : 1);
    if (state === "replaced")
      expect(screen.getByText(/Session changed/)).toBeTruthy();
  },
);
