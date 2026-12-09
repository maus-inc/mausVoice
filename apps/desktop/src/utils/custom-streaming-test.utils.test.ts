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
