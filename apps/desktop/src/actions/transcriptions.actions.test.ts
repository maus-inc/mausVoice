import { describe, expect, it } from "vitest";
import type { Transcription } from "@maus-inc/types";
import {
  isUnstyledPostProcess,
  resolveRetranscribedText,
} from "./transcriptions.actions";

const row = (transcript: string): Transcription =>
  ({ transcript }) as Transcription;

describe("retranscription keeps polished text", () => {
  it.each([
    ["a provider failure", { postProcessFailed: true }],
    ["an edit failure", { postProcessEditFailed: true }],
    ["an unsupported Local result", { postProcessUnsupportedLocal: true }],
    ["a fallback with no error", { postProcessFallback: true }],
  ])("treats %s as unstyled", (_label, metadata) => {
    expect(isUnstyledPostProcess(metadata)).toBe(true);
  });

  it("treats a fallback that recorded an error as styled", () => {
    expect(
      isUnstyledPostProcess({
        postProcessFallback: true,
        postProcessError: "x",
      }),
    ).toBe(false);
  });

  it("keeps the stored transcript when the run was unstyled", () => {
    expect(
      resolveRetranscribedText(row("Polished text."), "raw asr", true),
    ).toBe("Polished text.");
  });

  it("takes the new transcript when the run was styled", () => {
    expect(resolveRetranscribedText(row("Old text."), "new text", false)).toBe(
      "new text",
    );
  });

  it("takes the new transcript when the row held only blanks", () => {
    expect(resolveRetranscribedText(row("   "), "raw asr", true)).toBe(
      "raw asr",
    );
  });
});
