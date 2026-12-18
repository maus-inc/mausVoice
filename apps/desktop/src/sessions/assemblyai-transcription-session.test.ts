import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";

vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
    stopwatch: vi.fn(),
  }),
}));

const createdSockets: FakeWebSocket[] = [];

/**
 * When set, the next socket closes on its first turn instead of opening, and
 * fires no `error`. That is the shape the spec allows for a failed handshake --
 * a proxy answering with a 4xx, a captive portal, a dropped SYN -- and the one
 * `close`-without-`error` path the startup promise has to survive.
 */
let closeInsteadOfOpen = false;
let sendBeginOnOpen = true;

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  url: string;
  sent: string[] = [];
  closeCalls = 0;
  throwOnClose = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    createdSockets.push(this);
    queueMicrotask(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      if (closeInsteadOfOpen) {
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.({ code: 1006 });
        return;
      }
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
      if (sendBeginOnOpen) {
        this.onmessage?.({ data: JSON.stringify({ type: "Begin" }) });
      }
    });
  }

  send(data: string | ArrayBufferView | Blob) {
    if (this.readyState === FakeWebSocket.CONNECTING)
      throw new DOMException("Socket not open", "InvalidStateError");
    if (this.readyState !== FakeWebSocket.OPEN) return;
    if (typeof data === "string") {
      this.sent.push(data);
    } else {
      this.sent.push(String(data));
    }
  }

  close() {
    this.closeCalls += 1;
    if (this.throwOnClose) throw new Error("socket close failed");
    if (this.readyState >= FakeWebSocket.CLOSING) return;
    this.readyState = FakeWebSocket.CLOSING;
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({ code: 1000 });
    });
  }
}

import {
  AssemblyAITranscriptionSession,
  startAssemblyAIStreaming,
} from "./assemblyai-transcription-session";

const flushMicrotasks = async () => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};

