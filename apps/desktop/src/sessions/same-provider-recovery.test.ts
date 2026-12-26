import { describe, expect, it, vi } from "vitest";
import type { BatchTranscriptionSession } from "./batch-transcription-session";
import type { TranscriptionSessionResult } from "../types/transcription-session.types";
import {
  batchRecoveryFailedWarning,
  batchRecoveryTimedOutWarning,
  realtimeBatchRecoveryAttemptWarning,
  recoveryTranscriptConflictWarning,
} from "./finalization-contract";
import {
  recoveredTranscriptSuffix,
  composeRecoveredResult,
  composeRecoveryFailureResult,
  composeRecoveryTimeoutResult,
  runSameProviderRecovery,
} from "./same-provider-recovery";

const result = (
  rawTranscript: string | null,
  warnings: string[] = [],
): TranscriptionSessionResult => ({
  rawTranscript,
  metadata: { inferenceDevice: "api", transcriptionMode: "api" },
  warnings,
});

const fakeFallback = ({
  startup = async () => undefined,
  finalize = async () => result("recovered"),
}: {
  startup?: () => Promise<void>;
  finalize?: () => Promise<TranscriptionSessionResult>;
} = {}) =>
  ({
    onRecordingStart: vi.fn(startup),
    finalize: vi.fn(finalize),
    cleanup: vi.fn(),
    writeAudioChunk: vi.fn(),
  }) as unknown as BatchTranscriptionSession;

const recoveryArgs = (isCurrent: () => boolean) => ({
  audio: { samples: new Float32Array(16_000), sampleRate: 16_000 },
  sampleRate: 16_000,
  options: {},
  deadline: performance.now() + 1_000,
  signal: new AbortController().signal,
  isCurrent,
});

describe("same-provider recovery", () => {
  it("reports a timed-out startup instead of waiting past the deadline", async () => {
    const fallback = fakeFallback({
      startup: () => new Promise<void>(() => undefined),
    });

    await expect(
      runSameProviderRecovery(fallback, {
        ...recoveryArgs(() => true),
        deadline: performance.now() - 1,
      }),
    ).resolves.toEqual({ status: "timed_out" });
  });

  it("reports cancellation when the caller moved on after startup", async () => {
    const fallback = fakeFallback();

    await expect(
      runSameProviderRecovery(
        fallback,
        recoveryArgs(() => false),
      ),
    ).resolves.toEqual({ status: "cancelled" });
    expect(fallback.finalize).not.toHaveBeenCalled();
  });

  it("returns the recovered result when both steps finish in budget", async () => {
    const fallback = fakeFallback();

    await expect(
      runSameProviderRecovery(
        fallback,
        recoveryArgs(() => true),
      ),
    ).resolves.toEqual({
      status: "completed",
      value: result("recovered"),
    });
  });

  it("orders the attempt notice before the outcome warning", () => {
    expect(
      composeRecoveryTimeoutResult(
        result(null, ["streamed warning"]),
        "Deepgram",
      ).warnings,
    ).toEqual([
      realtimeBatchRecoveryAttemptWarning("Deepgram"),
      batchRecoveryTimedOutWarning("Deepgram"),
      "streamed warning",
    ]);
    expect(
      composeRecoveryFailureResult(
        result("kept", ["streamed warning"]),
        "Gladia",
      ).warnings,
    ).toEqual([
      realtimeBatchRecoveryAttemptWarning("Gladia"),
      batchRecoveryFailedWarning("Gladia"),
      "streamed warning",
    ]);
  });

  it("keeps the streamed result and both warning sets when recovery returned no text", () => {
    const streamed = result("streamed text", ["streamed warning"]);

    const { result: merged, delivered } = composeRecoveredResult({
      streamed,
      recovered: result("   ", ["recovered warning"]),
      providerLabel: "Deepgram",
      deliveredInterim: "",
      deliver: () => true,
    });

    expect(merged.rawTranscript).toBe("streamed text");
    expect(merged.warnings).toEqual([
      realtimeBatchRecoveryAttemptWarning("Deepgram"),
      "streamed warning",
      "recovered warning",
    ]);
    expect(delivered).toBe(false);
  });

  it("delivers only the unrepeated suffix and applies provider metadata", () => {
    const deliver = vi.fn(() => true);

    const { result: merged, delivered } = composeRecoveredResult({
      streamed: result("Hello"),
      recovered: result("Hello world", ["recovered warning"]),
      providerLabel: "Gladia",
      deliveredInterim: "Hello",
      deliver,
      recoveredMetadata: { modelSize: "gladia-default" },
    });

    expect(deliver).toHaveBeenCalledWith("world");
    expect(delivered).toBe(true);
    expect(merged.rawTranscript).toBe("Hello world");
    expect(merged.metadata).toMatchObject({ modelSize: "gladia-default" });
    expect(merged.warnings).toEqual([
      realtimeBatchRecoveryAttemptWarning("Gladia"),
      "recovered warning",
    ]);
  });

  it("keeps a conflicting recovery in History without replaying it", () => {
    const deliver = vi.fn(() => true);

    const { result: merged, delivered } = composeRecoveredResult({
      streamed: result("Inserted prefix"),
      recovered: result("Different replacement"),
      providerLabel: "Deepgram",
      deliveredInterim: "Inserted prefix",
      deliver,
    });

    expect(deliver).not.toHaveBeenCalled();
    expect(delivered).toBe(false);
    expect(merged.rawTranscript).toBe("Different replacement");
    expect(merged.warnings).toEqual([
      realtimeBatchRecoveryAttemptWarning("Deepgram"),
      recoveryTranscriptConflictWarning(),
    ]);
  });

  it("does not re-emit a recovery whose suffix was already delivered", () => {
    const deliver = vi.fn(() => true);

    const { delivered } = composeRecoveredResult({
      streamed: result("Hello world"),
      recovered: result("Hello world"),
      providerLabel: "Gladia",
      deliveredInterim: "Hello world",
      deliver,
    });

    expect(deliver).not.toHaveBeenCalled();
    expect(delivered).toBe(false);
  });
});

