import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomWebSocketTranscriptionConfig } from "@maus-inc/types";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../utils/custom-streaming.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";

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

const STOP_AUDIO = { samples: [] as number[], sampleRate: 16_000 };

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

  it("shares one in-flight result when finalize is called more than once", async () => {
    const session = new CustomWebSocketTranscriptionSession(
      {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Repeated finalization"),
        endpointUrl: "wss://speech.example.test/stream",
        auth: { type: "none" },
      },
      "",
    );
    await session.onRecordingStart(16_000);

    socketSend.mockImplementation(async (message: string | number[]) => {
      if (message !== JSON.stringify({ type: "stop" })) return;
    });
    const first = session.finalize(STOP_AUDIO);
    const second = session.finalize(STOP_AUDIO);
    await vi.waitFor(() =>
      expect(socketSend).toHaveBeenCalledWith(JSON.stringify({ type: "stop" })),
    );
    expect(
      socketSend.mock.calls.filter(
        ([message]) => message === JSON.stringify({ type: "stop" }),
      ),
    ).toHaveLength(1);
    const listener = addListener.mock.calls[0]?.[0];
    listener?.({
      type: "Text",
      data: JSON.stringify({ type: "final", text: "finished words" }),
    });
    listener?.({ type: "Text", data: JSON.stringify({ type: "done" }) });

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ rawTranscript: "finished words" }),
      expect.objectContaining({ rawTranscript: "finished words" }),
    ]);
  });

  it("bounds finalization send waits independently of the longer connect timeout", async () => {
    const session = new CustomWebSocketTranscriptionSession(
      {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Slow send provider"),
        endpointUrl: "wss://speech.example.test/stream",
        auth: { type: "none" },
        connectionTimeoutMs: 60_000,
      },
      "",
    );
    await session.onRecordingStart(16_000);
    socketSend.mockImplementation(() => new Promise<void>(() => undefined));

    vi.useFakeTimers();
    try {
      const finalization = session.finalize(STOP_AUDIO);
      await vi.advanceTimersByTimeAsync(
        FINALIZATION_BOUNDS.customWebSocketSendMs,
      );
      await expect(finalization).resolves.toMatchObject({
        warnings: [
          expect.stringContaining(
            "Slow send provider did not report the end of the recording",
          ),
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the configured message path for provider error events", async () => {
    const session = new CustomWebSocketTranscriptionSession(
      {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Mapped error"),
        endpointUrl: "wss://speech.example.test/stream",
        auth: { type: "none" },
        transcriptMapping: {
          ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().transcriptMapping,
          errorEventValue: "failed",
          errorMessagePath: "error.message",
        },
      },
      "",
    );
    await session.onRecordingStart(16_000);

    const listener = addListener.mock.calls[0]?.[0];
    listener?.({
      type: "Text",
      data: JSON.stringify({
        type: "failed",
        error: { message: "model is unavailable" },
      }),
    });

    const outcome = await session.finalize(STOP_AUDIO);
    expect(outcome.warnings).toContain(
      "Mapped error finalization failed: Custom provider error: model is unavailable",
    );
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
        tokenUrl: "https://api.deepgram.com/token",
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

  it("surfaces a native read failure instead of waiting for completion timeout", async () => {
    const session = new CustomWebSocketTranscriptionSession(
      {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Read failure provider"),
        endpointUrl: "wss://speech.example.test/stream",
        auth: { type: "none" },
      },
      "",
    );
    await session.onRecordingStart(16_000);

    addListener.mock.calls[0]?.[0]("WebSocket read failed" as never);

    await expect(session.finalize(STOP_AUDIO)).resolves.toMatchObject({
      warnings: [expect.stringContaining("WebSocket read failed")],
    });
    expect(disconnect).toHaveBeenCalledOnce();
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

  it("bounds a stalled initialization write before waiting for readiness", async () => {
    socketSend.mockImplementation(() => new Promise<void>(() => undefined));
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Stalled initialization provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      connectionTimeoutMs: 1_000,
      initialization: { payload: { type: "start" } },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");

    await expect(session.onRecordingStart(16_000)).rejects.toThrow(
      "Custom provider initialization message timed out.",
    );
    expect(socketSend).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("retries a failed initialization handshake within the configured startup attempts", async () => {
    let failFirstInitialization = true;
    socketSend.mockImplementation(async (message: string | number[]) => {
      if (
        message === JSON.stringify({ type: "start" }) &&
        failFirstInitialization
      ) {
        failFirstInitialization = false;
        throw new Error("temporary initialization write failure");
      }
    });
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Retry initialization provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      reconnect: { maxAttempts: 1, delayMs: 100 },
      initialization: { payload: { type: "start" } },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");

    await session.onRecordingStart(16_000);

    expect(connect).toHaveBeenCalledTimes(2);
    expect(socketSend).toHaveBeenCalledTimes(2);
    expect(disconnect).toHaveBeenCalledOnce();
    session.cleanup();
  });

  it("ignores a late failed write from an initialization attempt after retry", async () => {
    let rejectFirstWrite!: (error: Error) => void;
    const firstSend = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFirstWrite = reject;
        }),
    );
    const retrySend = vi.fn(async () => undefined);
    connect
      .mockResolvedValueOnce({ addListener, send: firstSend, disconnect })
      .mockResolvedValueOnce({ addListener, send: retrySend, disconnect });
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Late initialization write"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      connectionTimeoutMs: 1_000,
      reconnect: { maxAttempts: 1, delayMs: 100 },
      initialization: { payload: { type: "start" } },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");

    await session.onRecordingStart(16_000);
    expect(connect).toHaveBeenCalledTimes(2);

    rejectFirstWrite(new Error("old socket write failed late"));
    await new Promise<void>((resolve) => setImmediate(resolve));

    session.writeAudioChunk(new Float32Array(1_600).fill(0.25), 0);
    await vi.waitFor(() =>
      expect(retrySend).toHaveBeenCalledWith(expect.any(Array)),
    );
    expect(retrySend).toHaveBeenCalledTimes(2);
    session.cleanup();
  });

  it("bounds a stalled audio write before starting finalization waits", async () => {
    socketSend.mockImplementation(() => new Promise<void>(() => undefined));
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Stalled audio provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      connectionTimeoutMs: 1_000,
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);
    session.writeAudioChunk(new Float32Array(1_600), 0);
    await vi.waitFor(() => expect(socketSend).toHaveBeenCalledOnce());

    vi.useFakeTimers();
    try {
      const startedAt = Date.now();
      const finalization = session.finalize(STOP_AUDIO);
      await vi.advanceTimersByTimeAsync(
        FINALIZATION_BOUNDS.customWebSocketSendMs,
      );
      const result = await finalization;

      expect(Date.now() - startedAt).toBe(
        FINALIZATION_BOUNDS.customWebSocketSendMs,
      );
      expect(result.warnings.join(" ")).toContain(
        "Stalled audio provider did not report the end of the recording",
      );
    } finally {
      vi.useRealTimers();
    }
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("drains long startup audio without exceeding the bounded send queue", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Slow startup replay"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);

    socketSend.mockImplementation(async (message: string | number[]) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 1));
      if (message !== JSON.stringify({ type: "stop" })) return;
      addListener.mock.calls[0]?.[0]({
        type: "Text",
        data: JSON.stringify({ type: "final", text: "replayed words" }),
      });
      addListener.mock.calls[0]?.[0]({
        type: "Text",
        data: JSON.stringify({ type: "done" }),
      });
    });

    // Forty seconds of 16 kHz PCM16 is 1.28 MB, well above the 512 KiB
    // per-session send-queue limit. Replaying through bounded drains must work.
    for (let index = 0; index < 400; index += 1) {
      session.writeAudioChunk(
        new Float32Array(1_600).fill(0.25),
        index * 1_600,
      );
      await expect(session.waitForAudioDrain?.()).resolves.toBe(true);
    }

    const result = await session.finalize(STOP_AUDIO);
    expect(result.rawTranscript).toBe("replayed words");
    expect(result.warnings).toEqual([]);
    expect(
      socketSend.mock.calls.filter(([message]) => Array.isArray(message))
        .length,
    ).toBeGreaterThanOrEqual(400);
    session.cleanup();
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
    const result = await session.finalize(STOP_AUDIO);

    expect(result.rawTranscript).toBe("finished words");
    expect(result.warnings).toEqual([]);
    expect(liveSegments).toContain("finished words");
    expect(socketSend).toHaveBeenCalledWith(expect.any(Array));
    expect(socketSend).not.toHaveBeenCalledWith("{}");
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("accepts cumulative replace updates that reuse a segment ID", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Cumulative speech server"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
      transcriptMapping: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().transcriptMapping,
        finalMode: "replace",
        segmentIdPath: "id",
      },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);
    socketSend.mockImplementation(async (message: string | number[]) => {
      if (message !== JSON.stringify({ type: "stop" })) return;
      const send = (text: string) =>
        addListener.mock.calls[0]?.[0]({
          type: "Text",
          data: JSON.stringify({ type: "final", id: "live", text }),
        });
      send("hello");
      send("hello world");
      addListener.mock.calls[0]?.[0]({
        type: "Text",
        data: JSON.stringify({ type: "done" }),
      });
    });

    await expect(session.finalize(STOP_AUDIO)).resolves.toMatchObject({
      rawTranscript: "hello world",
    });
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
      const finalization = session.finalize(STOP_AUDIO);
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

  it("retains a trailing interim hypothesis after committed text when completion times out", async () => {
    const session = new CustomWebSocketTranscriptionSession(
      {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Partial tail provider"),
        endpointUrl: "wss://speech.example.test/stream",
        auth: { type: "none" },
        finalization: {
          ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().finalization,
          timeoutMs: 1_000,
        },
      },
      "",
    );
    const segments: string[] = [];
    session.setInterimResultCallback((segment) => segments.push(segment));
    await session.onRecordingStart(16_000);
    socketSend.mockImplementation(async (message: string | number[]) => {
      if (message !== JSON.stringify({ type: "stop" })) return;
      const listener = addListener.mock.calls[0]?.[0];
      listener?.({
        type: "Text",
        data: JSON.stringify({ type: "final", text: "Hello" }),
      });
      listener?.({
        type: "Text",
        data: JSON.stringify({ type: "partial", text: "world" }),
      });
    });

    vi.useFakeTimers();
    try {
      const finalizing = session.finalize(STOP_AUDIO);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(finalizing).resolves.toMatchObject({
        rawTranscript: "Hello world",
        warnings: [
          expect.stringContaining("did not report the end of the recording"),
        ],
      });
    } finally {
      vi.useRealTimers();
    }
    expect(segments).toEqual(["Hello"]);
  });

  it("surfaces a provider error received while waiting for finalization", async () => {
    const session = new CustomWebSocketTranscriptionSession(
      {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Stop error provider"),
        endpointUrl: "wss://speech.example.test/stream",
        auth: { type: "none" },
      },
      "",
    );
    await session.onRecordingStart(16_000);
    socketSend.mockImplementation(async (message: string | number[]) => {
      if (message !== JSON.stringify({ type: "stop" })) return;
      const listener = addListener.mock.calls[0]?.[0];
      listener?.({
        type: "Text",
        data: JSON.stringify({ type: "final", text: "Some words" }),
      });
      listener?.({
        type: "Text",
        data: JSON.stringify({
          type: "error",
          message: "model is unavailable",
        }),
      });
    });

    await expect(session.finalize(STOP_AUDIO)).resolves.toMatchObject({
      rawTranscript: "Some words",
      warnings: [
        expect.stringContaining("Custom provider error: model is unavailable"),
      ],
    });
  });

  it("treats abnormal close frames as unconfirmed even in close-only mode", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Unclean close provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
      transcriptMapping: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().transcriptMapping,
        completionEventValue: "",
      },
      finalization: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().finalization,
        completionEventValue: "",
      },
    };
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);
    socketSend.mockImplementation(async (message: string | number[]) => {
      if (message !== JSON.stringify({ type: "stop" })) return;
      addListener.mock.calls[0]?.[0]({
        type: "Text",
        data: JSON.stringify({ type: "final", text: "partial words" }),
      });
      addListener.mock.calls[0]?.[0]({
        type: "Close",
        data: { code: 1011, reason: "server error" },
      });
    });

    const result = await session.finalize(STOP_AUDIO);
    expect(result.rawTranscript).toBe("partial words");
    expect(result.warnings.join(" ")).toContain(
      "disconnected before reporting the end of the recording",
    );
  });

  it("keeps an interim-only hypothesis but does not confirm it as final", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Interim-only provider"),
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
        data: JSON.stringify({ type: "partial", text: "maybe" }),
      });
      listener?.({ type: "Text", data: JSON.stringify({ type: "done" }) });
    });

    const result = await session.finalize(STOP_AUDIO);
    expect(result.rawTranscript).toBe("maybe");
    expect(result.warnings.join(" ")).toContain(
      "did not report the end of the recording",
    );
  });

  it("settles a pending completion waiter when the session is cancelled", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Cancelled completion provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      sampleRate: 16_000,
      finalization: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().finalization,
        timeoutMs: 60_000,
      },
    };
    socketSend.mockImplementation(async () => undefined);
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);
    const finalization = session.finalize(STOP_AUDIO);
    await vi.waitFor(() => expect(socketSend).toHaveBeenCalled());
    session.cancel();

    await expect(finalization).resolves.toMatchObject({
      warnings: [expect.stringContaining("could not be confirmed")],
    });
  });

  it("cancels an in-flight send-queue wait without starting the completion timeout", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Canceled send wait provider"),
      endpointUrl: "wss://speech.example.test/stream",
      auth: { type: "none" },
      finalization: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG().finalization,
        timeoutMs: 60_000,
      },
    };
    socketSend.mockImplementation(() => new Promise<void>(() => undefined));
    const session = new CustomWebSocketTranscriptionSession(config, "");
    await session.onRecordingStart(16_000);
    const finalization = session.finalize(STOP_AUDIO);
    await vi.waitFor(() => expect(socketSend).toHaveBeenCalled());

    const canceledAt = Date.now();
    session.cancel();
    await expect(finalization).resolves.toMatchObject({
      warnings: [expect.stringContaining("could not be confirmed")],
    });
    expect(Date.now() - canceledAt).toBeLessThan(1_000);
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

    const result = await session.finalize(STOP_AUDIO);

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

    const result = await session.finalize(STOP_AUDIO);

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
