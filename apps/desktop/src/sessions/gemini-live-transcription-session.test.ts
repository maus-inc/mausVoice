import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets = vi.hoisted(() => [] as MockSocket[]);
const secureFetch = vi.hoisted(() => vi.fn());

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  bufferedAmount = 0;
  readonly sent: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly send = vi.fn((data: string) => this.sent.push(data));
  readonly close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED;
  });

  constructor(url: string | URL) {
    this.url = String(url);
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
    convertFloat32ToBase64PCM16: vi.fn(() => "encoded-pcm16"),
  };
});
vi.mock("../utils/gladia.utils", () => ({
  createStreamingResampler: vi.fn(() => ({
    process: (samples: Float32Array) => samples,
    flush: () => null,
  })),
}));

import {
  GeminiLiveTranscriptionSession,
  GEMINI_LIVE_MAX_RECORDING_MS,
} from "./gemini-live-transcription-session";

const sendEvent = (socket: MockSocket, event: Record<string, unknown>) => {
  socket.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
};

const establish = async () => {
  const session = new GeminiLiveTranscriptionSession("long-lived-api-key");
  const startup = session.onRecordingStart(24_000);
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  if (!socket) throw new Error("Expected Gemini Live WebSocket");
  socket.readyState = MockWebSocket.OPEN;
  socket.onopen?.({} as Event);
  sendEvent(socket, { setupComplete: {} });
  await startup;
  return { session, socket };
};

