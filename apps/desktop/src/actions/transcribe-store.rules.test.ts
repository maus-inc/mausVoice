import { describe, expect, it } from "vitest";
import {
  getRecordingDurationMs,
  shouldPersistAudioSnapshot,
} from "./transcribe-store.rules";

describe("captured recording duration", () => {
  it.each([16000, 44100, 48000])("uses sample count at %s Hz", (rate) => {
    expect(getRecordingDurationMs(rate * 10, rate)).toBe(10_000);
  });

  it("rounds milliseconds without requiring an audio snapshot", () => {
    expect(getRecordingDurationMs(100, 44100)).toBe(2);
  });

  it.each([0, -1, NaN, Infinity, -Infinity, 0.5, Number.MAX_VALUE])(
    "rejects invalid sample count %s",
    (count) => expect(getRecordingDurationMs(count, 16000)).toBeNull(),
  );

  it.each([
    0,
    -16000,
    NaN,
    Infinity,
    -Infinity,
    Number.MIN_VALUE,
    0.5,
    16000.5,
    0x80000000,
    0x100000000,
  ])("rejects invalid or overflowing timing at rate %s", (rate) =>
    expect(getRecordingDurationMs(16000, rate)).toBeNull(),
  );

  it("does not turn a sub-millisecond capture into a zero-duration sample", () => {
    expect(getRecordingDurationMs(1, 48000)).toBeNull();
  });
});

describe("audio snapshot persistence for a failed transcription", () => {
  const capture = {
    rate: 16000,
    sampleCount: 16000 * 12,
    transcriptionFailed: true,
  };

  it("keeps the recording when the user opted in to keeping failed audio", () => {
    expect(
      shouldPersistAudioSnapshot({ ...capture, preserveAudioOnFailure: true }),
    ).toBe(true);
  });

  it("drops the recording when the user did not opt in", () => {
    expect(
      shouldPersistAudioSnapshot({ ...capture, preserveAudioOnFailure: false }),
    ).toBe(false);
  });

  it("keeps a successful recording without asking the opt-in", () => {
    expect(
      shouldPersistAudioSnapshot({
        ...capture,
        transcriptionFailed: false,
        preserveAudioOnFailure: false,
      }),
    ).toBe(true);
  });

  it("refuses an empty capture even when the user opted in", () => {
    expect(
      shouldPersistAudioSnapshot({
        ...capture,
        sampleCount: 0,
        preserveAudioOnFailure: true,
      }),
    ).toBe(false);
  });

  it.each([0, -16000, 16000.5, 0x80000000])(
    "refuses a recording rate of %s even when the user opted in",
    (rate) =>
      expect(
        shouldPersistAudioSnapshot({
          ...capture,
          rate,
          preserveAudioOnFailure: true,
        }),
      ).toBe(false),
  );
});
