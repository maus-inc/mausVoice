import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InterimResultCallback,
  TranscriptionSession,
} from "../types/transcription-session.types";

const verbose = vi.hoisted(() => vi.fn());

vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ verbose }),
}));

import { instrumentStreamingSession } from "./streaming-session-metrics";

const makeSession = () => {
  let callback: InterimResultCallback | null = null;
  const session: TranscriptionSession = {
    onRecordingStart: vi.fn(async () => undefined),
    finalize: vi.fn(async () => ({
      rawTranscript: "recognized words",
      metadata: {},
      warnings: [],
    })),
    cleanup: vi.fn(),
    supportsStreaming: () => true,
    writeAudioChunk: vi.fn(),
    setInterimResultCallback: (next) => {
      callback = next;
    },
  };
  return { session, getCallback: () => callback };
};

describe("instrumentStreamingSession", () => {
  beforeEach(() => verbose.mockClear());

  it("records startup, first audio, first transcript, and stop-to-result timings without content", async () => {
    const { session, getCallback } = makeSession();
    const instrumented = instrumentStreamingSession(session, "deepgram");
    const onTranscript = vi.fn();

    instrumented.setInterimResultCallback(onTranscript);
    await instrumented.onRecordingStart(16_000);
    instrumented.writeAudioChunk?.(new Float32Array(320), 0);
    instrumented.writeAudioChunk?.(new Float32Array(320), 320);
    getCallback()?.("private transcript content");
    const result = await instrumented.finalize({
      samples: [],
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("recognized words");
    expect(onTranscript).toHaveBeenCalledWith("private transcript content");
    expect(verbose.mock.calls.map(([event]) => event)).toEqual([
      "[Transcription timing] session_ready",
      "[Transcription timing] first_audio_chunk_received",
      "[Transcription timing] first_transcript_update",
      "[Transcription timing] stop_to_transcript_result",
    ]);
    const transcriptLog = verbose.mock.calls.find(
      ([event]) => event === "[Transcription timing] first_transcript_update",
    );
    expect(transcriptLog?.[1]).toMatchObject({
      provider: "deepgram",
      takeId: expect.any(String),
      segmentCharacters: "private transcript content".length,
    });
    const takeIds = verbose.mock.calls.map(([, fields]) => fields.takeId);
    expect(new Set(takeIds)).toEqual(new Set([takeIds[0]]));
    expect(JSON.stringify(verbose.mock.calls)).not.toContain(
      "private transcript content",
    );
    expect(verbose.mock.calls[1]?.[1]).toMatchObject({ chunkSamples: 320 });
  });

  it("records startup and finalization failures without swallowing errors", async () => {
    const { session } = makeSession();
    const start = session.onRecordingStart;
    const finalize = session.finalize;
    vi.mocked(start).mockRejectedValueOnce(new Error("connection refused"));
    const instrumented = instrumentStreamingSession(
      session,
      "custom-websocket",
    );

    await expect(instrumented.onRecordingStart(16_000)).rejects.toThrow(
      "connection refused",
    );
    expect(verbose.mock.calls[0]?.[0]).toBe(
      "[Transcription timing] session_start_failed",
    );

    vi.mocked(finalize).mockRejectedValueOnce(
      new Error("final transcript timeout"),
    );
    await expect(
      instrumented.finalize({ samples: [], sampleRate: 16_000 }),
    ).rejects.toThrow("final transcript timeout");
    expect(verbose.mock.calls[1]?.[0]).toBe(
      "[Transcription timing] stop_to_transcript_failure",
    );
  });
});
