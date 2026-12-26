import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { connect, send, disconnect, addListener } = vi.hoisted(() => ({
  connect: vi.fn(),
  send: vi.fn(),
  disconnect: vi.fn(),
  addListener: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-websocket", () => ({
  default: { connect },
}));
import { NativeWebSocketAdapter } from "./native-websocket-adapter";

describe("NativeWebSocketAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "CloseEvent",
      class extends Event {
        readonly code: number;
        readonly reason: string;
        readonly wasClean: boolean;

        constructor(
          type: string,
          init: { code: number; reason: string; wasClean: boolean },
        ) {
          super(type);
          this.code = init.code;
          this.reason = init.reason;
          this.wasClean = init.wasClean;
        }
      },
    );
    addListener.mockReturnValue(vi.fn());
    send.mockResolvedValue(undefined);
    disconnect.mockResolvedValue(undefined);
    connect.mockResolvedValue({ addListener, send, disconnect });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("serializes binary sends and sends one close frame on shutdown", async () => {
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));
    socket.send(new Uint8Array([1, 2, 3]));
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith([1, 2, 3]));

    socket.close();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(send).toHaveBeenCalledWith({
      type: "Close",
      data: { code: 1000, reason: "Disconnected by client" },
    });
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("waits for queued native sends to drain before releasing startup audio", async () => {
    let releaseSend!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseSend = resolve;
        }),
    );
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));
    socket.send(new Uint8Array([1, 2, 3]));
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());

    let drainSettled = false;
    const draining = socket.waitForDrain(1_000).then((drained) => {
      drainSettled = true;
      return drained;
    });
    await Promise.resolve();
    expect(drainSettled).toBe(false);

    releaseSend();
    await expect(draining).resolves.toBe(true);
  });

  it("returns false when native sends miss the bounded drain deadline", async () => {
    let releaseSend!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseSend = resolve;
        }),
    );
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));
    socket.send(new Uint8Array([1, 2, 3]));
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());

    await expect(socket.waitForDrain(5)).resolves.toBe(false);
    releaseSend();
    await vi.waitFor(() => expect(socket.bufferedAmount).toBe(0));
  });

  it("drops queued audio frames when cancellation interrupts a pending send", async () => {
    let releaseFirstSend!: () => void;
    send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseFirstSend = resolve;
        }),
    );
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));

    socket.send(new Uint8Array([1]));
    socket.send(new Uint8Array([2]));
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    socket.cancel();
    releaseFirstSend();

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    await Promise.resolve();
    expect(send).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalledWith({
      type: "Close",
      data: expect.anything(),
    });
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("opens before replaying buffered protocol messages so handlers can send", async () => {
    const order: string[] = [];
    addListener.mockImplementationOnce((callback) => {
      callback({
        type: "Text",
        data: JSON.stringify({ type: "session.created" }),
      });
      return vi.fn();
    });
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.onopen = () => order.push("open");
    socket.onmessage = () => {
      order.push("message");
      expect(socket.readyState).toBe(WebSocket.OPEN);
      socket.send(JSON.stringify({ type: "session.update" }));
    };

    socket.connect();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());

    expect(order).toEqual(["open", "message"]);
    expect(send).toHaveBeenCalledWith(
      JSON.stringify({ type: "session.update" }),
    );
  });

  it("closes immediately when close is requested before connection resolves", async () => {
    let resolveConnect!: (value: unknown) => void;
    connect.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveConnect = resolve;
      }),
    );
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    socket.close();
    expect(socket.readyState).toBe(WebSocket.CLOSED);

    const removeListener = vi.fn();
    addListener.mockReturnValueOnce(removeListener);
    resolveConnect({ addListener, send, disconnect });
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
    expect(removeListener).toHaveBeenCalledOnce();
  });

  it("removes the disposer when a buffered close is replayed during listener setup", async () => {
    const removeListener = vi.fn();
    addListener.mockImplementationOnce((callback) => {
      callback({ type: "Close", data: { code: 1000, reason: "ended" } });
      return removeListener;
    });
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    const onopen = vi.fn();
    const onclose = vi.fn();
    socket.onopen = onopen;
    socket.onclose = onclose;

    socket.connect();

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(removeListener).toHaveBeenCalledOnce();
    expect(onclose).toHaveBeenCalledOnce();
    expect(onopen).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("disconnects a native socket when listener setup fails after connect", async () => {
    addListener.mockImplementationOnce(() => {
      throw new Error("listener setup failed");
    });
    disconnect.mockReturnValueOnce(new Promise(() => undefined));
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    const onerror = vi.fn();
    const onclose = vi.fn();
    socket.onerror = onerror;
    socket.onclose = onclose;

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(onerror).toHaveBeenCalledOnce();
    expect(onclose).toHaveBeenCalledOnce();
    expect(onclose.mock.calls[0]?.[0]).toMatchObject({
      code: 1006,
      reason: "WebSocket connection failed",
    });
  });

  it("converts native read errors into error and abnormal close events", async () => {
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));
    const onerror = vi.fn();
    const onclose = vi.fn();
    socket.onerror = onerror;
    socket.onclose = onclose;

    const listener = addListener.mock.calls[0]?.[0] as
      ((message: unknown) => void) | undefined;
    listener?.("native read failed");

    expect(onerror).toHaveBeenCalledOnce();
    expect(onclose).toHaveBeenCalledOnce();
    expect(onclose.mock.calls[0]?.[0]).toMatchObject({
      code: 1006,
      reason: "WebSocket read failed",
    });
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("reports a close event when the native connection is rejected", async () => {
    connect.mockRejectedValueOnce(new Error("connection refused"));
    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    const onerror = vi.fn();
    const onclose = vi.fn();
    socket.onerror = onerror;
    socket.onclose = onclose;

    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(onerror).toHaveBeenCalledOnce();
    expect(onclose).toHaveBeenCalledOnce();
    expect(onclose.mock.calls[0]?.[0]).toMatchObject({
      code: 1006,
      reason: "WebSocket connection failed",
    });
  });

  it("drains queued audio before sending the requested close frame", async () => {
    const order: unknown[] = [];
    let releaseAudio!: () => void;
    const audioSend = new Promise<void>((resolve) => {
      releaseAudio = resolve;
    });
    send.mockImplementation(async (message: unknown) => {
      order.push(message);
      if (Array.isArray(message)) await audioSend;
    });

    const socket = new NativeWebSocketAdapter("wss://speech.example.test", {});
    socket.connect();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));
    socket.send(new Uint8Array([1, 2, 3]));
    socket.close(1000, "Done");

    await vi.waitFor(() => expect(order).toEqual([[1, 2, 3]]));
    expect(disconnect).not.toHaveBeenCalled();
    releaseAudio();
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(order).toEqual([
      [1, 2, 3],
      { type: "Close", data: { code: 1000, reason: "Done" } },
    ]);
    expect(disconnect).not.toHaveBeenCalled();
  });
});
