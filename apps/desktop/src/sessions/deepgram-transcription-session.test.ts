import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sockets = vi.hoisted(() => [] as MockSocket[]);
const logger = vi.hoisted(() => ({
  error: vi.fn(),
  verbose: vi.fn(),
  warning: vi.fn(),
}));

class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readonly protocols: string | string[] | undefined;
  readyState = MockWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly send = vi.fn((data: string | ArrayBufferView | Blob) => {
    // Audio frames are PCM16, so two bytes per sample.
    this.frames.push(
      typeof data === "string"
        ? data
        : `audio:${Math.round((data as { byteLength: number }).byteLength / 2)}`,
    );
  });
  /** Every frame in send order, audio as `audio:<samples>`. */
  readonly frames: string[] = [];
  throwOnClose = false;
  readonly close = vi.fn(() => {
    if (this.throwOnClose) throw new Error("socket close failed");
    this.readyState = MockWebSocket.CLOSED;
  });

  constructor(url: string | URL, protocols?: string | string[]) {
    this.url = String(url);
    this.protocols = protocols;
    sockets.push(this);
  }
}

type MockSocket = InstanceType<typeof MockWebSocket>;

vi.mock("../store", () => ({ getAppState: () => ({}) }));
vi.mock("../utils/deepgram.utils", () => ({
  buildDeepgramWebSocketUrl: () => "wss://deepgram.example.test",
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => logger,
  redactQueryParamValues: (value: string) => value,
}));
vi.mock("../utils/prompt.utils", () => ({
  buildProviderVocabulary: () => ({ terms: [], warning: null }),
  collectDictionaryEntries: () => [],
  DEEPGRAM_KEYTERM_BUDGET: 100,
}));
vi.mock("../utils/user.utils", () => ({
  loadMyEffectiveDictationLanguage: vi.fn().mockResolvedValue("en-US"),
}));

import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import { DeepgramTranscriptionSession } from "./deepgram-transcription-session";

const waitForSocket = async (): Promise<MockSocket> => {
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0];
  if (!socket) throw new Error("Expected Deepgram to create a WebSocket");
  return socket;
};

