import { describe, expect, it } from "vitest";
import { getRecordingDurationMs } from "./transcribe-store.rules";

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
