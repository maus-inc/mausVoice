import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomWebSocketTranscriptionConfig } from "@maus-inc/types";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../utils/custom-streaming.utils";

const { connect, socketSend, disconnect, addListener, secureFetch } =
  vi.hoisted(() => ({
    connect: vi.fn(),
    socketSend: vi.fn(),
    disconnect: vi.fn(),
    addListener: vi.fn(),
    secureFetch: vi.fn(),
  }));

vi.mock("@tauri-apps/plugin-websocket", () => ({
  default: { connect },
}));

vi.mock("../utils/secure-fetch.utils", () => ({ secureFetch }));

import { CustomWebSocketTranscriptionSession } from "./custom-websocket-transcription-session";

describe("CustomWebSocketTranscriptionSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    let listener: ((message: unknown) => void) | null = null;
    addListener.mockImplementation((callback) => {
      listener = callback;
      // This mock provider reports readiness immediately after connection;
      // an empty initialization payload must not be required to reach ready.
      callback({
        type: "Text",
        data: JSON.stringify({ type: "ready" }),
      });
      return vi.fn();
    });
    socketSend.mockImplementation(async (message: string | number[]) => {
      if (typeof message !== "string") return;
      if (message === JSON.stringify({ type: "stop" })) {
        listener?.({
          type: "Text",
          data: JSON.stringify({ type: "final", text: "finished words" }),
        });
        listener?.({ type: "Text", data: JSON.stringify({ type: "done" }) });
      }
    });
    connect.mockResolvedValue({ addListener, send: socketSend, disconnect });
    disconnect.mockResolvedValue(undefined);
  });

  it("requests a fresh temporary token after a failed startup connection", async () => {
    secureFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "first-token" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: "second-token" }), {
          status: 200,
        }),
      );
    connect.mockRejectedValueOnce(new Error("temporary handshake failure"));
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Token-authenticated provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: {
        type: "temporary-token",
        tokenUrl: "https://auth.example.test/token",
        tokenPath: "token",
        tokenPayload: {},
        tokenTarget: "query",
        parameterName: "session_token",
        timeoutMs: 5_000,
      },
      reconnect: { maxAttempts: 1, delayMs: 100 },
    };
    const session = new CustomWebSocketTranscriptionSession(
      config,
      "issuer-api-key",
    );

    await session.onRecordingStart(16_000);

    expect(secureFetch).toHaveBeenCalledTimes(2);
    expect(
      connect.mock.calls.map(([url]) =>
        new URL(String(url)).searchParams.get("session_token"),
      ),
    ).toEqual(["first-token", "second-token"]);
    session.cleanup();
  });

  it("preserves startup cancellation instead of retrying a failed connection", async () => {
    let resolveConnection!: (value: unknown) => void;
    connect.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveConnection = resolve;
      }),
    );
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Cancelable provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      reconnect: { maxAttempts: 2, delayMs: 100 },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    const controller = new AbortController();
    const startup = session.onRecordingStart(16_000, controller.signal);
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());

    const abortReason = new DOMException("Canceled by user", "AbortError");
    controller.abort(abortReason);

    await expect(startup).rejects.toBe(abortReason);
    expect(connect).toHaveBeenCalledOnce();

    resolveConnection({ addListener, send: socketSend, disconnect });
    await vi.waitFor(() => expect(disconnect).toHaveBeenCalledOnce());
  });

  it("waits for readiness, sends audio and retains final transcript on completion", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Test speech server"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    const liveSegments: string[] = [];
    session.setInterimResultCallback((segment) => liveSegments.push(segment));

    await session.onRecordingStart(16_000);
    session.writeAudioChunk(new Float32Array(1_600), 0);
    const result = await session.finalize({} as never);

    expect(result.rawTranscript).toBe("finished words");
    expect(result.warnings).toEqual([]);
    expect(liveSegments).toContain("finished words");
    expect(socketSend).toHaveBeenCalledWith(expect.any(Array));
    expect(socketSend).not.toHaveBeenCalledWith("{}");
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("retains a close that arrives before the finalization waiter is installed", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Disconnecting speech server"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);
    socketSend.mockImplementation(async (message: string | number[]) => {
      if (message !== JSON.stringify({ type: "stop" })) return;
      const listener = addListener.mock.calls[0]?.[0];
      listener?.({
        type: "Text",
        data: JSON.stringify({ type: "final", text: "kept partial" }),
      });
      listener?.({ type: "Close", data: { code: 1000, reason: "" } });
    });

    vi.useFakeTimers();
    try {
      const finalization = session.finalize({} as never);
      await vi.runAllTimersAsync();
      const result = await finalization;

      expect(result.rawTranscript).toBe("kept partial");
      expect(result.warnings[0]).toContain(
        "disconnected before reporting the end of the recording",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("orders timestamp-mapped segments before publishing the final transcript", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Timestamped speech server"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
      transcriptMapping: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().transcriptMapping,
        timestampPath: "timestamp",
      },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    const liveSegments: string[] = [];
    session.setInterimResultCallback((segment) => liveSegments.push(segment));
    await session.onRecordingStart(16_000);

    socketSend.mockImplementation(async (message: string | number[]) => {
      if (message !== JSON.stringify({ type: "stop" })) return;
      const send = (text: string, timestamp: number) =>
        addListener.mock.calls[0]?.[0]({
          type: "Text",
          data: JSON.stringify({ type: "final", text, timestamp }),
        });
      send("world", 2);
      send("Hello", 1);
      addListener.mock.calls[0]?.[0]({
        type: "Text",
        data: JSON.stringify({ type: "done" }),
      });
    });

    const result = await session.finalize({} as never);

    expect(result.rawTranscript).toBe("Hello world");
    expect(liveSegments).toEqual(["Hello world"]);
  });

  it("bounds final transcript segments when the provider omits segment ids", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Unbounded segment provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
      transcriptMapping: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().transcriptMapping,
        timestampPath: "timestamp",
      },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);

    const listener = addListener.mock.calls[0]?.[0];
    for (let index = 0; index < 4_097; index += 1) {
      listener?.({
        type: "Text",
        data: JSON.stringify({ type: "final", text: "x", timestamp: index }),
      });
    }

    const result = await session.finalize({} as never);

    expect(result.rawTranscript).toBe(Array(4_096).fill("x").join(" "));
  });

  it("sends non-empty configured initialization data", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Test speech server"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
      model: "stt-test",
      initialization: {
        payload: { type: "start", model: "{{model}}" },
      },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");

    await session.onRecordingStart(16_000);

    expect(socketSend).toHaveBeenCalledWith(
      JSON.stringify({ type: "start", model: "stt-test" }),
    );
    session.cleanup();
  });

  it("rejects a provider configuration that does not match the custom protocol", async () => {
    const session = new CustomWebSocketTranscriptionSession(
      {
        protocol: "openai-realtime",
        endpointUrl: "wss://speech.example.test/stream",
        model: "model",
        sampleRate: 24_000,
        auth: { type: "none" },
        connectionTimeoutMs: 5_000,
      },
      "",
    );
    await expect(session.onRecordingStart(16_000)).rejects.toThrow(
      /custom WebSocket configuration/i,
    );
    expect(connect).not.toHaveBeenCalled();
  });
});
