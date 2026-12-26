import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const logger = vi.hoisted(() => ({
  info: vi.fn(),
  verbose: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  stopwatch: vi.fn(),
}));

vi.mock("../utils/log.utils", () => ({
  getLogger: () => logger,
  redactQueryParamValues: (url: string) => url,
}));

const secureFetchMock = vi.hoisted(() =>
  vi.fn(
    async () =>
      new Response(JSON.stringify({ token: "single-use-token" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
  ),
);

vi.mock("../utils/secure-fetch.utils", () => ({
  secureFetch: secureFetchMock,
}));

vi.mock("../store", () => ({ getAppState: () => ({}) }));

vi.mock("../utils/user.utils", () => ({
  getMyUserPreferences: () => ({}),
}));

// The pending queue is module-private, so it is observed through the one value
// that tracks it. `drainSamples` receives the same counter object the session
// mutates on every accepted chunk, so holding a reference to it here is a
// read-only window onto how much audio is being held -- not a way to change it.
const queueCounters: { value: number }[] = [];
vi.mock("./audio-buffer.utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./audio-buffer.utils")>();
  return {
    ...actual,
    drainSamples: (
      pending: Float32Array[],
      counter: { value: number },
      target: number,
    ) => {
      queueCounters.push(counter);
      return actual.drainSamples(pending, counter, target);
    },
  };
});

const createdSockets: FakeWebSocket[] = [];

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  url: string;
  sent: string[] = [];
  throwOnClose = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    createdSockets.push(this);
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  send(data: string | ArrayBufferView | Blob) {
    if (typeof data === "string") this.sent.push(data);
  }

  close() {
    if (this.throwOnClose) throw new Error("socket close failed");
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code: 1000 });
  }
}

import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import { ElevenLabsTranscriptionSession } from "./elevenlabs-transcription-session";

/** 20 ms of 16 kHz audio: exactly one minimum-sized chunk. */
const chunk = () => new Float32Array(320).fill(0.5);

/**
 * The socket the session most recently constructed.
 *
 * Every caller has just waited for `createdSockets` to grow, so an empty read
 * here means the wait timed out. That was `createdSockets.at(-1)!`, which handed
 * the next line `undefined` and surfaced as a `TypeError` on `.open()` naming
 * neither the timeout nor the socket.
 */
const latestSocket = (): FakeWebSocket => {
  const socket = createdSockets.at(-1);
  if (!socket) {
    throw new Error("Expected the session to have constructed a WebSocket");
  }
  return socket;
};

/**
 * The sample counter the most recently constructed queue writes to.
 *
 * No queue yet is a real state -- the session has not created one -- and reads
 * as 0 retained samples. What is not a real state is a non-empty list whose
 * last entry has gone missing, which is what the previous `at(-1)!.value`
 * asserted away with a forbidden non-null assertion.
 */
const latestQueueValue = (): number => {
  if (queueCounters.length === 0) return 0;
  const counter = queueCounters.at(-1);
  if (!counter) {
    throw new Error(
      `Expected a sample counter in a list of ${queueCounters.length}`,
    );
  }
  return counter.value;
};

const startSession = async () => {
  const session = new ElevenLabsTranscriptionSession("test-key");
  const started = session.onRecordingStart(16000);
  await vi.waitFor(() => expect(createdSockets.length).toBeGreaterThan(0));
  const socket = latestSocket();
  socket.open();
  socket.onmessage?.({
    data: JSON.stringify({ message_type: "session_started" }),
  });
  await started;
  return { session, socket };
};

/** Samples currently held in the pending queue. */
const retainedSamples = () => latestQueueValue();