beforeEach(() => {
  sockets.length = 0;
  secureFetch.mockReset().mockResolvedValue(
    new Response(JSON.stringify({ name: "temporary-gemini-token" }), {
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("WebSocket", MockWebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Gemini Live transcription session", () => {
  it("keeps recording below the provider's ten-minute session limit", () => {
    const session = new GeminiLiveTranscriptionSession("api-key");
    expect(session.getMaximumRecordingDurationMs()).toBe(
      GEMINI_LIVE_MAX_RECORDING_MS,
    );
    expect(GEMINI_LIVE_MAX_RECORDING_MS).toBeLessThan(10 * 60 * 1_000);
  });

  it("constrains a single-use ephemeral token and waits for setupComplete", async () => {
    const session = new GeminiLiveTranscriptionSession("long-lived-api-key");
    const startup = session.onRecordingStart(24_000);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Expected Gemini Live WebSocket");

    const tokenRequest = secureFetch.mock.calls[0]?.[1] as
      RequestInit | undefined;
    expect(tokenRequest?.headers).toMatchObject({
      "x-goog-api-key": "long-lived-api-key",
    });
    const tokenConfig = JSON.parse(String(tokenRequest?.body));
    expect(tokenConfig).toMatchObject({
      uses: 1,
      bidiGenerateContentSetup: {
        model: "models/gemini-3.5-transcribe-live",
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: {
          languageCodes: ["en-US"],
        },
      },
    });
    expect(
      tokenConfig.bidiGenerateContentSetup.inputAudioTranscription,
    ).not.toHaveProperty("customVocabulary");
    expect(socket.url).toContain("BidiGenerateContentConstrained");
    expect(socket.url).toContain("access_token=temporary-gemini-token");
    expect(socket.url).not.toContain("long-lived-api-key");

    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    const setup = socket.sent.map((message) => JSON.parse(message))[0];
    expect(setup).toMatchObject({
      setup: {
        model: "models/gemini-3.5-transcribe-live",
        generationConfig: { responseModalities: ["TEXT"] },
      },
    });
    sendEvent(socket, { setupComplete: true });
    await startup;
  });

  it("bounds queued socket audio and reports backpressure instead of growing memory", async () => {
    const { session, socket } = await establish();
    socket.bufferedAmount = 600 * 1_024;
    session.writeAudioChunk(new Float32Array(3_200));

    await expect(
      session.finalize({
        samples: new Float32Array(),
        sampleRate: 24_000,
      }),
    ).resolves.toMatchObject({
      rawTranscript: null,
      warnings: [
        expect.stringContaining("could not send the final captured audio"),
      ],
    });
    expect(
      socket.sent
        .map((message) => JSON.parse(message))
        .some((message) => message.realtimeInput?.audio),
    ).toBe(false);
  });

  it("clears a retried audio backpressure error when the restored audio is sent", async () => {
    const { session, socket } = await establish();
    socket.bufferedAmount = 600 * 1_024;
    session.writeAudioChunk(new Float32Array(3_200));
    socket.bufferedAmount = 0;
    session.writeAudioChunk(new Float32Array(3_200));
    expect(
      socket.sent
        .map((message) => JSON.parse(message))
        .some((message) => message.realtimeInput?.audio),
    ).toBe(true);

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
        realtimeInput: { audioStreamEnd: true },
      }),
    );
    sendEvent(socket, {
      serverContent: { inputTranscription: { text: "recovered send" } },
    });
    sendEvent(socket, { serverContent: { turnComplete: true } });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "recovered send",
      warnings: [
        expect.stringContaining("did not report the end of the recording"),
      ],
    });
  });

  it("streams 16 kHz PCM and sends final input end before settling the turn", async () => {
    const { session, socket } = await establish();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    session.writeAudioChunk(new Float32Array(3_200));
    const frames = socket.sent.map((message) => JSON.parse(message));
    expect(frames).toContainEqual({
      realtimeInput: {
        audio: {
          data: "encoded-pcm16",
          mimeType: "audio/pcm;rate=16000",
        },
      },
    });

    sendEvent(socket, {
      serverContent: {
        interimInputTranscription: { text: "provisional phrase" },
      },
    });
    expect(onSegment).not.toHaveBeenCalled();
    sendEvent(socket, {
      serverContent: {
        inputTranscription: { text: "final phrase" },
      },
    });
    expect(onSegment).toHaveBeenCalledWith("final phrase");

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
        realtimeInput: { audioStreamEnd: true },
      }),
    );
    sendEvent(socket, { serverContent: { turnComplete: true } });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "final phrase",
      warnings: [
        expect.stringContaining("did not report the end of the recording"),
      ],
    });
  });

  it("waits for late input-transcription frames after turnComplete", async () => {
    const { session, socket } = await establish();
    session.writeAudioChunk(new Float32Array(3_200));
    vi.useFakeTimers();
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
        realtimeInput: { audioStreamEnd: true },
      }),
    );

    sendEvent(socket, {
      serverContent: { inputTranscription: { text: "hello" } },
    });
    sendEvent(socket, { serverContent: { turnComplete: true } });
    let settled = false;
    void finalizing.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(400);
    expect(settled).toBe(false);

    sendEvent(socket, {
      serverContent: { inputTranscription: { text: "world" } },
    });
    await vi.advanceTimersByTimeAsync(499);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "hello world",
      warnings: [
        expect.stringContaining("did not report the end of the recording"),
      ],
    });
  });

  it("does not treat model turn completion as input-transcription confirmation", async () => {
    vi.useFakeTimers();
    const { session, socket } = await establish();
    session.writeAudioChunk(new Float32Array(3_200));
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
        realtimeInput: { audioStreamEnd: true },
      }),
    );
    sendEvent(socket, { serverContent: { turnComplete: true } });
    await vi.runOnlyPendingTimersAsync();
    await expect(finalizing).resolves.toMatchObject({
      warnings: [
        expect.stringContaining("did not report the end of the recording"),
      ],
    });
  });

  it("redacts temporary tokens echoed in provider error messages", async () => {
    const { session, socket } = await establish();
    sendEvent(socket, {
      error: { message: "rejected temporary-gemini-token" },
    });

    const result = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    expect(result.warnings.join(" ")).toContain("[redacted]");
    expect(result.warnings.join(" ")).not.toContain("temporary-gemini-token");
  });

  it("does not claim a confirmed stop when the server closes during finalization", async () => {
    const { session, socket } = await establish();
    session.writeAudioChunk(new Float32Array(3_200));
    sendEvent(socket, {
      serverContent: {
        interimInputTranscription: { text: "recoverable partial phrase" },
      },
    });
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
        realtimeInput: { audioStreamEnd: true },
      }),
    );
    socket.readyState = MockWebSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network lost" } as CloseEvent);

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "recoverable partial phrase",
      warnings: [expect.stringContaining("disconnected")],
    });
  });
});
