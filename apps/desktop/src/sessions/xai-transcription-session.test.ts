import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const sockets: unknown[] = [];
  class MockSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly url: string;
    readonly headers: Record<string, string>;
    readonly sent: (string | ArrayBuffer | ArrayBufferView)[] = [];
    readyState = MockSocket.CONNECTING;
    bufferedAmount = 0;
    onopen: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    readonly send = vi.fn((data: string | ArrayBuffer | ArrayBufferView) =>
      this.sent.push(data),
    );
    readonly close = vi.fn(() => {
      this.readyState = MockSocket.CLOSED;
    });
    readonly connect = vi.fn();
    readonly waitForDrain = vi.fn(async () => true);

    constructor(url: string, headers: Record<string, string>) {
      this.url = url;
      this.headers = headers;
      sockets.push(this);
    }
  }
  return { sockets, MockSocket };
});
const { sockets, MockSocket } = mocks;
type MockSocketType = InstanceType<typeof MockSocket>;

vi.mock("./native-websocket-adapter", () => ({
  NativeWebSocketAdapter: mocks.MockSocket,
}));
vi.mock("../store", () => ({ getAppState: () => ({}) }));
vi.mock("../actions/transcribe.actions", () => ({
  transcribeAudio: vi.fn(),
}));
vi.mock("../actions/toast.actions", () => ({ showToast: vi.fn() }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    error: vi.fn(),
    info: vi.fn(),
    verbose: vi.fn(),
    warning: vi.fn(),
  }),
}));
vi.mock("../utils/user.utils", () => ({
  loadMyEffectiveDictationLanguage: vi.fn().mockResolvedValue("en-US"),
}));
vi.mock("../utils/gladia.utils", () => ({
  createStreamingResampler: vi.fn(() => ({
    process: (samples: Float32Array) => samples,
    flush: () => null,
    reset: vi.fn(),
  })),
}));

import { XaiTranscriptionSession } from "./xai-transcription-session";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import { transcribeAudio } from "../actions/transcribe.actions";

const sendEvent = (socket: MockSocketType, event: Record<string, unknown>) => {
  socket.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
};

const establish = async () => {
  const session = new XaiTranscriptionSession("  xai-secret-key  ");
  const startup = session.onRecordingStart(16_000);
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0] as MockSocketType | undefined;
  if (!socket) throw new Error("Expected xAI WebSocket");
  socket.readyState = MockSocket.OPEN;
  socket.onopen?.({} as Event);
  sendEvent(socket, { type: "transcript.created" });
  await startup;
  return { session, socket };
};