describe("ElevenLabs audio retention across a socket close", () => {
  beforeEach(() => {
    createdSockets.length = 0;
    queueCounters.length = 0;
    secureFetchMock.mockClear();
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not log raw provider transcript events", async () => {
    logger.verbose.mockClear();
    const { session, socket } = await startSession();
    const transcript = "private transcript phrase";

    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: transcript,
      }),
    });

    expect(JSON.stringify(logger.verbose.mock.calls)).not.toContain(transcript);
    session.cleanup();
  });

  it("sends queued audio once the socket is open", async () => {
    // The control: the queue really is a queue, and it really does drain, so a
    // retained-samples assertion below is measuring retention and not a queue
    // that never held anything.
    const { session, socket } = await startSession();
    expect(retainedSamples()).toBe(0);
    session.writeAudioChunk(chunk());
    expect(socket.sent.length).toBeGreaterThan(0);
    expect(retainedSamples()).toBe(0);
  });

  it("waits for session_started after the WebSocket opens", async () => {
    const session = new ElevenLabsTranscriptionSession("test-key");
    const started = session.onRecordingStart(16000);
    await vi.waitFor(() => expect(createdSockets.length).toBeGreaterThan(0));
    const socket = latestSocket();
    expect(socket.readyState).toBe(FakeWebSocket.CONNECTING);

    session.writeAudioChunk(chunk());
    socket.open();

    let settled = false;
    void started.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);

    socket.onmessage?.({
      data: JSON.stringify({ message_type: "session_started" }),
    });
    await started;

    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    expect(socket.sent).toEqual([]);
    session.writeAudioChunk(chunk());
    expect(socket.sent.length).toBeGreaterThan(0);
  });

  it("aborts pending provider startup and closes the WebSocket", async () => {
    const controller = new AbortController();
    const session = new ElevenLabsTranscriptionSession("test-key");
    const started = session.onRecordingStart(16000, controller.signal);
    await vi.waitFor(() => expect(createdSockets.length).toBeGreaterThan(0));
    const socket = latestSocket();

    expect(secureFetchMock).toHaveBeenCalledWith(
      "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
      expect.objectContaining({ signal: controller.signal }),
    );

    controller.abort(new Error("startup timed out"));

    await expect(started).rejects.toThrow("startup timed out");
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("clears retained audio even when WebSocket close throws", async () => {
    const { session, socket } = await startSession();
    session.writeAudioChunk(new Float32Array(1700).fill(0.5));
    expect(retainedSamples()).toBe(100);

    socket.readyState = FakeWebSocket.CONNECTING;
    session.writeAudioChunk(chunk());
    expect(retainedSamples()).toBe(420);
    socket.throwOnClose = true;

    expect(() => session.cleanup()).not.toThrow();

    expect(retainedSamples()).toBe(0);
  });

  it("stops retaining audio once the socket has gone away", async () => {
    // Nothing in this session ever opens a second socket, so audio queued after
    // a close has no destination: `flushPendingSamples` returns immediately
    // because the socket is not OPEN, and `cleanup` already ran. Every chunk
    // pushed here used to stay in `pendingChunks` for the rest of the
    // recording -- hours of audio, never sent, held in the app's own heap.
    const { session, socket } = await startSession();
    session.writeAudioChunk(chunk());
    socket.close();
    expect(retainedSamples()).toBe(0);

    for (let i = 0; i < 200; i += 1) session.writeAudioChunk(chunk());

    expect(retainedSamples()).toBe(0);
    expect(socket.sent.length).toBe(1);
  });

  it("still finalizes with a transcript after the socket closed", async () => {
    // Dropping the audio must not strand the finalize path: a recording that
    // lost its socket has to return whatever text arrived, not hang on a
    // timeout for a socket that is gone.
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({ message_type: "partial_transcript", text: "hi" }),
    });
    socket.close();
    session.writeAudioChunk(chunk());

    const result = await session.finalize({ samples: [], sampleRate: 16000 });
    expect(result.rawTranscript).toContain("hi");
    // The text survives, and the row no longer claims the provider finished
    // the recording: with its socket gone, it could not have.
    expect(result.warnings).toEqual([
      "ElevenLabs was no longer connected when the recording stopped, so the end of the recording could not be confirmed and the transcript may be missing the last words.",
    ]);
  });

  it("surfaces a provider error received after session_started as a failed transcription", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "error",
        error: "account access revoked",
      }),
    });

    const result = await session.finalize({ samples: [], sampleRate: 16000 });
    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toEqual([
      "ElevenLabs finalization failed: account access revoked",
    ]);
  });

  it("keeps committed text when a provider error arrives later", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "committed_transcript",
        text: "heard before rejection",
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({ message_type: "error", error: "quota exceeded" }),
    });

    const result = await session.finalize({ samples: [], sampleRate: 16000 });
    expect(result.rawTranscript).toBe("heard before rejection");
    expect(result.warnings).toEqual([
      "ElevenLabs finalization failed: quota exceeded",
    ]);
  });

  it("preserves partial text and a warning when the provider fails during finalization", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "unfinished words",
      }),
    });
    const finalizing = session.finalize({ samples: [], sampleRate: 16000 });
    socket.onmessage?.({
      data: JSON.stringify({ message_type: "error", error: "quota exceeded" }),
    });
    const result = await finalizing;
    expect(result.rawTranscript).toBe("unfinished words");
    expect(result.warnings).toEqual([
      "ElevenLabs finalization failed: quota exceeded",
    ]);
  });

  it("preserves partial text and a warning when the provider fails", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "unfinished words",
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({ message_type: "error", error: "quota exceeded" }),
    });

    const result = await session.finalize({ samples: [], sampleRate: 16000 });
    expect(result.rawTranscript).toBe("unfinished words");
    expect(result.warnings).toEqual([
      "ElevenLabs finalization failed: quota exceeded",
    ]);
  });
});