describe("recoveredTranscriptSuffix", () => {
  it("emits the whole transcript when nothing was streamed", () => {
    expect(recoveredTranscriptSuffix("", "hello world")).toEqual({
      kind: "emit",
      text: "hello world",
    });
    expect(recoveredTranscriptSuffix("   ", "hi")).toEqual({
      kind: "emit",
      text: "hi",
    });
  });

  it("emits only the unstreamed part and strips one leading separator", () => {
    expect(recoveredTranscriptSuffix("hello", "hello world")).toEqual({
      kind: "emit",
      text: "world",
    });
    expect(recoveredTranscriptSuffix("hello ", "hello world")).toEqual({
      kind: "emit",
      text: "world",
    });
    expect(recoveredTranscriptSuffix("hello", "hello\tworld")).toEqual({
      kind: "emit",
      text: "world",
    });
  });

  it("keeps newlines in the recovered suffix", () => {
    expect(recoveredTranscriptSuffix("hello", "hello\nworld")).toEqual({
      kind: "emit",
      text: "\nworld",
    });
  });

  it("flags a conflict when recovery does not continue the streamed text", () => {
    expect(recoveredTranscriptSuffix("hello", "goodbye")).toEqual({
      kind: "conflict",
    });
  });

  it("returns none when recovery adds nothing", () => {
    expect(recoveredTranscriptSuffix("hello", "hello")).toEqual({
      kind: "none",
    });
    expect(recoveredTranscriptSuffix("hello", "hello   ")).toEqual({
      kind: "none",
    });
  });

  it("trims trailing whitespace from the delivered text before comparing", () => {
    expect(recoveredTranscriptSuffix("hello   ", "hello world")).toEqual({
      kind: "emit",
      text: "world",
    });
  });
});