beforeEach(() => {
  sockets.length = 0;
  vi.mocked(transcribeAudio).mockReset();
  vi.stubGlobal("WebSocket", MockSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("xAI streaming transcription session", () => {
  it("authenticates with a header and waits for the provider readiness event", async () => {
    const session = new XaiTranscriptionSession("  xai-secret-key  ");
    const startup = session.onRecordingStart(16_000);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");

    const url = new URL(socket.url);
    expect(url.origin + url.pathname).toBe("wss://api.x.ai/v1/stt");
    expect(url.searchParams.get("model")).toBe("grok-voice-transcribe-2.0");
    expect(url.searchParams.get("sample_rate")).toBe("16000");
    expect(url.searchParams.get("encoding")).toBe("pcm");
    expect(url.searchParams.get("interim_results")).toBe("true");
    expect(url.searchParams.get("language")).toBe("en");
    expect(socket.url).not.toContain("xai-secret-key");
    expect(socket.headers).toEqual({ Authorization: "Bearer xai-secret-key" });

    let startupSettled = false;
    void startup.then(() => {
      startupSettled = true;
    });
    socket.readyState = MockSocket.OPEN;
    socket.onopen?.({} as Event);
    await Promise.resolve();
    expect(startupSettled).toBe(false);
    sendEvent(socket, { type: "transcript.created" });
    await expect(startup).resolves.toBeUndefined();
  });

  it("bounds startup replay on the native adapter's send queue", async () => {
    const { session, socket } = await establish();
    socket.waitForDrain.mockResolvedValueOnce(false);
    await expect(session.waitForAudioDrain()).resolves.toBe(false);
    socket.waitForDrain.mockResolvedValueOnce(true);
    await expect(session.waitForAudioDrain()).resolves.toBe(true);
    expect(socket.waitForDrain).toHaveBeenCalledWith(
      FINALIZATION_BOUNDS.customWebSocketSendMs,
    );
    session.cleanup();
  });

  it("falls back to xAI batch transcription when Realtime setup fails", async () => {
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "Recovered through xAI batch.",
      sanitizedTranscript: "Recovered through xAI batch.",
      warnings: [],
      metadata: {},
    });
    const session = new XaiTranscriptionSession("xai-secret-key");
    const transcriptionPrefsSnapshot = {
      mode: "api" as const,
      provider: "xai" as const,
      apiKeyId: "xai-take-key",
      apiKeyValue: "xai-secret-key",
      transcriptionModel: null,
      warnings: [],
    };
    const options = {
      dictationLanguage: "fr-FR",
      transcriptionPrefsSnapshot,
    };
    const startup = session.onRecordingStart(16_000, undefined, options);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");
    socket.onerror?.({} as Event);
    await startup;

    expect(session.supportsStreaming()).toBe(false);
    session.writeAudioChunk(new Float32Array(1_600), 0);
    const result = await session.finalize(
      { samples: new Float32Array(1_600), sampleRate: 16_000 },
      options,
    );

    expect(result.rawTranscript).toBe("Recovered through xAI batch.");
    expect(result.warnings).toContain(
      "xAI streaming could not start, so this recording used its batch transcription route.",
    );
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        dictationLanguage: "fr-FR",
        transcriptionPrefsSnapshot,
      }),
    );
  });

  it("uses the captured recording language instead of rereading settings", async () => {
    const session = new XaiTranscriptionSession("xai-secret-key");
    const startup = session.onRecordingStart(16_000, undefined, {
      dictationLanguage: "fr-FR",
    });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");
    expect(new URL(socket.url).searchParams.get("language")).toBe("fr");
    socket.readyState = MockSocket.OPEN;
    socket.onopen?.({} as Event);
    sendEvent(socket, { type: "transcript.created" });
    await startup;
  });

  it("does not batch-recover after a failed audio send is successfully retried", async () => {
    const transcriptionPrefsSnapshot = {
      mode: "api" as const,
      provider: "xai" as const,
      apiKeyId: "xai-key",
      apiKeyValue: "xai-secret-key",
      transcriptionModel: null,
      warnings: [],
    };
    const options = { transcriptionPrefsSnapshot };
    const session = new XaiTranscriptionSession("xai-secret-key");
    const startup = session.onRecordingStart(16_000, undefined, options);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");
    socket.readyState = MockSocket.OPEN;
    socket.onopen?.({} as Event);
    sendEvent(socket, { type: "transcript.created" });
    await startup;

    socket.send.mockImplementationOnce(() => {
      throw new Error("temporary send failure");
    });
    session.writeAudioChunk(new Float32Array(1_600).fill(0.25), 0);
    expect(socket.sent).toHaveLength(0);

    session.writeAudioChunk(new Float32Array(1_600).fill(0.25), 1_600);
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent.every((frame) => frame instanceof ArrayBuffer)).toBe(
      true,
    );

    const finalizing = session.finalize(
      { samples: new Float32Array(3_200), sampleRate: 16_000 },
      options,
    );
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    sendEvent(socket, { type: "transcript.done", text: "Recovered live." });

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "Recovered live.",
      warnings: [],
    });
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it("streams binary PCM, forwards finalized segments, and waits for transcript.done", async () => {
    const { session, socket } = await establish();
    const interim: string[] = [];
    session.setInterimResultCallback((segment) => interim.push(segment));
    session.writeAudioChunk(new Float32Array(1_600).fill(0.25), 0);
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(0));
    expect(socket.sent[0]).toBeInstanceOf(ArrayBuffer);
    expect(JSON.stringify(socket.sent)).not.toContain("xai-secret-key");

    sendEvent(socket, {
      type: "transcript.partial",
      text: "hello there",
      is_final: false,
    });
    sendEvent(socket, {
      type: "transcript.partial",
      text: "Hello there.",
      is_final: true,
      speech_final: true,
    });
    expect(interim).toEqual(["Hello there."]);

    const finalizing = session.finalize({ samples: [], sampleRate: 16_000 });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    sendEvent(socket, { type: "transcript.done", text: "Hello there." });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "Hello there.",
      warnings: [],
    });
  });

  it("does not append xAI's stitched speech-final utterance a second time", async () => {
    const { session, socket } = await establish();
    const interim: string[] = [];
    session.setInterimResultCallback((segment) => interim.push(segment));

    sendEvent(socket, {
      type: "transcript.partial",
      text: "hello there",
      is_final: true,
      speech_final: false,
    });
    sendEvent(socket, {
      type: "transcript.partial",
      text: "How are you?",
      is_final: true,
      speech_final: false,
    });
    expect(interim).toEqual([]);
    sendEvent(socket, {
      type: "transcript.partial",
      text: "Hello there. How are you?",
      is_final: true,
      speech_final: true,
    });

    expect(interim).toEqual(["Hello there. How are you?"]);
    const finalizing = session.finalize({ samples: [], sampleRate: 16_000 });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    sendEvent(socket, {
      type: "transcript.done",
      text: "Hello there. How are you?",
    });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "Hello there. How are you?",
      warnings: [],
    });
  });

  it("flushes buffered chunk-final text when completion has no speech-final event", async () => {
    const { session, socket } = await establish();
    const interim: string[] = [];
    session.setInterimResultCallback((segment) => interim.push(segment));
    sendEvent(socket, {
      type: "transcript.partial",
      text: "A final chunk.",
      is_final: true,
      speech_final: false,
    });
    expect(interim).toEqual([]);

    const finalizing = session.finalize({ samples: [], sampleRate: 16_000 });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    sendEvent(socket, {
      type: "transcript.done",
      text: "A final chunk.",
    });
    expect(interim).toEqual(["A final chunk."]);
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "A final chunk.",
      warnings: [],
    });
  });

  it("flushes committed chunk-final text when the socket closes without transcript.done", async () => {
    const { session, socket } = await establish();
    const interim: string[] = [];
    session.setInterimResultCallback((segment) => interim.push(segment));
    sendEvent(socket, {
      type: "transcript.partial",
      text: "The committed final tail.",
      is_final: true,
      speech_final: false,
    });
    expect(interim).toEqual([]);

    const finalizing = session.finalize({ samples: [], sampleRate: 16_000 });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    socket.onclose?.({ code: 1006, reason: "connection lost" } as CloseEvent);

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "The committed final tail.",
      warnings: [expect.stringContaining("could not be confirmed")],
    });
    expect(interim).toEqual(["The committed final tail."]);
  });

  it("retries an empty unconfirmed stream through the take's xAI batch route", async () => {
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "Recovered after the stream ended.",
      sanitizedTranscript: "Recovered after the stream ended.",
      warnings: [],
      metadata: {},
    });
    const prefsSnapshot = {
      mode: "api" as const,
      provider: "xai" as const,
      apiKeyId: "take-xai-key",
      apiKeyValue: "take-xai-secret",
      transcriptionModel: null,
      warnings: [],
    };
    const session = new XaiTranscriptionSession("take-xai-secret");
    const recoveredInterim: string[] = [];
    session.setInterimResultCallback((segment) =>
      recoveredInterim.push(segment),
    );
    const startup = session.onRecordingStart(16_000, undefined, {
      dictationLanguage: "en-US",
      transcriptionPrefsSnapshot: prefsSnapshot,
    });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");
    socket.readyState = MockSocket.OPEN;
    socket.onopen?.({} as Event);
    sendEvent(socket, { type: "transcript.created" });
    await startup;

    const audio = {
      samples: new Float32Array(1_600).fill(0.25),
      sampleRate: 16_000,
    };
    const finalizing = session.finalize(audio, {
      dictationLanguage: "en-US",
      transcriptionPrefsSnapshot: prefsSnapshot,
    });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    socket.readyState = MockSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);

    const result = await finalizing;
    expect(result.rawTranscript).toBe("Recovered after the stream ended.");
    expect(recoveredInterim).toEqual(["Recovered after the stream ended."]);
    expect(result.warnings).toContain(
      "xAI Realtime did not confirm a complete transcript; the same provider's batch route was tried.",
    );
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ transcriptionPrefsSnapshot: prefsSnapshot }),
    );
  });

  it("delivers recovered punctuation with the deferred committed tail", async () => {
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "Earlier. Hello.",
      sanitizedTranscript: "Earlier. Hello.",
      warnings: [],
      metadata: {},
    });
    const prefsSnapshot = {
      mode: "api" as const,
      provider: "xai" as const,
      apiKeyId: "take-xai-key",
      apiKeyValue: "take-xai-secret",
      transcriptionModel: null,
      warnings: [],
    };
    const session = new XaiTranscriptionSession("take-xai-secret");
    const recoveredInterim: string[] = [];
    session.setInterimResultCallback((segment) =>
      recoveredInterim.push(segment),
    );
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: prefsSnapshot,
    });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");
    socket.readyState = MockSocket.OPEN;
    socket.onopen?.({} as Event);
    sendEvent(socket, { type: "transcript.created" });
    await startup;
    sendEvent(socket, {
      type: "transcript.partial",
      text: "Earlier.",
      is_final: true,
      speech_final: true,
    });
    sendEvent(socket, {
      type: "transcript.partial",
      text: "Hello",
      is_final: true,
      speech_final: false,
    });

    const finalizing = session.finalize(
      { samples: new Float32Array(1_600).fill(0.2), sampleRate: 16_000 },
      { transcriptionPrefsSnapshot: prefsSnapshot },
    );
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    socket.readyState = MockSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);

    const result = await finalizing;
    expect(result.rawTranscript).toBe("Earlier. Hello.");
    expect(recoveredInterim).toEqual(["Earlier.", "Hello."]);
  });

  it("replaces a partial unconfirmed stream with same-provider batch recovery", async () => {
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "The complete recovered sentence.",
      sanitizedTranscript: "The complete recovered sentence.",
      warnings: [],
      metadata: {},
    });
    const prefsSnapshot = {
      mode: "api" as const,
      provider: "xai" as const,
      apiKeyId: "take-xai-key",
      apiKeyValue: "take-xai-secret",
      transcriptionModel: null,
      warnings: [],
    };
    const session = new XaiTranscriptionSession("take-xai-secret");
    const recoveredInterim: string[] = [];
    session.setInterimResultCallback((segment) =>
      recoveredInterim.push(segment),
    );
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: prefsSnapshot,
    });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");
    socket.readyState = MockSocket.OPEN;
    socket.onopen?.({} as Event);
    sendEvent(socket, { type: "transcript.created" });
    await startup;

    sendEvent(socket, {
      type: "transcript.partial",
      text: "The complete recovered",
      is_final: true,
      speech_final: false,
    });
    const finalizing = session.finalize(
      { samples: new Float32Array(1_600).fill(0.2), sampleRate: 16_000 },
      { transcriptionPrefsSnapshot: prefsSnapshot },
    );
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    socket.readyState = MockSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);

    const result = await finalizing;
    expect(result.rawTranscript).toBe("The complete recovered sentence.");
    expect(recoveredInterim.join("")).toBe("The complete recovered sentence.");
    expect(result.rawTranscript).not.toContain(
      "The complete recovered The complete",
    );
    expect(result.warnings).toEqual([
      "xAI Realtime did not confirm a complete transcript; the same provider's batch route was tried.",
    ]);
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ transcriptionPrefsSnapshot: prefsSnapshot }),
    );
  });

  it("keeps the streamed partial transcript when same-provider recovery fails", async () => {
    vi.mocked(transcribeAudio).mockRejectedValueOnce(
      new Error("batch unavailable"),
    );
    const prefsSnapshot = {
      mode: "api" as const,
      provider: "xai" as const,
      apiKeyId: "take-xai-key",
      apiKeyValue: "take-xai-secret",
      transcriptionModel: null,
      warnings: [],
    };
    const session = new XaiTranscriptionSession("take-xai-secret");
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: prefsSnapshot,
    });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0] as MockSocketType | undefined;
    if (!socket) throw new Error("Expected xAI WebSocket");
    socket.readyState = MockSocket.OPEN;
    socket.onopen?.({} as Event);
    sendEvent(socket, { type: "transcript.created" });
    await startup;
    sendEvent(socket, {
      type: "transcript.partial",
      text: "Streamed words",
      is_final: true,
      speech_final: false,
    });

    const finalizing = session.finalize(
      { samples: new Float32Array(1_600).fill(0.2), sampleRate: 16_000 },
      { transcriptionPrefsSnapshot: prefsSnapshot },
    );
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    socket.readyState = MockSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "Streamed words",
      warnings: expect.arrayContaining([
        "xAI Realtime did not confirm a complete transcript; the same provider's batch route was tried.",
      ]),
    });
  });

  it("marks a closed stream without transcript.done as unconfirmed", async () => {
    vi.useFakeTimers();
    const { session, socket } = await establish();
    const finalizing = session.finalize({ samples: [], sampleRate: 16_000 });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(JSON.stringify({ type: "audio.done" })),
    );
    socket.readyState = MockSocket.CLOSED;
    socket.onclose?.({ code: 1000, reason: "" } as CloseEvent);
    await expect(finalizing).resolves.toMatchObject({
      warnings: [
        expect.stringContaining("disconnected before reporting the end"),
      ],
    });
  });

  it("uses a bounded provider-specific finalization timeout", () => {
    expect(FINALIZATION_BOUNDS.xaiMs).toBeLessThan(FINALIZATION_BOUNDS.outerMs);
  });
});