beforeEach(() => {
  sockets.length = 0;
  vi.stubGlobal("WebSocket", MockWebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Deepgram provider startup cancellation", () => {
  it("closes a pending WebSocket and rejects startup with the abort reason", async () => {
    const session = new DeepgramTranscriptionSession("api-key");
    const controller = new AbortController();
    const reason = new DOMException(
      "Provider startup timed out",
      "TimeoutError",
    );
    const startup = session.onRecordingStart(16_000, controller.signal);
    const socket = await waitForSocket();

    controller.abort(reason);

    await expect(startup).rejects.toBe(reason);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(socket.readyState).toBe(MockWebSocket.CLOSED);
  });

  it("settles aborted startup when WebSocket close throws", async () => {
    const session = new DeepgramTranscriptionSession("api-key");
    const controller = new AbortController();
    const reason = new Error("startup canceled");
    const startup = session.onRecordingStart(16_000, controller.signal);
    const socket = await waitForSocket();
    socket.throwOnClose = true;

    controller.abort(reason);

    await expect(startup).rejects.toBe(reason);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(() => session.cleanup()).not.toThrow();
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("falls back when the socket closes before the provider session is ready", async () => {
    const session = new DeepgramTranscriptionSession("api-key");
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: {
        mode: "api",
        provider: "deepgram",
        apiKeyId: "deepgram-key",
        apiKeyValue: "api-key",
        transcriptionModel: null,
        warnings: [],
      },
    });
    const socket = await waitForSocket();

    socket.readyState = MockWebSocket.CLOSED;
    socket.onclose?.({ code: 1006, reason: "connection lost" } as CloseEvent);

    await expect(startup).resolves.toBeUndefined();
    expect(session.supportsStreaming()).toBe(false);
    await expect(
      session.finalize({ samples: new Float32Array(), sampleRate: 16_000 }),
    ).resolves.toMatchObject({
      rawTranscript: null,
      warnings: [expect.stringContaining("Deepgram streaming could not start")],
    });
    session.cleanup();
  });

  it("closes an established provider socket when the session is cleaned up", async () => {
    const session = new DeepgramTranscriptionSession("api-key");
    const startup = session.onRecordingStart(16_000);
    const socket = await waitForSocket();

    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    await expect(startup).resolves.toBeUndefined();

    session.cleanup();

    expect(socket.close).toHaveBeenCalledOnce();
    expect(socket.readyState).toBe(MockWebSocket.CLOSED);
  });
});

describe("Deepgram rejection after startup has settled", () => {
  /** Opens the socket and resolves startup, so the session is live. */
  const startLiveSession = async () => {
    const session = new DeepgramTranscriptionSession("api-key");
    const startup = session.onRecordingStart(16_000);
    const socket = await waitForSocket();
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    await expect(startup).resolves.toBeUndefined();
    return { session, socket };
  };

  const sendServerError = (socket: MockSocket, message: string) => {
    socket.onmessage?.({
      data: JSON.stringify({ type: "Error", message }),
    } as MessageEvent);
  };

  it("does not log raw provider transcript events", async () => {
    logger.verbose.mockClear();
    const { session, socket } = await startLiveSession();
    const transcript = "private transcript phrase";

    socket.onmessage?.({
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript }] },
      }),
    } as MessageEvent);

    const logged = JSON.stringify(logger.verbose.mock.calls);
    expect(logged).not.toContain(transcript);
    expect(logged).toContain("Final transcript received, length:");
    session.cleanup();
  });

  it("surfaces the rejection as a failed finalization instead of a warning-free empty result", async () => {
    const { session, socket } = await startLiveSession();

    // Startup is already settled when Deepgram rejects the session; only
    // logging this would let finalize return "" with no warnings, bypassing
    // failed-audio recovery.
    sendServerError(socket, "account access revoked");

    const result = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toEqual([
      expect.stringContaining("account access revoked"),
    ]);
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it("keeps the transcript that accumulated before a late rejection", async () => {
    const { session, socket } = await startLiveSession();

    socket.onmessage?.({
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        channel: { alternatives: [{ transcript: "hello there" }] },
      }),
    } as MessageEvent);
    sendServerError(socket, "socket quota exceeded");

    const result = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("hello there");
    expect(result.warnings).toEqual([
      expect.stringContaining("socket quota exceeded"),
    ]);
  });

  it("settles an in-flight finalize as a failure when the rejection closes the socket", async () => {
    const { session, socket } = await startLiveSession();

    const finalizePromise = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    // The class-level finalize awaits startup before streaming finalize sends
    // CloseStream, so the frame arrives after a microtask.
    await vi.waitFor(() =>
      expect(socket.send).toHaveBeenCalledWith(
        JSON.stringify({ type: "CloseStream" }),
      ),
    );

    sendServerError(socket, "credentials revoked");
    socket.onclose?.({
      code: 1008,
      reason: "invalid credentials",
    } as CloseEvent);

    const result = await finalizePromise;
    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toEqual([
      expect.stringContaining("credentials revoked"),
    ]);
  });
});