/** Samples in one base64 PCM16 payload, as the session builds it. */
const sampleCount = (base64: string): number =>
  Buffer.from(base64, "base64").byteLength / 2;

/** The last message the session sent, decoded. */
const lastSent = (socket: FakeWebSocket): Record<string, unknown> => {
  const frame = socket.sent.at(-1);
  if (frame === undefined) throw new Error("Expected a sent frame");
  return JSON.parse(frame) as Record<string, unknown>;
};

describe("ElevenLabs stop ordering (issue #398)", () => {
  beforeEach(() => {
    createdSockets.length = 0;
    queueCounters.length = 0;
    secureFetchMock.mockClear();
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const sendCommitted = (socket: FakeWebSocket, text: string) => {
    socket.onmessage?.({
      data: JSON.stringify({ message_type: "committed_transcript", text }),
    });
  };

  it("commits the queued tail instead of leaving it in the app", async () => {
    const { session, socket } = await startSession();
    // A partial chunk: 10 ms is held back by the 20 ms minimum, so a stop has
    // to force it out or the last words never leave the app.
    session.writeAudioChunk(new Float32Array(160).fill(0.5));
    expect(socket.sent).toEqual([]);

    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    await Promise.resolve();

    // Two frames: the tail, committed, then the closing commit that asks for
    // whatever the server still holds. Audio left in the queue at stop is the
    // words nobody hears.
    expect(socket.sent.length).toBe(2);
    const tail = JSON.parse(socket.sent[0]!) as Record<string, unknown>;
    expect(tail.message_type).toBe("input_audio_chunk");
    expect(tail.commit).toBe(true);
    expect(tail.audio_base_64).not.toBe("");
    // 10 ms of audio is under the 20 ms minimum chunk. The tail is sent as it
    // is, not padded with silence, because the padding would be part of the
    // committed recording.
    expect(sampleCount(tail.audio_base_64 as string)).toBe(160);

    sendCommitted(socket, "the last words");
    await expect(pending).resolves.toMatchObject({
      rawTranscript: "the last words",
      warnings: [],
    });
  });

  it("sends one closing commit when the last audio chunk already went out", async () => {
    const { session, socket } = await startSession();
    // A whole minimum-sized chunk goes out on write, so at stop there is no
    // audio left to flush.
    session.writeAudioChunk(chunk());
    socket.sent.length = 0;

    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    await Promise.resolve();

    expect(socket.sent.length).toBe(1);
    expect(lastSent(socket)).toMatchObject({
      message_type: "input_audio_chunk",
      audio_base_64: "",
      commit: true,
      sample_rate: 16000,
    });

    sendCommitted(socket, "committed at stop");
    await pending;
  });

  it("waits for the committed transcript instead of resolving at the commit", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "held",
      }),
    });

    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    // The commit is on the wire but the server has not answered for it. This
    // is the gap where a finalize that returned here dropped the last words.
    expect(socket.sent.length).toBeGreaterThan(0);
    expect(settled).toBe(false);

    sendCommitted(socket, "held words");
    await expect(pending).resolves.toMatchObject({
      rawTranscript: "held words",
      warnings: [],
    });
  });

  it("returns immediately when there is nothing left to commit", async () => {
    const { session, socket } = await startSession();
    // Everything was already committed while the user spoke, so there is no
    // partial and no queued audio.
    sendCommitted(socket, "already final");
    socket.sent.length = 0;

    await expect(
      session.finalize({ samples: [], sampleRate: 16000 }),
    ).resolves.toMatchObject({
      rawTranscript: "already final",
      warnings: [],
    });
  });

  it("takes a corrected partial's own commit as the end of the wait", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "I scream",
      }),
    });
    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    // The commit corrects the first word. The partial is still that segment's
    // text, so the commit answers the wait immediately; before this, the
    // partial looked uncommitted and the stop ran out its bound.
    sendCommitted(socket, "Ice cream.");

    // Resolves on the commit, not on the bound: a warning here would mean the
    // stop waited the full timeout for words it already had.
    await expect(pending).resolves.toMatchObject({
      rawTranscript: "Ice cream.",
      warnings: [],
    });
  });

  it("replaces a partial with the committed transcript of the same words", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "hello",
      }),
    });
    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    sendCommitted(socket, "Hello there.");

    await expect(pending).resolves.toMatchObject({
      rawTranscript: "Hello there.",
      warnings: [],
    });
  });

  it("keeps reporting unsent audio when a stop is repeated after the socket went", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "half",
      }),
    });
    socket.close();
    socket.readyState = FakeWebSocket.CLOSED;

    const first = await session.finalize({ samples: [], sampleRate: 16000 });
    expect(first.warnings).toHaveLength(1);

    // There is still no evidence the tail arrived, so a retried stop must
    // report the same warning rather than a clean transcript.
    await expect(
      session.finalize({ samples: [], sampleRate: 16000 }),
    ).resolves.toMatchObject({
      rawTranscript: first.rawTranscript,
      warnings: first.warnings,
    });
  });

  it("bounds the wait with the shared ElevenLabs bound, not 6 s", async () => {
    vi.useFakeTimers();
    const { session } = await startSession();
    session.writeAudioChunk(new Float32Array(160).fill(0.5));

    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    await vi.advanceTimersByTimeAsync(6000);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(FINALIZATION_BOUNDS.elevenLabsMs - 6000);
    // No text arrived, so the row has no transcript to keep, only the warning.
    await expect(pending).resolves.toMatchObject({
      rawTranscript: null,
      warnings: [
        "ElevenLabs did not report the end of the recording before this app stopped waiting, so the transcript may be missing the last words.",
      ],
    });
  });

  it("waits for audio that was sent as a normal chunk", async () => {
    const { session, socket } = await startSession();
    // One full chunk goes out while the user is still speaking, so at stop the
    // local queue is empty. The server has still not answered it, and the words
    // it carries are not in any committed transcript yet.
    session.writeAudioChunk(chunk());
    socket.sent.length = 0;

    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    // Closing here returned an empty, warning-free transcript while the words
    // the user already spoke were still on the server.
    expect(socket.sent.length).toBe(1);
    expect(settled).toBe(false);

    sendCommitted(socket, "words from the sent chunk");
    await expect(pending).resolves.toMatchObject({
      rawTranscript: "words from the sent chunk",
      warnings: [],
    });
  });

  it("reports a partial left at stop as unconfirmed when the socket closes", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "held",
      }),
    });
    // Nothing was written, so no audio is outstanding, but the server is
    // holding a partial it never committed. A close now loses those words.
    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    socket.close();

    const result = await pending;
    // The empty closing commit carries no audio, so it cannot make the partial
    // final, and the row must say the text may be incomplete.
    expect(result.rawTranscript).toBe("held");
    expect(result.warnings).toEqual([
      "ElevenLabs disconnected before reporting the end of the recording, so the transcript may be missing the last words.",
    ]);
  });

  it("does not stop at the first committed segment when audio is still outstanding", async () => {
    const { session, socket } = await startSession();
    sendCommitted(socket, "first utterance.");
    session.writeAudioChunk(chunk());

    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    let settled = false;
    void pending.then(() => {
      settled = true;
    });

    // A commit for the utterance that ended before the stop. The audio this
    // stop sent is still unanswered, so settling here would close the socket
    // over the words that have not come back.
    sendCommitted(socket, "left over from the first utterance.");
    await Promise.resolve();
    expect(settled).toBe(false);

    // The commit that answers the audio the stop sent ends the wait.
    sendCommitted(socket, "the last words.");
    await expect(pending).resolves.toMatchObject({
      warnings: [],
    });
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("does not let a second stop answer before the first is confirmed", async () => {
    const { session, socket } = await startSession();
    session.writeAudioChunk(new Float32Array(160).fill(0.5));

    const first = session.finalize({ samples: [], sampleRate: 16000 });
    await Promise.resolve();

    // The second stop arrives while the first is still waiting for the
    // committed transcript: nothing is confirmed yet, so it must wait too.
    let secondSettled = false;
    const second = session
      .finalize({ samples: [], sampleRate: 16000 })
      .then((outcome) => {
        secondSettled = true;
        return outcome;
      });
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    sendCommitted(socket, "the very last words");

    await expect(first).resolves.toMatchObject({
      rawTranscript: "the very last words",
      warnings: [],
    });
    await expect(second).resolves.toMatchObject({
      rawTranscript: "the very last words",
      warnings: [],
    });
    // The first stop sent the tail and the closing commit; the second must not
    // send another commit for audio that has already gone.
    expect(
      socket.sent.filter((raw) => JSON.parse(raw).commit === true),
    ).toHaveLength(2);
  });

  it("does not launder an unconfirmed stop into a confirmed second one", async () => {
    const { session, socket } = await startSession();
    session.writeAudioChunk(new Float32Array(160).fill(0.5));

    const first = session.finalize({ samples: [], sampleRate: 16000 });
    socket.close();

    const firstResult = await first;
    expect(firstResult.warnings).toEqual([
      "ElevenLabs disconnected before reporting the end of the recording, so the transcript may be missing the last words.",
    ]);

    // The retry must report what the first stop proved, not a clean transcript.
    const second = await session.finalize({ samples: [], sampleRate: 16000 });
    expect(second).toMatchObject({
      rawTranscript: firstResult.rawTranscript,
      warnings: firstResult.warnings,
    });
  });

  it("reports a socket close during finalization as unconfirmed and keeps the text", async () => {
    const { session, socket } = await startSession();
    socket.onmessage?.({
      data: JSON.stringify({
        message_type: "partial_transcript",
        text: "kept",
      }),
    });
    // Queued audio keeps the finalize waiting for its commit, which is the
    // window the socket closes in.
    session.writeAudioChunk(new Float32Array(160).fill(0.5));
    const pending = session.finalize({ samples: [], sampleRate: 16000 });
    socket.close();

    const result = await pending;
    expect(result.rawTranscript).toBe("kept");
    expect(result.warnings).toEqual([
      "ElevenLabs disconnected before reporting the end of the recording, so the transcript may be missing the last words.",
    ]);
  });
});