describe("AssemblyAITranscriptionSession finalize contract", () => {
  beforeEach(() => {
    createdSockets.length = 0;
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("surfaces a provider error received after Begin as a failed transcription", async () => {
    const session = new AssemblyAITranscriptionSession("test-key");
    await session.onRecordingStart(16000);
    const socket = createdSockets.at(-1);
    expect(socket).toBeTruthy();

    socket?.onmessage?.({
      data: JSON.stringify({ type: "Error", error: "account access revoked" }),
    });

    const result = await session.finalize({
      samples: [],
      sampleRate: 16000,
    });
    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toEqual([
      "AssemblyAI finalization failed: account access revoked",
    ]);
  });

  it("keeps an accumulated transcript when a provider error arrives later", async () => {
    const session = new AssemblyAITranscriptionSession("test-key");
    await session.onRecordingStart(16000);
    const socket = createdSockets.at(-1);
    expect(socket).toBeTruthy();

    socket?.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: true,
        turn_order: 0,
        transcript: "heard before rejection",
      }),
    });
    socket?.onmessage?.({
      data: JSON.stringify({ type: "Error", error: "quota exceeded" }),
    });

    const result = await session.finalize({
      samples: [],
      sampleRate: 16000,
    });
    expect(result.rawTranscript).toBe("heard before rejection");
    expect(result.warnings).toEqual([
      "AssemblyAI finalization failed: quota exceeded",
    ]);
  });

  it("preserves partial text and a warning when the provider fails during finalization", async () => {
    const session = new AssemblyAITranscriptionSession("test-key");
    await session.onRecordingStart(16000);
    const socket = createdSockets.at(-1);
    socket?.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: false,
        turn_order: 0,
        transcript: "unfinished words",
      }),
    });
    const finalizing = session.finalize({ samples: [], sampleRate: 16000 });
    socket?.onmessage?.({
      data: JSON.stringify({ type: "Error", error: "quota exceeded" }),
    });
    const result = await finalizing;
    expect(result.rawTranscript).toBe("unfinished words");
    expect(result.warnings).toEqual([
      "AssemblyAI finalization failed: quota exceeded",
    ]);
  });

  it("preserves partial text and a warning when the provider fails", async () => {
    const session = new AssemblyAITranscriptionSession("test-key");
    await session.onRecordingStart(16000);
    const socket = createdSockets.at(-1);
    socket?.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: false,
        turn_order: 0,
        transcript: "unfinished words",
      }),
    });
    socket?.onmessage?.({
      data: JSON.stringify({ type: "Error", error: "quota exceeded" }),
    });

    const result = await session.finalize({ samples: [], sampleRate: 16000 });
    expect(result.rawTranscript).toBe("unfinished words");
    expect(result.warnings).toEqual([
      "AssemblyAI finalization failed: quota exceeded",
    ]);
  });

  it("retains the latest partial for the first turn when no final turn arrives", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;
    for (const transcript of ["hello", "hello world"]) {
      socket.onmessage?.({
        data: JSON.stringify({
          type: "Turn",
          end_of_turn: false,
          turn_order: 0,
          transcript,
        }),
      });
    }
    const result = session.finalize();
    // A socket close with no Terminal turn is the provider failing to confirm,
    // so the text survives with a warning rather than resolving empty.
    socket.close();
    await expect(result).resolves.toMatchObject({
      transcript: "hello world",
      settlement: "socket_closed",
    });
  });

  it("replaces a partial with its final turn before retaining the next turn", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;
    for (const turn of [
      { turn_order: 0, end_of_turn: false, transcript: "first partial" },
      { turn_order: 0, end_of_turn: true, transcript: "first final" },
      { turn_order: 1, end_of_turn: false, transcript: "second partial" },
      { turn_order: 1, end_of_turn: false, transcript: "second latest" },
    ]) {
      socket.onmessage?.({ data: JSON.stringify({ type: "Turn", ...turn }) });
    }
    const result = session.finalize();
    socket.close();
    await expect(result).resolves.toMatchObject({
      transcript: "first final second latest",
      settlement: "socket_closed",
    });
  });

  it("returns the accumulated turn transcript instead of 'session was not established'", async () => {
    const session = new AssemblyAITranscriptionSession("test-key");
    await session.onRecordingStart(16000);
    const socket = createdSockets.at(-1);
    expect(socket).toBeTruthy();

    // Server delivers a completed turn.
    socket?.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: true,
        turn_order: 0,
        transcript: "hello world",
      }),
    });
    await flushMicrotasks();

    const finalizePromise = session.finalize({
      samples: [],
      sampleRate: 16000,
    });
    await flushMicrotasks();

    // The Terminate frame must have gone out over the still-open socket.
    expect(socket?.sent.some((raw) => raw.includes("Terminate"))).toBe(true);

    // The `Termination` message is the server saying it finished the session.
    socket?.onmessage?.({
      data: JSON.stringify({
        type: "Termination",
        audio_duration_seconds: 12,
      }),
    });
    const result = await finalizePromise;

    expect(result.warnings).toEqual([]);
    expect(result.rawTranscript).toBe("hello world");
    expect(result.metadata.transcriptionMode).toBe("api");
  });
});

