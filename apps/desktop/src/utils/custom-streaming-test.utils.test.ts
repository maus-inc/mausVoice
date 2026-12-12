import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "./custom-streaming.utils";

const { connect, disconnect, send, addListener } = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  send: vi.fn(),
  addListener: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-websocket", () => ({
  default: { connect },
}));
vi.mock("./native-websocket-policy.utils", () => ({
  refreshNativeWebSocketHostPolicy: vi.fn().mockResolvedValue(undefined),
}));

import { testCustomWebSocketConnection } from "./custom-streaming-test.utils";

describe("custom WebSocket connection test", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    addListener.mockImplementation((listener) => {
      send.mockImplementation(async () => {
        listener({ type: "Text", data: JSON.stringify({ type: "ready" }) });
      });
      return vi.fn();
    });
    connect.mockResolvedValue({ addListener, send, disconnect });
    disconnect.mockResolvedValue(undefined);
    send.mockResolvedValue(undefined);
  });

  it("sends the configured setup message and waits for the mapped ready event", async () => {
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Test provider"),
      endpointUrl: "wss://speech.example.test/stream",
      initialization: { payload: { model: "{{model}}" } },
    };

    await expect(testCustomWebSocketConnection(config, "secret")).resolves.toBe(
      true,
    );
    expect(connect).toHaveBeenCalledWith(
      "wss://speech.example.test/stream",
      expect.objectContaining({ headers: { Authorization: "Bearer secret" } }),
    );
    expect(send).toHaveBeenCalledWith(JSON.stringify({ model: "" }));
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("accepts a connection when the provider has no readiness event", async () => {
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Provider without ready event"),
      endpointUrl: "wss://speech.example.test/stream",
      initialization: { payload: { type: "start" } },
      transcriptMapping: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().transcriptMapping,
        readyEventValue: "",
      },
    };

    await expect(testCustomWebSocketConnection(config, "secret")).resolves.toBe(
      true,
    );
    expect(send).toHaveBeenCalledWith(JSON.stringify({ type: "start" }));
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("returns false immediately when the provider closes before readiness", async () => {
    addListener.mockImplementationOnce((listener) => {
      listener({ type: "Close", data: { code: 1000, reason: "" } });
      return vi.fn();
    });
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Closed provider"),
      endpointUrl: "wss://speech.example.test/stream",
      initialization: { payload: null },
    };

    await expect(testCustomWebSocketConnection(config, "secret")).resolves.toBe(
      false,
    );
  });

  it("uses the configured timeout for readiness after initialization", async () => {
    vi.useFakeTimers();
    addListener.mockImplementationOnce((listener) => {
      send.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              listener({
                type: "Text",
                data: JSON.stringify({ type: "ready" }),
              });
              resolve();
            }, 1_500);
          }),
      );
      return vi.fn();
    });
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Slow provider"),
      endpointUrl: "wss://speech.example.test/stream",
      connectionTimeoutMs: 1_000,
      initialization: { payload: { type: "start" } },
    };

    const result = testCustomWebSocketConnection(config, "secret");
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toBe(false);
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
  });

  it("does not wait for a stalled disconnect after the test timeout", async () => {
    vi.useFakeTimers();
    send.mockImplementationOnce(() => new Promise<void>(() => undefined));
    disconnect.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Stalled provider"),
      endpointUrl: "wss://speech.example.test/stream",
      connectionTimeoutMs: 1_000,
      initialization: { payload: { type: "start" } },
    };

    const result = testCustomWebSocketConnection(config, "secret");
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toBe(false);
    expect(disconnect).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("rejects invalid endpoint settings without opening a socket", async () => {
    const config = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
      endpointUrl: "ws://speech.example.test/stream",
    };

    await expect(testCustomWebSocketConnection(config, "secret")).resolves.toBe(
      false,
    );
    expect(connect).not.toHaveBeenCalled();
  });
});
