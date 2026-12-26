import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets = vi.hoisted(() => [] as MockSocket[]);
const secureFetch = vi.hoisted(() => vi.fn());
const transcribeAudio = vi.hoisted(() => vi.fn());
const loadLanguage = vi.hoisted(() => vi.fn());

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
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

  constructor(url: string | URL) {
    this.url = String(url);
    sockets.push(this);
  }
}

type MockSocket = InstanceType<typeof MockWebSocket>;

vi.mock("../store", () => ({
  getAppState: () => ({ dictionaryEntries: [] }),
}));
vi.mock("../utils/secure-fetch.utils", () => ({ secureFetch }));
vi.mock("../actions/transcribe.actions", () => ({ transcribeAudio }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    error: vi.fn(),
    info: vi.fn(),
    verbose: vi.fn(),
    warning: vi.fn(),
  }),
}));
vi.mock("../utils/user.utils", () => ({
  loadMyEffectiveDictationLanguage: loadLanguage,
}));

import {
  SpeechmaticsTranscriptionSession,
  SPEECHMATICS_LIVE_MAX_RECORDING_MS,
} from "./speechmatics-transcription-session";

const message = (socket: MockSocket, payload: Record<string, unknown>) => {
  socket.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
};

const startSession = async () => {
  const session = new SpeechmaticsTranscriptionSession(" long-lived-key ");
  const startup = session.onRecordingStart(16_000);
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  if (!socket) throw new Error("Expected Speechmatics WebSocket");
  socket.readyState = MockWebSocket.OPEN;
  socket.onopen?.({} as Event);
  expect(socket.sent[0]).toBe(
    JSON.stringify({
      message: "StartRecognition",
      audio_format: {
        type: "raw",
        encoding: "pcm_s16le",
        sample_rate: 16_000,
      },
      transcription_config: { language: "en", enable_partials: true },
    }),
  );
  message(socket, { message: "RecognitionStarted" });
  await startup;
  return { session, socket };
};