describe("AssemblyAI stop ordering (issue #398)", () => {
  beforeEach(() => {
    createdSockets.length = 0;
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends the buffered tail before Terminate", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;
    // Audio written in the same turn as the stop is still queued when finalize
    // starts, which is exactly the tail a stop has to flush.
    session.writeAudioChunk(new Float32Array(3200));
    socket.sent.length = 0;

    const pending = session.finalize();
    await flushMicrotasks();

    const terminateIndex = socket.sent.findIndex((raw) =>
      raw.includes("Terminate"),
    );
    expect(terminateIndex).toBeGreaterThan(-1);
    // Terminate is the last control frame. Audio sent after it is audio the
    // server has already finished reading.
    expect(socket.sent.length).toBe(terminateIndex + 1);

    socket.onmessage?.({ data: JSON.stringify({ type: "Termination" }) });
    await pending;
  });

  it("keeps a final turn that arrives after Terminate instead of resolving first", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;

    const pending = session.finalize();
    await flushMicrotasks();

    // The server finishes the tail only after Terminate. This is the response
    // the old 2 s timer was racing against.
    socket.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: true,
        turn_order: 0,
        transcript: "the last words",
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({ type: "Termination" }),
    });

    await expect(pending).resolves.toEqual({
      transcript: "the last words",
      settlement: "confirmed",
    });
  });

  it("does not let a second stop answer before the first is confirmed", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;

    const first = session.finalize();
    await flushMicrotasks();
    expect(socket.sent.some((raw) => raw.includes("Terminate"))).toBe(true);

    // The second stop arrives while the first is still waiting for the
    // Termination message: nothing is confirmed yet, so it must wait too.
    let secondSettled = false;
    const second = session.finalize().then((outcome) => {
      secondSettled = true;
      return outcome;
    });
    await flushMicrotasks();
    expect(secondSettled).toBe(false);

    socket.onmessage?.({ data: JSON.stringify({ type: "Termination" }) });

    await expect(first).resolves.toEqual({
      transcript: "",
      settlement: "confirmed",
    });
    await expect(second).resolves.toEqual({
      transcript: "",
      settlement: "confirmed",
    });
  });

  it("does not launder an unconfirmed stop into a confirmed second one", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;

    const first = session.finalize();
    await flushMicrotasks();
    // The socket goes before Termination, so the first stop has no proof the
    // tail arrived. A retried stop must report that, not a clean transcript.
    socket.onclose?.({ code: 1006 });

    await expect(first).resolves.toEqual({
      transcript: "",
      settlement: "socket_closed",
    });
    await expect(session.finalize()).resolves.toEqual({
      transcript: "",
      settlement: "socket_closed",
    });
  });

  it("does not resolve on a socket close that beats the final turn", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;

    socket.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: true,
        turn_order: 0,
        transcript: "partial only",
      }),
    });

    const pending = session.finalize();
    socket.close();
    const outcome = await pending;

    // The close wins the race, so the outcome is honest about it rather than
    // claiming the provider confirmed a transcript it never finished.
    expect(outcome).toEqual({
      transcript: "partial only",
      settlement: "socket_closed",
    });
  });

  it("reports not_open when the socket is already gone at stop", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    createdSockets.at(-1)!.close();
    await flushMicrotasks();

    await expect(session.finalize()).resolves.toEqual({
      transcript: "",
      settlement: "not_open",
    });
  });

  it("keeps reporting unsent audio when a stop is repeated after the socket went", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1)!;
    socket.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: true,
        turn_order: 0,
        transcript: "half a sentence",
      }),
    });
    socket.close();
    socket.readyState = FakeWebSocket.CLOSED;

    const first = await session.finalize();
    expect(first).toMatchObject({
      transcript: "half a sentence",
      settlement: "not_open",
    });

    await expect(session.finalize()).resolves.toMatchObject({
      transcript: "half a sentence",
      settlement: "not_open",
    });
  });

  it("bounds the wait with the shared AssemblyAI bound, not a fixed 2 s", async () => {
    vi.useFakeTimers();
    const session = await startAssemblyAIStreaming("test-key", 16000, []);

    const pending = session.finalize();
    await vi.advanceTimersByTimeAsync(2000);
    // Past the old timer: the session is still waiting for the provider.
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(FINALIZATION_BOUNDS.assemblyAiMs - 2000);
    await expect(pending).resolves.toEqual({
      transcript: "",
      settlement: "timeout",
    });
    session.cleanup();
  });

  it("attaches the incomplete warning to the row and keeps the text", async () => {
    const session = new AssemblyAITranscriptionSession("test-key");
    await session.onRecordingStart(16000);
    const socket = createdSockets.at(-1)!;
    socket.onmessage?.({
      data: JSON.stringify({
        type: "Turn",
        end_of_turn: true,
        turn_order: 0,
        transcript: "unconfirmed words",
      }),
    });

    const resultPromise = session.finalize({ samples: [], sampleRate: 16000 });
    socket.close();
    const result = await resultPromise;

    expect(result.rawTranscript).toBe("unconfirmed words");
    expect(result.warnings).toEqual([
      "AssemblyAI disconnected before reporting the end of the recording, so the transcript may be missing the last words.",
    ]);
  });
});

