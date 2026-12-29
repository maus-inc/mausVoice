import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets = vi.hoisted(() => [] as MockSocket[]);
const secureFetch = vi.hoisted(() => vi.fn());

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  readyState = MockWebSocket.CONNECTING;
  bufferedAmount = 0;
  readonly sent: (string | ArrayBuffer)[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly send = vi.fn((data: string | ArrayBuffer) => this.sent.push(data));
  readonly close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED;
  });

  constructor(url: string | URL, protocols?: string | string[]) {
    this.url = String(url);
    this.protocols = protocols;
    sockets.push(this);
  }
}

type MockSocket = InstanceType<typeof MockWebSocket>;

vi.mock("../store", () => ({ getAppState: () => ({ dictionaryEntries: [] }) }));
vi.mock("../utils/secure-fetch.utils", () => ({ secureFetch }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ error: vi.fn(), verbose: vi.fn(), warning: vi.fn() }),
}));
vi.mock("../utils/user.utils", () => ({
  loadMyEffectiveDictationLanguage: vi.fn().mockResolvedValue("en-US"),
}));
vi.mock("@maus-inc/voice-ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@maus-inc/voice-ai")>();
  return {
    ...actual,
    convertFloat32ToPCM16: vi.fn(() => new ArrayBuffer(4)),
  };
});

import {
  SonioxTranscriptionSession,
  SONIOX_LIVE_MAX_RECORDING_MS,
} from "./soniox-transcription-session";

const response = (socket: MockSocket, payload: Record<string, unknown>) => {
  socket.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
};

const startSession = async () => {
  const session = new SonioxTranscriptionSession(" long-lived-soniox-key ");
  const startup = session.onRecordingStart(48_000);
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  if (!socket) throw new Error("Expected Soniox WebSocket");
  socket.readyState = MockWebSocket.OPEN;
  socket.onopen?.({} as Event);
  await startup;
  return { session, socket };
};

