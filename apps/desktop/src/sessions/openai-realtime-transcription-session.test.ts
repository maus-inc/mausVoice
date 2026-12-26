import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets = vi.hoisted(() => [] as MockSocket[]);
const secureFetch = vi.hoisted(() => vi.fn());
const nativeSocket = vi.hoisted(() => ({
  connect: vi.fn(),
  send: vi.fn(),
  disconnect: vi.fn(),
  addListener: vi.fn(),
}));
let nativeListener: ((message: unknown) => void) | null = null;

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  readonly sent: string[] = [];
  readyState = MockWebSocket.CONNECTING;
  bufferedAmount = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly send = vi.fn((data: string) => this.sent.push(data));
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

vi.mock("@tauri-apps/plugin-websocket", () => ({
  default: { connect: nativeSocket.connect },
}));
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

import { OpenAIRealtimeTranscriptionSession } from "./openai-realtime-transcription-session";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";

const sendEvent = (socket: MockSocket, event: Record<string, unknown>) => {
  socket.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
};

const waitForCommit = async (socket: MockSocket) => {
  await vi.waitFor(() =>
    expect(socket.sent.map((message) => JSON.parse(message))).toContainEqual({
      type: "input_audio_buffer.commit",
    }),
  );
};

const establish = async (model: string | null = "gpt-live-transcribe") => {
  const session = new OpenAIRealtimeTranscriptionSession(
    "secret-api-key",
    model,
  );
  const startup = session.onRecordingStart(24_000);
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  if (!socket) throw new Error("Expected OpenAI Realtime WebSocket");
  socket.readyState = MockWebSocket.OPEN;
  socket.onopen?.({} as Event);
  sendEvent(socket, { type: "session.created" });
  const update = socket.sent
    .map((message) => JSON.parse(message))
    .find((message) => message.type === "session.update");
  if (!update) throw new Error("Expected session.update");
  sendEvent(socket, { type: "session.updated" });
  await startup;
  return { session, socket, update };
};