describe("AssemblyAI streaming connection parameters", () => {
  beforeEach(() => {
    createdSockets.length = 0;
    closeInsteadOfOpen = false;
    sendBeginOnOpen = true;
    vi.stubGlobal("WebSocket", FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects when the socket closes before the session begins", async () => {
    // A promise nobody settles is the worst of the three outcomes available
    // here: `onRecordingStart` awaits it, so the session never becomes ready and
    // the caller neither starts recording nor learns that the provider is
    // unreachable. Raced against a timer rather than awaited directly, so a
    // regression reports what it did (nothing) instead of timing out the file.
    closeInsteadOfOpen = true;
    const outcome = await Promise.race([
      startAssemblyAIStreaming("test-key", 16000, []).then(
        () => "resolved",
        (error: Error) => `rejected: ${error.message}`,
      ),
      new Promise((resolve) => setTimeout(() => resolve("STILL PENDING"), 50)),
    ]);
    expect(outcome).toBe("rejected: WebSocket closed before the session began");
  });

  it("stays pending through transport open until the provider sends Begin", async () => {
    sendBeginOnOpen = false;
    let ready = false;
    const started = startAssemblyAIStreaming("test-key", 16000, []).then(
      (session) => {
        ready = true;
        return session;
      },
    );
    const socket = createdSockets.at(-1);
    if (!socket) throw new Error("Expected a connecting socket");
    expect(socket.readyState).toBe(FakeWebSocket.CONNECTING);
    await flushMicrotasks();
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    expect(ready).toBe(false);
    socket.onmessage?.({ data: JSON.stringify({ type: "Begin" }) });
    (await started).cleanup();
    expect(ready).toBe(true);
  });

  it("waits for Begin and closes the socket when startup is aborted", async () => {
    sendBeginOnOpen = false;
    const controller = new AbortController();
    const started = startAssemblyAIStreaming(
      "test-key",
      16000,
      [],
      undefined,
      controller.signal,
    );
    await flushMicrotasks();

    const socket = createdSockets.at(-1);
    expect(socket).toBeTruthy();
    expect(socket?.readyState).toBe(FakeWebSocket.OPEN);

    controller.abort(new Error("startup timed out"));

    await expect(started).rejects.toThrow("startup timed out");
    expect(socket?.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("settles aborted startup even if WebSocket close throws", async () => {
    sendBeginOnOpen = false;
    const controller = new AbortController();
    const started = startAssemblyAIStreaming(
      "test-key",
      16000,
      [],
      undefined,
      controller.signal,
    );
    await flushMicrotasks();

    const socket = createdSockets.at(-1);
    if (!socket) throw new Error("Expected AssemblyAI to create a WebSocket");
    socket.throwOnClose = true;

    controller.abort(new Error("startup canceled"));

    await expect(started).rejects.toThrow("startup canceled");
    expect(socket?.closeCalls).toBe(1);
  });

  it("still resolves normally when the socket closes after opening", async () => {
    // The other half of the same `onclose`: a close after a successful
    // handshake is the normal end of a session and must not reject.
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    expect(session).toBeTruthy();
    const socket = createdSockets.at(-1);
    expect(() => socket?.close()).not.toThrow();
    // Closing before any audio is a provider that cannot confirm the end of a
    // recording it never had, so the outcome says so instead of reading clean.
    await expect(session.finalize()).resolves.toMatchObject({
      transcript: "",
      settlement: "not_open",
    });
  });

  it("pins the universal speech model and sends keyterms when the dictionary is non-empty", async () => {
    const session = await startAssemblyAIStreaming(
      "test-key",
      16000,
      ["Soniya", "Kubernetes"],
      undefined,
    );
    const socket = createdSockets.at(-1);
    // The universal model is what supports keyterms_prompt biasing; without it
    // an account default on an older model would silently ignore the dictionary.
    expect(socket?.url).toContain("speech_model=universal-3-5-pro");
    expect(socket?.url).toContain("keyterms_prompt=");
    // The keyterms travel JSON-encoded, so decode to confirm the terms landed.
    expect(decodeURIComponent(socket?.url ?? "")).toContain("Soniya");
    session.cleanup();
  });

  it("omits keyterms_prompt when the dictionary is empty", async () => {
    const session = await startAssemblyAIStreaming("test-key", 16000, []);
    const socket = createdSockets.at(-1);
    expect(socket?.url).toContain("speech_model=universal-3-5-pro");
    expect(socket?.url).not.toContain("keyterms_prompt");
    session.cleanup();
  });
});