beforeEach(() => {
  sockets.length = 0;
  secureFetch.mockReset().mockResolvedValue(
    new Response(JSON.stringify({ api_key: "temporary-soniox-key" }), {
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("WebSocket", MockWebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Soniox transcription session", () => {
  it("keeps recording inside the temporary credential session bound", () => {
    const session = new SonioxTranscriptionSession("api-key");
    expect(session.getMaximumRecordingDurationMs()).toBe(
      SONIOX_LIVE_MAX_RECORDING_MS,
    );
    expect(SONIOX_LIVE_MAX_RECORDING_MS).toBeLessThan(20 * 60 * 1_000);
  });

  it("mints a constrained single-use credential and configures native realtime PCM", async () => {
    const { socket } = await startSession();
    const request = secureFetch.mock.calls[0]?.[1] as RequestInit;
    expect(request.headers).toMatchObject({
      Authorization: "Bearer long-lived-soniox-key",
    });
    expect(JSON.parse(String(request.body))).toEqual({
      usage_type: "transcribe_websocket",
      expires_in_seconds: 60,
      single_use: true,
      max_session_duration_seconds: 1_200,
    });
    expect(socket.url).toBe("wss://stt-rt.soniox.com/transcribe-websocket");
    expect(socket.protocols).toEqual([
      "soniox-api-key",
      "temporary-soniox-key",
    ]);
    expect(socket.sent[0]).toBe(
      JSON.stringify({
        model: "stt-rt-v6",
        audio_format: "pcm_s16le",
        sample_rate: 48_000,
        num_channels: 1,
        language_hints: ["en"],
        enable_endpoint_detection: true,
      }),
    );
  });

  it("streams bounded audio chunks and waits for final server completion", async () => {
    const { session, socket } = await startSession();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    session.writeAudioChunk(new Float32Array(4_800));
    expect(socket.sent.some((frame) => frame instanceof ArrayBuffer)).toBe(
      true,
    );

    response(socket, {
      tokens: [
        { text: "hello ", is_final: true },
        { text: "world", is_final: false },
      ],
    });
    expect(onSegment).toHaveBeenCalledWith("hello");

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    response(socket, { tokens: [{ text: "world.", is_final: true }] });
    response(socket, { tokens: [], finished: true });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "hello world.",
      warnings: [],
    });
  });

  it("keeps a token spanning stop in one callback when the socket closes", async () => {
    const { session, socket } = await startSession();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    response(socket, { tokens: [{ text: "trans", is_final: true }] });
    expect(onSegment).not.toHaveBeenCalled();

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    expect(onSegment).not.toHaveBeenCalled();

    response(socket, { tokens: [{ text: "cription ", is_final: true }] });
    expect(onSegment.mock.calls.map(([text]) => text)).toEqual([
      "transcription",
    ]);
    socket.readyState = MockWebSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "transcription",
      warnings: [expect.stringContaining("could not be confirmed")],
    });
  });

  it("flushes the committed tail after an unconfirmed socket close", async () => {
    const { session, socket } = await startSession();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    response(socket, { tokens: [{ text: "Hello ", is_final: true }] });
    response(socket, { tokens: [{ text: "world", is_final: true }] });
    expect(onSegment.mock.calls.map(([text]) => text)).toEqual(["Hello"]);

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    expect(onSegment.mock.calls.map(([text]) => text)).toEqual(["Hello"]);

    socket.readyState = MockWebSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "Hello world",
      warnings: [expect.stringContaining("could not be confirmed")],
    });
    expect(onSegment.mock.calls.map(([text]) => text)).toEqual([
      "Hello",
      "world",
    ]);
  });

  it("flushes callback boundaries across repeated and trailing whitespace", async () => {
    const { session, socket } = await startSession();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    response(socket, {
      tokens: [{ text: "alpha \t beta\n gamma  ", is_final: true }],
    });
    expect(onSegment).toHaveBeenCalledOnce();
    expect(onSegment).toHaveBeenCalledWith("alpha \t beta\n gamma");

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    response(socket, { tokens: [], finished: true });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "alpha \t beta\n gamma",
    });
  });

  it("keeps silent sessions alive and stops the timer on finalization", async () => {
    let keepalive: (() => void) | undefined;
    const timerId = {} as ReturnType<typeof setInterval>;
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation((callback) => {
        keepalive = callback as () => void;
        return timerId;
      });
    const clearInterval = vi.spyOn(globalThis, "clearInterval");
    const { session, socket } = await startSession();
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 10_000);
    keepalive?.();
    expect(socket.sent).toContain(JSON.stringify({ type: "keepalive" }));

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    response(socket, { tokens: [], finished: true });
    await finalizing;
    expect(clearInterval).toHaveBeenCalledWith(timerId);
    interval.mockRestore();
    clearInterval.mockRestore();
  });

  it("stops audio and keepalives immediately after a provider error", async () => {
    let keepalive: (() => void) | undefined;
    const timerId = {} as ReturnType<typeof setInterval>;
    const interval = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation((callback) => {
        keepalive = callback as () => void;
        return timerId;
      });
    const clearInterval = vi.spyOn(globalThis, "clearInterval");

    try {
      const { session, socket } = await startSession();
      session.writeAudioChunk(new Float32Array(4_800));
      const sentBeforeError = socket.sent.length;

      response(socket, { error_code: 401, error_type: "invalid_token" });
      expect(clearInterval).toHaveBeenCalledWith(timerId);
      expect(socket.close).toHaveBeenCalledOnce();

      keepalive?.();
      session.writeAudioChunk(new Float32Array(4_800));
      expect(socket.sent).toHaveLength(sentBeforeError);
      session.cleanup();
    } finally {
      interval.mockRestore();
      clearInterval.mockRestore();
    }
  });

  it("preserves token-provided word spacing across responses and filters end markers", async () => {
    const { session, socket } = await startSession();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    response(socket, { tokens: [{ text: "trans", is_final: true }] });
    response(socket, {
      tokens: [{ text: "cription", is_final: true }],
    });
    response(socket, {
      tokens: [
        { text: " Hello", is_final: true },
        { text: "<end>", is_final: true },
      ],
    });

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    response(socket, { tokens: [], finished: true });

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "transcription Hello",
    });
    expect(onSegment.mock.calls.map(([text]) => text)).toEqual([
      "transcription",
      "Hello",
    ]);
  });

  it("retains a partial only for interrupted-finalization recovery", async () => {
    const { session, socket } = await startSession();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    response(socket, {
      tokens: [{ text: "unfinished words", is_final: false }],
    });
    expect(onSegment).not.toHaveBeenCalled();

    socket.readyState = MockWebSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);
    await expect(
      session.finalize({
        samples: new Float32Array(),
        sampleRate: 48_000,
      }),
    ).resolves.toMatchObject({
      rawTranscript: "unfinished words",
      warnings: [expect.stringContaining("could not be confirmed")],
    });
  });

  it("does not expose the long-lived key when token creation fails", async () => {
    secureFetch.mockRejectedValueOnce(new Error("network echoed key"));
    const session = new SonioxTranscriptionSession("long-lived-soniox-key");
    await expect(
      session.onRecordingStart(48_000, undefined, {
        transcriptionPrefsSnapshot: {
          mode: "api",
          provider: "soniox",
          apiKeyId: "soniox-key",
          apiKeyValue: "long-lived-soniox-key",
          transcriptionModel: null,
          warnings: [],
        },
      }),
    ).rejects.toThrow("Soniox credential request could not be completed");
    expect(session.supportsStreaming()).toBe(true);
    expect(sockets).toHaveLength(0);
    session.cleanup();
  });

  it("bounds queued audio and reports overflow without throwing into capture", async () => {
    const { session, socket } = await startSession();
    expect(() =>
      session.writeAudioChunk(new Float32Array(240_001)),
    ).not.toThrow();
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    response(socket, { tokens: [], finished: true });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: null,
      warnings: [expect.stringContaining("audio buffer limit was exceeded")],
    });
    expect(socket.sent.some((frame) => frame instanceof ArrayBuffer)).toBe(
      false,
    );
  });

  it("clears retryable backpressure after the restored audio is sent", async () => {
    const { session, socket } = await startSession();
    socket.bufferedAmount = 600 * 1_024;
    session.writeAudioChunk(new Float32Array(4_800));
    socket.bufferedAmount = 0;
    session.writeAudioChunk(new Float32Array(4_800));
    expect(socket.sent.some((frame) => frame instanceof ArrayBuffer)).toBe(
      true,
    );

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    response(socket, { tokens: [{ text: "recovered send", is_final: true }] });
    response(socket, { tokens: [], finished: true });

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "recovered send",
      warnings: [],
    });
  });

  it("fails closed on socket backpressure rather than growing queued audio", async () => {
    const { session, socket } = await startSession();
    socket.bufferedAmount = 600 * 1_024;
    session.writeAudioChunk(new Float32Array(4_800));
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 48_000,
    });
    await vi.waitFor(() => expect(socket.sent).toContain(""));
    response(socket, { tokens: [], finished: true });
    const result = await finalizing;
    expect(result.warnings).toContainEqual(
      expect.stringContaining("Soniox could not send captured audio"),
    );
    expect(socket.sent.some((frame) => frame instanceof ArrayBuffer)).toBe(
      false,
    );
  });
});