beforeEach(() => {
  sockets.length = 0;
  nativeListener = null;
  nativeSocket.connect.mockReset();
  nativeSocket.send.mockReset().mockResolvedValue(undefined);
  nativeSocket.disconnect.mockReset().mockResolvedValue(undefined);
  nativeSocket.addListener.mockReset().mockImplementation((callback) => {
    nativeListener = callback;
    return vi.fn();
  });
  nativeSocket.connect.mockResolvedValue({
    addListener: nativeSocket.addListener,
    send: nativeSocket.send,
    disconnect: nativeSocket.disconnect,
  });
  secureFetch.mockReset().mockResolvedValue(
    new Response(
      JSON.stringify({
        value: "temporary-client-secret",
        expires_at: Math.floor(Date.now() / 1000) + 60,
      }),
      { headers: { "content-type": "application/json" } },
    ),
  );
  vi.stubGlobal("WebSocket", MockWebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("OpenAI Realtime transcription session", () => {
  it("uses a temporary client credential and waits for session configuration", async () => {
    const startup = new OpenAIRealtimeTranscriptionSession(
      "secret-api-key",
      "gpt-live-transcribe",
    ).onRecordingStart(24_000);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Expected OpenAI Realtime WebSocket");

    expect(socket.url).toBe(
      "wss://api.openai.com/v1/realtime?intent=transcription",
    );
    expect(socket.url).not.toContain("secret-api-key");
    expect(socket.protocols).toEqual([
      "realtime",
      "openai-insecure-api-key.temporary-client-secret",
    ]);
    expect(secureFetch).toHaveBeenCalledWith(
      "https://api.openai.com/v1/realtime/client_secrets",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer secret-api-key",
        }),
      }),
    );

    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    sendEvent(socket, { type: "session.created" });
    const updates = socket.sent
      .map((message) => JSON.parse(message))
      .filter((message) => message.type === "session.update");
    expect(updates).toHaveLength(1);
    const update = updates[0];
    expect(update).toMatchObject({
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: "audio/pcm", rate: 24_000 },
            transcription: { model: "gpt-live-transcribe", language: "en-US" },
            turn_detection: null,
          },
        },
      },
    });
    expect(update.session.audio.input.transcription).not.toHaveProperty(
      "prompt",
    );
    sendEvent(socket, { type: "session.updated" });
    await startup;
  });

  it("drains queued native OpenAI-compatible audio before replaying the next chunk", async () => {
    const realtimeConfig = {
      protocol: "openai-realtime" as const,
      endpointUrl: "wss://speech.example.test/realtime",
      model: "gpt-live-transcribe",
      sampleRate: 24_000 as const,
      auth: { type: "bearer" as const },
      connectionTimeoutMs: 10_000,
    };
    const session = new OpenAIRealtimeTranscriptionSession(
      "secret-api-key",
      "gpt-live-transcribe",
      realtimeConfig,
    );
    const startup = session.onRecordingStart(24_000);
    await vi.waitFor(() => expect(nativeSocket.connect).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(nativeSocket.send).toHaveBeenCalledOnce());
    nativeListener?.({
      type: "Text",
      data: JSON.stringify({ type: "session.updated" }),
    });
    await startup;

    let releaseSend!: () => void;
    nativeSocket.send.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseSend = resolve;
        }),
    );
    session.writeAudioChunk(new Float32Array(2_400));
    await vi.waitFor(() => expect(nativeSocket.send).toHaveBeenCalledTimes(2));

    let drainSettled = false;
    const draining = session.waitForAudioDrain().then((drained) => {
      drainSettled = true;
      return drained;
    });
    await Promise.resolve();
    expect(drainSettled).toBe(false);
    releaseSend();
    await expect(draining).resolves.toBe(true);
    session.cleanup();
  });

  it("configures the session on open when the initial server event is missed", async () => {
    const session = new OpenAIRealtimeTranscriptionSession(
      "secret-api-key",
      "gpt-live-transcribe",
    );
    const startup = session.onRecordingStart(24_000);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0];
    if (!socket) throw new Error("Expected OpenAI Realtime WebSocket");

    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    expect(
      socket.sent
        .map((message) => JSON.parse(message))
        .filter((message) => message.type === "session.update"),
    ).toHaveLength(1);
    sendEvent(socket, { type: "session.updated" });

    await expect(startup).resolves.toBeUndefined();
    session.cleanup();
  });

  it("bounds queued socket audio and reports backpressure instead of growing memory", async () => {
    const { session, socket } = await establish();
    socket.bufferedAmount = 600 * 1_024;
    session.writeAudioChunk(new Float32Array(2_400));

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
        .some((message) => message.type === "input_audio_buffer.append"),
    ).toBe(false);
  });

  it("clears an audio-send error after the restored chunk is successfully retried", async () => {
    const { session, socket } = await establish();
    socket.bufferedAmount = 600 * 1_024;
    session.writeAudioChunk(new Float32Array(2_400));
    socket.bufferedAmount = 0;
    session.writeAudioChunk(new Float32Array(2_400));

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await waitForCommit(socket);
    sendEvent(socket, {
      type: "input_audio_buffer.committed",
      item_id: "retry-item",
    });
    sendEvent(socket, {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "retry-item",
      transcript: "retried audio",
    });

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "retried audio",
      warnings: [],
    });
  });

  it("commits bounded audio segments during speech and exposes completed text immediately", async () => {
    const { session, socket } = await establish();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    session.writeAudioChunk(new Float32Array(72_000));

    await vi.waitFor(() =>
      expect(
        socket.sent
          .map((message) => JSON.parse(message))
          .filter((message) => message.type === "input_audio_buffer.commit"),
      ).toHaveLength(1),
    );
    sendEvent(socket, {
      type: "input_audio_buffer.committed",
      item_id: "live-item",
    });
    sendEvent(socket, {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "live-item",
      transcript: "recognized while recording",
    });
    expect(onSegment).toHaveBeenCalledWith("recognized while recording");

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "recognized while recording",
      warnings: [],
    });
  });

  it("commits PCM audio and resolves only after the completed transcription", async () => {
    const { session, socket } = await establish();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    session.writeAudioChunk(new Float32Array(2_400));

    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await waitForCommit(socket);

    sendEvent(socket, {
      type: "input_audio_buffer.committed",
      item_id: "item-1",
    });
    sendEvent(socket, {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item-1",
      transcript: "spoken words",
    });

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "spoken words",
      warnings: [],
    });
    expect(onSegment).toHaveBeenCalledWith("spoken words");
  });

  it("preserves committed-item order when completion events arrive out of order", async () => {
    const { session, socket } = await establish();
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);
    session.writeAudioChunk(new Float32Array(72_001));
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await vi.waitFor(() =>
      expect(
        socket.sent
          .map((message) => JSON.parse(message))
          .filter((message) => message.type === "input_audio_buffer.commit"),
      ).toHaveLength(2),
    );

    sendEvent(socket, {
      type: "input_audio_buffer.committed",
      item_id: "first",
    });
    sendEvent(socket, {
      type: "input_audio_buffer.committed",
      item_id: "second",
    });
    sendEvent(socket, {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "second",
      transcript: "second phrase",
    });
    expect(onSegment).not.toHaveBeenCalled();
    sendEvent(socket, {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "first",
      transcript: "first phrase",
    });

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "first phrase second phrase",
    });
    expect(onSegment.mock.calls).toEqual([["first phrase"], ["second phrase"]]);
  });

  it("redacts temporary credentials echoed in provider errors", async () => {
    const { session, socket } = await establish();
    sendEvent(socket, {
      type: "error",
      error: { message: "rejected temporary-client-secret" },
    });

    const result = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    expect(result.warnings.join(" ")).toContain("[redacted]");
    expect(result.warnings.join(" ")).not.toContain("temporary-client-secret");
  });

  it("reports an unconfirmed end when OpenAI never completes the transcription", async () => {
    const { session, socket } = await establish();
    vi.useFakeTimers();
    session.writeAudioChunk(new Float32Array(2_400));
    const finalizing = session.finalize({
      samples: new Float32Array(),
      sampleRate: 24_000,
    });
    await waitForCommit(socket);
    sendEvent(socket, {
      type: "input_audio_buffer.committed",
      item_id: "item-1",
    });
    sendEvent(socket, {
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "item-1",
      delta: "partial words",
    });

    await vi.advanceTimersByTimeAsync(FINALIZATION_BOUNDS.openAiMs);
    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "partial words",
      warnings: [expect.stringContaining("stopped waiting")],
    });
  });
});