beforeEach(() => {
  sockets.length = 0;
  secureFetch.mockReset().mockResolvedValue(
    new Response(JSON.stringify({ key_value: "temporary-key" }), {
      headers: { "content-type": "application/json" },
    }),
  );
  transcribeAudio.mockReset();
  loadLanguage.mockReset().mockResolvedValue("en-US");
  vi.stubGlobal("WebSocket", MockWebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Speechmatics transcription session", () => {
  it("bounds recording below its documented 48-hour session ceiling", () => {
    const session = new SpeechmaticsTranscriptionSession("api-key");
    expect(session.getMaximumRecordingDurationMs()).toBe(
      SPEECHMATICS_LIVE_MAX_RECORDING_MS,
    );
    expect(SPEECHMATICS_LIVE_MAX_RECORDING_MS).toBeLessThan(
      48 * 60 * 60 * 1_000,
    );
  });

  it("mints a short-lived realtime credential and waits for recognition readiness", async () => {
    const session = new SpeechmaticsTranscriptionSession(" long-lived-key ");
    const startup = session.onRecordingStart(16_000);
    await vi.waitFor(() => expect(secureFetch).toHaveBeenCalledTimes(1));
    const request = secureFetch.mock.calls[0]?.[1] as RequestInit;
    expect(secureFetch.mock.calls[0]?.[0]).toBe(
      "https://mp.speechmatics.com/v1/jwts?type=rt",
    );
    expect(request.headers).toMatchObject({
      Authorization: "Bearer long-lived-key",
    });
    expect(JSON.parse(String(request.body))).toEqual({ ttl: 60 });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Expected Speechmatics WebSocket");
    expect(socket.url).toBe(
      "wss://global.rt.speechmatics.com/v2/?jwt=temporary-key",
    );
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    expect(socket.sent).toHaveLength(1);
    message(socket, { message: "RecognitionStarted" });
    await startup;
  });

  it("normalizes locale tags to Speechmatics ISO language codes", async () => {
    const { session, socket } = await startSession();
    const startRecognition = JSON.parse(String(socket.sent[0])) as {
      transcription_config: { language: string };
    };
    expect(startRecognition.transcription_config.language).toBe("en");
    session.cleanup();
  });

  it("uses batch transcription when the selected language is automatic", async () => {
    loadLanguage.mockResolvedValueOnce("auto");
    transcribeAudio.mockResolvedValueOnce({
      rawTranscript: "Detected language transcript.",
      sanitizedTranscript: "Detected language transcript.",
      warnings: [],
      metadata: {},
    });
    const session = new SpeechmaticsTranscriptionSession("api-key");
    await session.onRecordingStart(16_000, undefined, {
      dictationLanguage: "auto",
      transcriptionPrefsSnapshot: {
        mode: "api",
        provider: "speechmatics",
        apiKeyId: "speechmatics-key",
        apiKeyValue: "api-key",
        transcriptionModel: null,
        warnings: [],
      },
    });

    expect(secureFetch).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(0);
    expect(session.supportsStreaming()).toBe(false);
    const result = await session.finalize(
      { samples: new Float32Array(1_600), sampleRate: 16_000 },
      { dictationLanguage: "auto" },
    );
    expect(result.rawTranscript).toBe("Detected language transcript.");
    expect(result.warnings).toContain(
      "Speechmatics streaming could not start, so this recording used its batch transcription route.",
    );
  });

  it("buffers audio until RecognitionStarted and streams binary PCM frames", async () => {
    const session = new SpeechmaticsTranscriptionSession("api-key");
    const startup = session.onRecordingStart(16_000);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Expected Speechmatics WebSocket");
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    message(socket, { message: "RecognitionStarted" });
    await startup;
    session.writeAudioChunk(new Float32Array(1_600).fill(0.25));
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[1]).toBeInstanceOf(ArrayBuffer);
    expect((socket.sent[1] as ArrayBuffer).byteLength).toBe(3_200);
  });

  it("does not batch-recover after a failed audio send is successfully retried", async () => {
    const options = {
      transcriptionPrefsSnapshot: {
        mode: "api" as const,
        provider: "speechmatics" as const,
        apiKeyId: "speechmatics-key",
        apiKeyValue: "long-lived-key",
        transcriptionModel: null,
        warnings: [],
      },
    };
    const session = new SpeechmaticsTranscriptionSession("long-lived-key");
    const startup = session.onRecordingStart(16_000, undefined, options);
    await vi.waitFor(() => expect(secureFetch).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Expected Speechmatics WebSocket");
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    message(socket, { message: "RecognitionStarted" });
    await startup;

    socket.send.mockImplementationOnce(() => {
      throw new Error("temporary send failure");
    });
    session.writeAudioChunk(new Float32Array(1_600).fill(0.25));
    expect(socket.sent).toHaveLength(1);

    session.writeAudioChunk(new Float32Array(1_600).fill(0.25));
    expect(socket.sent).toHaveLength(3);
    expect(
      socket.sent.slice(1).every((frame) => frame instanceof ArrayBuffer),
    ).toBe(true);

    const finalizing = session.finalize(
      { samples: new Float32Array(3_200), sampleRate: 16_000 },
      options,
    );
    await vi.waitFor(() =>
      expect(socket.sent).toContain(
        JSON.stringify({ message: "EndOfStream", last_seq_no: 2 }),
      ),
    );
    message(socket, { message: "EndOfTranscript" });

    await expect(finalizing).resolves.toMatchObject({ warnings: [] });
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it("keeps provider partials replaceable and appends finalized transcript segments once", async () => {
    const { session, socket } = await startSession();
    const onFinalSegment = vi.fn();
    session.setInterimResultCallback(onFinalSegment);
    message(socket, {
      message: "AddPartialTranscript",
      metadata: { transcript: "hello there" },
    });
    message(socket, {
      message: "AddPartialTranscript",
      metadata: { transcript: "hello there today" },
    });
    expect(onFinalSegment).not.toHaveBeenCalled();

    message(socket, {
      message: "AddTranscript",
      metadata: { transcript: "Hello there today." },
    });
    expect(onFinalSegment).toHaveBeenCalledExactlyOnceWith(
      "Hello there today.",
    );

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(
        JSON.stringify({ message: "EndOfStream", last_seq_no: 0 }),
      ),
    );
    message(socket, {
      message: "AddTranscript",
      metadata: { transcript: " More words." },
    });
    message(socket, { message: "EndOfTranscript" });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "Hello there today. More words.",
      warnings: [],
    });
    expect(onFinalSegment).toHaveBeenCalledTimes(2);
  });

  it("reports the number of binary audio chunks in EndOfStream", async () => {
    const { session, socket } = await startSession();
    session.writeAudioChunk(new Float32Array(1_600));
    session.writeAudioChunk(new Float32Array(1_600));
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(
        JSON.stringify({ message: "EndOfStream", last_seq_no: 2 }),
      ),
    );
    message(socket, { message: "EndOfTranscript" });
    await finalizing;
  });

  it("keeps partial text for recovery when finalization is not confirmed", async () => {
    const { session, socket } = await startSession();
    message(socket, {
      message: "AddPartialTranscript",
      metadata: { transcript: "incomplete phrase" },
    });
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(
        JSON.stringify({ message: "EndOfStream", last_seq_no: 0 }),
      ),
    );
    socket.readyState = MockWebSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "network ended" } as CloseEvent);
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "incomplete phrase",
      warnings: [
        expect.stringContaining("disconnected before reporting the end"),
      ],
    });
  });

  it("uses Speechmatics batch transcription after Realtime startup fails", async () => {
    secureFetch.mockRejectedValueOnce(new Error("token request failed"));
    transcribeAudio.mockResolvedValueOnce({
      rawTranscript: "Recovered through batch.",
      sanitizedTranscript: "Recovered through batch.",
      warnings: [],
      metadata: {},
    });
    const session = new SpeechmaticsTranscriptionSession("api-key");
    await session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: {
        mode: "api",
        provider: "speechmatics",
        apiKeyId: "speechmatics-key",
        apiKeyValue: "api-key",
        transcriptionModel: null,
        warnings: [],
      },
    });

    expect(session.supportsStreaming()).toBe(false);
    session.writeAudioChunk(new Float32Array(1_600), 0);
    const result = await session.finalize(
      { samples: new Float32Array(1_600), sampleRate: 16_000 },
      { dictationLanguage: "en-US" },
    );

    expect(result.rawTranscript).toBe("Recovered through batch.");
    expect(result.warnings).toContain(
      "Speechmatics streaming could not start, so this recording used its batch transcription route.",
    );
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ dictationLanguage: "en-US" }),
    );
    expect(sockets).toHaveLength(0);
  });

  it("bounds queued audio and converts socket backpressure into a transcript warning", async () => {
    const { session, socket } = await startSession();
    expect(() =>
      session.writeAudioChunk(new Float32Array(240_001)),
    ).not.toThrow();
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() =>
      expect(socket.sent).toContain(
        JSON.stringify({ message: "EndOfStream", last_seq_no: 0 }),
      ),
    );
    message(socket, { message: "EndOfTranscript" });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: null,
      warnings: [expect.stringContaining("audio buffer limit was exceeded")],
    });
  });

  it("does not log or reuse the long-lived API key in the WebSocket URL", async () => {
    const { socket } = await startSession();
    expect(socket.url).not.toContain("long-lived-key");
    expect(socket.url).toContain("temporary-key");
  });
});
