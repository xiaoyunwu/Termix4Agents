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
    cols = 80;
    rows = 24;
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    }
    getSelectionPosition() {}
    write() {}
    open() {}
    focus() {}
    refresh() {}
    loadAddon() {}
    onData() {}
    onResize() {}
    attachCustomKeyEventHandler() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    proposeDimensions() {
      return { cols: 199, rows: 68 };
    }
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

it("resends a size measured while connecting, on attach and on tab activation", async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  let socket!: {
    readyState: number;
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
  };
  vi.stubGlobal(
    "WebSocket",
    class {
      readyState = 0;
      send = send;
      onopen?: () => void;
      constructor() {
        socket = this;
      }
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
    target: "1/22/33/$1",
  };
  const view = render(<View session={session} visible />);
  const mount = view.container.firstElementChild!.lastElementChild!;
  Object.defineProperties(mount, {
    clientWidth: { value: 1800 },
    clientHeight: { value: 1200 },
  });
  const tick = async () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(80);
    });
  await tick();
  expect(send).not.toHaveBeenCalled();
  socket.readyState = 1;
  socket.onopen!();
  await tick();
  const resize = JSON.stringify({ type: "resize", cols: 199, rows: 68 });
  expect(send).toHaveBeenCalledWith(resize);
  send.mockClear();
  socket.onmessage!({ data: "ready" });
  await tick();
  expect(send).toHaveBeenCalledWith(resize);
  send.mockClear();
  view.rerender(<View session={session} visible={false} />);
  window.dispatchEvent(new Event("focus"));
  await tick();
  expect(send).not.toHaveBeenCalled();
  view.rerender(<View session={session} visible />);
  await tick();
  expect(send).toHaveBeenCalledWith(resize);
  send.mockClear();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(send).toHaveBeenCalledWith(resize);
  send.mockClear();
  mount.dispatchEvent(new Event("pointerdown"));
  await tick();
  expect(send).toHaveBeenCalledWith(resize);
  view.unmount();
});
