import { describe, expect, it, vi } from "vitest";
import {
  FINALIZATION_BOUNDS,
  LONGEST_PROVIDER_FINALIZE_BOUND_MS,
} from "./finalization-bounds";
import {
  finalizeFailedWarning,
  finalizeTimedOutWarning,
  isUnconfirmedSettlement,
  unconfirmedFinalizationWarning,
} from "./finalization-contract";

describe("finalization bounds", () => {
  it("keeps every provider bound inside the application's outer bound", () => {
    // The outer bound cancels the provider's own wait. A provider bound above
    // it would mean the outer guard always fires first, and the row would name
    // a timeout instead of what the provider actually did.
    expect(FINALIZATION_BOUNDS.outerMs).toBeGreaterThan(
      LONGEST_PROVIDER_FINALIZE_BOUND_MS,
    );
  });

  it("reserves time for a partial result after streaming and batch recovery", () => {
    expect(FINALIZATION_BOUNDS.recoveryReturnReserveMs).toBeGreaterThanOrEqual(
      10_000,
    );
    expect(
      FINALIZATION_BOUNDS.outerMs - FINALIZATION_BOUNDS.recoveryReturnReserveMs,
    ).toBeGreaterThanOrEqual(LONGEST_PROVIDER_FINALIZE_BOUND_MS);
  });

  it("keeps the longest provider bound below the outer bound with room left", () => {
    // Not just smaller: the outer guard has to have time to build its result
    // and reach History after the provider gives up.
    expect(
      FINALIZATION_BOUNDS.outerMs - LONGEST_PROVIDER_FINALIZE_BOUND_MS,
    ).toBeGreaterThanOrEqual(10_000);
  });

  it("gives each provider a bound that is not the old fixed timer", () => {
    // These were 3 s, 2 s, 6 s and 2 s. Each is a fixed number with no
    // relationship to what the provider needs to flush a recording.
    expect(FINALIZATION_BOUNDS.deepgramMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.assemblyAiMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.elevenLabsMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.azureMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.openAiMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.geminiMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.speechmaticsMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.sonioxMs).toBeGreaterThanOrEqual(10_000);
    expect(FINALIZATION_BOUNDS.xaiMs).toBeGreaterThanOrEqual(10_000);
  });

  it("budgets custom WebSocket send waits and completion below the outer stop bound", () => {
    expect(
      FINALIZATION_BOUNDS.customWebSocketSendMs * 2 +
        FINALIZATION_BOUNDS.customWebSocketCompletionMs,
    ).toBe(FINALIZATION_BOUNDS.customWebSocketMs);
    expect(
      FINALIZATION_BOUNDS.outerMs - FINALIZATION_BOUNDS.customWebSocketMs,
    ).toBeGreaterThanOrEqual(10_000);
  });
});

describe("finalization settlement classification", () => {
  it("treats only a provider confirmation as confirmed", () => {
    expect(isUnconfirmedSettlement("confirmed")).toBe(false);
    expect(isUnconfirmedSettlement("socket_closed")).toBe(true);
    expect(isUnconfirmedSettlement("not_open")).toBe(true);
    expect(isUnconfirmedSettlement("timeout")).toBe(true);
  });
});

describe("unconfirmedFinalizationWarning", () => {
  it("names the provider and says which text may be missing", () => {
    expect(unconfirmedFinalizationWarning("Deepgram", "timeout")).toBe(
      "Deepgram did not report the end of the recording before this app stopped waiting, so the transcript may be missing the last words.",
    );
  });

  it("distinguishes audio that was never sent from audio that was never confirmed", () => {
    expect(unconfirmedFinalizationWarning("Deepgram", "not_open")).toContain(
      "the end of the recording could not be confirmed",
    );
    expect(
      unconfirmedFinalizationWarning("Deepgram", "socket_closed"),
    ).toContain("disconnected before reporting the end of the recording");
  });

  it("never claims the transcript is complete", () => {
    for (const settlement of [
      "socket_closed",
      "not_open",
      "timeout",
    ] as const) {
      const warning = unconfirmedFinalizationWarning("Provider", settlement);
      expect(warning).toContain("may be missing the last words");
      expect(warning).not.toMatch(/complete|fully transcribed/i);
    }
  });
});

describe("finalizeTimedOutWarning", () => {
  it("names the outer bound in whole seconds", () => {
    expect(finalizeTimedOutWarning(90_000)).toBe(
      "Transcription did not finish within 90 seconds, so this transcript may be missing the last words.",
    );
  });

  it("rounds a sub-second bound rather than printing a fraction", () => {
    expect(finalizeTimedOutWarning(500)).toContain("within 1 seconds");
  });
});

describe("finalizeFailedWarning", () => {
  it("keeps the provider message when it is present", () => {
    expect(finalizeFailedWarning(new Error("sidecar timed out"))).toContain(
      "sidecar timed out",
    );
  });

  it("falls back to a translated message when the error message is empty", () => {
    expect(finalizeFailedWarning(new Error(""))).toContain("unknown error");
  });

  it("uses the catalog key for the empty-error fallback", () => {
    vi.stubGlobal("navigator", { languages: ["pt-BR"], language: "pt-BR" });
    try {
      expect(finalizeFailedWarning(new Error(""))).toContain(
        "erro desconhecido",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps only the first line when the reason contains a bare carriage return", () => {
    expect(finalizeFailedWarning(new Error("first\rsecond"))).toBe(
      "Transcription failed: first.",
    );
  });

  it("does not double the reason's terminal period", () => {
    expect(finalizeFailedWarning(new Error("model failed to load."))).toBe(
      "Transcription failed: model failed to load.",
    );
  });

  it("caps a long reason so an error payload cannot fill the row", () => {
    const long = "x".repeat(500);
    const out = finalizeFailedWarning(new Error(long));
    const reason = out
      .replace(/^Transcription failed: /u, "")
      .replace(/\.$/u, "");
    expect(reason.length).toBeLessThanOrEqual(240);
    expect(reason.endsWith("...")).toBe(true);
  });

  it("keeps only the first line when the reason contains a line feed", () => {
    expect(finalizeFailedWarning(new Error("first\nsecond"))).toBe(
      "Transcription failed: first.",
    );
  });
});
