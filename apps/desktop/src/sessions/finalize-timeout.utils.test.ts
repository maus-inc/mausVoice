import { describe, expect, it } from "vitest";
import { withTimeout } from "../utils/timeout.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import {
  finalizeFailedResult,
  finalizeTimeoutResult,
  isFinalizeTimeoutError,
} from "./finalize-timeout.utils";

describe("isFinalizeTimeoutError", () => {
  it("recognises the stop path's own outer bound", async () => {
    const error = await withTimeout(
      new Promise<never>(() => undefined),
      1,
      "Transcription finalize",
    ).catch((caught: unknown) => caught);

    expect(isFinalizeTimeoutError(error)).toBe(true);
  });

  it("ignores a bound produced under another label", () => {
    // Every provider and every other caller in the app builds its own bound
    // with the same `timed out after <ms>ms` wording. Only the stop path's own
    // label means the outer bound fired; matching the wording alone turned a
    // provider's timeout, whose message explains what went wrong, into an
    // empty row that only said this app gave up.
    expect(
      isFinalizeTimeoutError(
        new Error("Batch transcription timed out after 500ms"),
      ),
    ).toBe(false);
    expect(
      isFinalizeTimeoutError(
        new Error("Transcription finalize timed out after 500ms"),
      ),
    ).toBe(true);
  });

  it("does not treat a provider failure as a timeout", () => {
    // A provider rejection is a different outcome: the caller must keep the
    // provider's own message rather than replace it with the bound's.
    expect(
      isFinalizeTimeoutError(new Error("WebSocket connection failed")),
    ).toBe(false);
    expect(
      isFinalizeTimeoutError(
        new Error("AssemblyAI finalization failed: account access revoked"),
      ),
    ).toBe(false);
    expect(isFinalizeTimeoutError(undefined)).toBe(false);
    expect(isFinalizeTimeoutError("timed out after 90000ms")).toBe(false);
  });
});

describe("finalizeTimeoutResult", () => {
  it("keeps an empty transcript with a warning that names the bound", () => {
    const result = finalizeTimeoutResult(FINALIZATION_BOUNDS.outerMs);

    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toEqual([
      "Transcription did not finish within 90 seconds, so this transcript may be missing the last words.",
    ]);
  });

  it("never reports the timed-out recording as a success", () => {
    const result = finalizeTimeoutResult(2000);

    // The stop path treats an empty transcript as a recoverable failure. A
    // warning-free empty result would be stored as a completed dictation.
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings[0]).toContain("may be missing the last words");
  });
});

describe("finalizeFailedResult", () => {
  it("names the failure without claiming the audio was kept", () => {
    const result = finalizeFailedResult(
      new Error("inference timed out after 75000ms"),
    );

    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("Transcription failed");
    expect(result.warnings[0]).toContain("inference timed out after 75000ms");
    // The row can be stored without audio when the write fails, so the stored
    // warning must not promise that the recording was kept. The toast reports
    // the save outcome.
    expect(result.warnings[0]).not.toContain("recording was kept");
  });

  it("keeps one bounded line instead of a stack or a payload", () => {
    const result = finalizeFailedResult(
      new Error(`first line\n${"x".repeat(500)}`),
    );

    expect(result.warnings[0]).not.toContain("\n");
    expect(result.warnings[0].length).toBeLessThan(320);
  });

  it("handles a non-Error rejection", () => {
    const result = finalizeFailedResult("sidecar exited");

    expect(result.rawTranscript).toBeNull();
    expect(result.warnings[0]).toContain("sidecar exited");
  });
});