describe("Deepgram stop ordering (issue #398)", () => {
  /** Opens the socket and resolves startup, so the session is live. */
  const startLiveSession = async () => {
    const session = new DeepgramTranscriptionSession("api-key");
    const startup = session.onRecordingStart(16_000);
    const socket = await waitForSocket();
    socket.readyState = MockWebSocket.OPEN;
    socket.onopen?.({} as Event);
    await expect(startup).resolves.toBeUndefined();
    return { session, socket };
  };

  const sendResults = (
    socket: MockSocket,
    transcript: string,
    options: {
      isFinal?: boolean;
      speechFinal?: boolean;
      start?: number;
      duration?: number;
    } = {},
  ) => {
    socket.onmessage?.({
      data: JSON.stringify({
        type: "Results",
        is_final: options.isFinal ?? true,
        speech_final: options.speechFinal ?? false,
        start: options.start,
        duration: options.duration,
        channel: { alternatives: [{ transcript }] },
      }),
    } as MessageEvent);
  };

  const sendMetadata = (socket: MockSocket) => {
    socket.onmessage?.({
      data: JSON.stringify({ type: "Metadata", request_id: "closing" }),
    } as MessageEvent);
  };

  const sentTypes = (socket: MockSocket): string[] =>
    socket.frames.map((frame) => {
      if (frame.startsWith("audio:")) return "audio";
      try {
        return (JSON.parse(frame) as { type?: string }).type ?? "unknown";
      } catch {
        return "audio";
      }
    });

  it("flushes the final sub-chunk samples before Finalize and CloseStream", async () => {
    const { session, socket } = await startLiveSession();
    socket.frames.length = 0;

    // Ten milliseconds of audio is under the 20 ms minimum chunk, so an
    // ordinary flush holds it back. That is the tail of a recording: the last
    // words are usually a partial chunk, and a stop that does not force it out
    // leaves them queued in the app instead of on the wire.
    session.writeAudioChunk(new Float32Array(160));
    expect(socket.frames).toEqual([]);

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());

    // Finalize first, because it makes the server process the audio it holds;
    // CloseStream alone leaves the tail to socket teardown.
    expect(sentTypes(socket)).toEqual(["audio", "Finalize", "CloseStream"]);
    // The tail went out before the control frames. A forced flush pads a
    // sub-minimum chunk to the 20 ms floor at 16 kHz (320 samples), which is
    // silence after the real 160, not a dropped sample.
    expect(socket.frames[0]).toBe("audio:320");

    socket.onmessage?.({
      data: JSON.stringify({ type: "Metadata", duration: 3.1 }),
    } as MessageEvent);
    await pending;
  });

  it("keeps a newer partial when a delayed final for earlier audio arrives", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "first phrase", {
      isFinal: true,
      start: 0,
      duration: 1,
    });
    sendResults(socket, "newer phrase still arriving", {
      isFinal: false,
      start: 2,
    });
    sendResults(socket, "second phrase", {
      isFinal: true,
      start: 1.1,
      duration: 0.6,
    });

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());
    sendMetadata(socket);

    await expect(pending).resolves.toMatchObject({
      rawTranscript: "first phrase second phrase newer phrase still arriving",
      warnings: [],
    });
  });

  it("keeps the final Results that arrive after CloseStream", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "hello there", { isFinal: true, speechFinal: true });

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());

    // The words the user said last are what the server only emits once the
    // stream is closed. Resolving before this arrived is the reported bug.
    sendResults(socket, "and the last words", {
      isFinal: true,
      speechFinal: true,
    });
    sendMetadata(socket);

    await expect(pending).resolves.toMatchObject({
      rawTranscript: "hello there and the last words",
      warnings: [],
    });
  });

  it("keeps waiting when a delayed speech_final arrives after the stop", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "first utterance", {
      isFinal: true,
      speechFinal: true,
    });

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());

    // A pause endpoint for an utterance that already ended. It proves nothing
    // about the audio this stop just sent, and closing the socket here is how
    // the words that follow it disappear.
    sendResults(socket, "delayed pause endpoint", {
      isFinal: true,
      speechFinal: true,
    });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    sendResults(socket, "and the last words", {
      isFinal: true,
      speechFinal: true,
    });
    sendMetadata(socket);

    await expect(pending).resolves.toMatchObject({
      rawTranscript:
        "first utterance delayed pause endpoint and the last words",
      warnings: [],
    });
  });

  it("treats the closing Metadata summary as the server confirming the stream", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "buffered words", {
      isFinal: true,
      speechFinal: false,
    });

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());

    // A short recording can end without any speech_final, so the summary
    // object is the last thing that proves the server read the whole stream.
    socket.onmessage?.({
      data: JSON.stringify({ type: "Metadata", request_id: "abc" }),
    } as MessageEvent);

    await expect(pending).resolves.toMatchObject({
      rawTranscript: "buffered words",
      warnings: [],
    });
  });

  it("replaces a partial with the final Results that carry the same words", async () => {
    const { session, socket } = await startLiveSession();
    socket.onmessage?.({
      data: JSON.stringify({
        type: "Results",
        is_final: false,
        channel: { alternatives: [{ transcript: "the last" }] },
      }),
    } as MessageEvent);

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());
    sendResults(socket, "The last words.", { speechFinal: true });
    socket.onmessage?.({
      data: JSON.stringify({ type: "Metadata" }),
    } as MessageEvent);

    await expect(pending).resolves.toMatchObject({
      rawTranscript: "The last words.",
      warnings: [],
    });
  });

  it("keeps the confirmation when the closing Metadata and the close land together", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "buffered words", { isFinal: true });

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());

    // The server sends Metadata and then closes the socket, which is the order
    // Kilo Code asked about. `onSettledClose` must not overtake the summary
    // that already confirmed the stream. The close is delivered in the same
    // tick, before the Metadata handler's microtasks have run.
    socket.onmessage?.({
      data: JSON.stringify({ type: "Metadata", request_id: "abc" }),
    } as MessageEvent);
    socket.readyState = MockWebSocket.CLOSED;
    socket.onclose?.({ code: 1000, reason: "" } as CloseEvent);
    const record = vi.spyOn(
      Object.getPrototypeOf(session) as object,
      "finalize" as never,
    );
    void record;

    await expect(pending).resolves.toMatchObject({
      rawTranscript: "buffered words",
      warnings: [],
    });
  });

  it("reports a socket close during finalization as unconfirmed and keeps the text", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "words before the drop");

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(socket.send).toHaveBeenCalled());
    socket.onclose?.({ code: 1006, reason: "network lost" } as CloseEvent);

    const result = await pending;
    expect(result.rawTranscript).toBe("words before the drop");
    expect(result.warnings).toEqual([
      "Deepgram disconnected before reporting the end of the recording, so the transcript may be missing the last words.",
    ]);
  });

  it("keeps a Results message that lands in the same tick as the closing Metadata", async () => {
    const { session, socket } = await startLiveSession();
    // Both messages arrive in one delivery burst. The last words are in the
    // Results, and the Metadata that ends the wait arrives behind them. A
    // transcript captured when the Metadata was parsed, rather than when the
    // stop settles, would drop the words the user said last.
    socket.onmessage?.({
      data: JSON.stringify({
        type: "Results",
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: "the very last words" }] },
      }),
    } as MessageEvent);

    const pending = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() =>
      expect(socket.frames.some((f) => f.includes("CloseStream"))).toBe(true),
    );
    sendMetadata(socket);

    await expect(pending).resolves.toMatchObject({
      rawTranscript: "the very last words",
      warnings: [],
    });
  });

  it("keeps the first stop's answer when a second stop arrives", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "settled once", { isFinal: true, speechFinal: true });

    const first = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    // The stop has to be on the wire before the server can answer it.
    await vi.waitFor(() =>
      expect(socket.frames.some((f) => f.includes("CloseStream"))).toBe(true),
    );
    sendMetadata(socket);
    const firstResult = await first;

    // A second stop can arrive from a retried handler or a double click. It
    // must report what the first one proved, not a fresh unconfirmed state,
    // and it must not re-open or re-close the socket.
    const second = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });

    expect(firstResult).toMatchObject({
      rawTranscript: "settled once",
      warnings: [],
    });
    expect(second).toMatchObject({
      rawTranscript: "settled once",
      warnings: [],
    });
    expect(socket.frames.filter((f) => f.includes("CloseStream"))).toHaveLength(
      1,
    );
  });

  it("does not claim confirmation from a second stop that overtakes the first", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "still waiting", { isFinal: true, speechFinal: true });

    const first = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() =>
      expect(socket.frames.some((f) => f.includes("CloseStream"))).toBe(true),
    );

    // The second stop arrives while the first is still waiting for the closing
    // Metadata. Nothing has been confirmed yet, so it must keep waiting on the
    // same promise rather than hand back `confirmed`.
    let secondSettled = false;
    const second = session
      .finalize({ samples: new Float32Array(), sampleRate: 16_000 })
      .then((r) => {
        secondSettled = true;
        return r;
      });
    // Give anything that could settle the second stop the chance to run.
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 50));
    expect(secondSettled).toBe(false);
    expect(sockets).toHaveLength(1);

    sendMetadata(socket);
    await vi.waitFor(() => expect(secondSettled).toBe(true));
    await expect(first).resolves.toMatchObject({ warnings: [] });
    await expect(second).resolves.toMatchObject({
      rawTranscript: "still waiting",
      warnings: [],
    });
    expect(socket.frames.filter((f) => f.includes("CloseStream"))).toHaveLength(
      1,
    );
  });

  it("reports a timeout, not confirmation, when a stop is repeated after the bound", async () => {
    vi.useFakeTimers();
    try {
      const { session } = await startLiveSession();
      const first = session.finalize({
        samples: new Float32Array(),
        sampleRate: 16_000,
      });
      await vi.advanceTimersByTimeAsync(FINALIZATION_BOUNDS.deepgramMs);
      const firstResult = await first;
      expect(firstResult.warnings).toHaveLength(1);

      // The retry must surface the same timeout: a later `confirmed` would drop
      // the incomplete-finalization warning the row depends on.
      await expect(
        session.finalize({ samples: new Float32Array(), sampleRate: 16_000 }),
      ).resolves.toMatchObject({ warnings: firstResult.warnings });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the unconfirmed warning when a second stop follows a failed one", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "spoken before the drop");

    const first = session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    await vi.waitFor(() =>
      expect(socket.frames.some((f) => f.includes("CloseStream"))).toBe(true),
    );
    socket.onclose?.({ code: 1006, reason: "network lost" } as CloseEvent);
    const firstResult = await first;
    expect(firstResult.warnings).toHaveLength(1);

    // The retry must not launder the failure into a clean transcript.
    const second = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });

    expect(second).toMatchObject({
      rawTranscript: "spoken before the drop",
      warnings: firstResult.warnings,
    });
  });

  it("reports a socket that is already gone as unsent audio", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "partial session");
    socket.close();
    socket.readyState = MockWebSocket.CLOSED;

    const result = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("partial session");
    expect(result.warnings).toEqual([
      "Deepgram was no longer connected when the recording stopped, so the end of the recording could not be confirmed and the transcript may be missing the last words.",
    ]);
  });

  it("still releases the session when the stop finds the socket already gone", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "partial session");
    // CONNECTING rather than OPEN: not gone, but unable to take the tail, which
    // is the state a stop can still leave a socket in.
    socket.readyState = MockWebSocket.CONNECTING;
    const closeCallsBefore = socket.close.mock.calls.length;

    await session.finalize({ samples: new Float32Array(), sampleRate: 16_000 });

    // The stop reports the audio as unsent, and still closes what it can: a
    // socket left CONNECTING holds the session open for good otherwise.
    expect(socket.close.mock.calls.length).toBeGreaterThan(closeCallsBefore);
    expect(socket.readyState).toBe(MockWebSocket.CLOSED);
  });

  it("keeps reporting unsent audio when a stop is repeated after the socket went", async () => {
    const { session, socket } = await startLiveSession();
    sendResults(socket, "half a sentence");
    socket.close();
    socket.readyState = MockWebSocket.CLOSED;

    const first = await session.finalize({
      samples: new Float32Array(),
      sampleRate: 16_000,
    });
    expect(first.warnings).toHaveLength(1);

    // A retried stop must not turn "the end was never sent" into a clean
    // transcript: there is still no evidence the words arrived.
    await expect(
      session.finalize({ samples: new Float32Array(), sampleRate: 16_000 }),
    ).resolves.toMatchObject({
      rawTranscript: first.rawTranscript,
      warnings: first.warnings,
    });
  });

  it("waits the shared Deepgram bound rather than 3 s, then reports the timeout", async () => {
    vi.useFakeTimers();
    try {
      const { session, socket } = await startLiveSession();
      const pending = session.finalize({
        samples: new Float32Array(),
        sampleRate: 16_000,
      });
      await vi.advanceTimersByTimeAsync(3000);

      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      // Past the old bound: a provider that needs longer is still allowed to
      // finish, which is what a slow but healthy connection looks like.
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(FINALIZATION_BOUNDS.deepgramMs - 3000);
      const result = await pending;
      expect(result.rawTranscript).toBeNull();
      expect(result.warnings).toEqual([
        "Deepgram did not report the end of the recording before this app stopped waiting, so the transcript may be missing the last words.",
      ]);
      expect(socket.readyState).toBe(MockWebSocket.CLOSED);
    } finally {
      vi.useRealTimers();
    }
  });
});
