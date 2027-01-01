import { describe, expect, it } from "vitest";
import {
  asPasteError,
  isPartialTypingPaste,
  pasteFailureMessage,
} from "./paste-error.utils";

describe("paste error routing", () => {
  it("narrows both kinds the paste command reports", () => {
    expect(asPasteError({ kind: "partial_typing", detail: "stopped" })).toEqual(
      {
        kind: "partial_typing",
        detail: "stopped",
      },
    );
    expect(
      asPasteError({ kind: "nothing_delivered", detail: "blocked" }),
    ).toEqual({ kind: "nothing_delivered", detail: "blocked" });
  });

  it("leaves anything else alone", () => {
    expect(asPasteError(new Error("boom"))).toBeNull();
    expect(asPasteError("boom")).toBeNull();
    expect(asPasteError(null)).toBeNull();
    expect(asPasteError({ kind: "other" })).toBeNull();
  });

  it("separates a partial delivery from a retryable failure", () => {
    expect(isPartialTypingPaste({ kind: "partial_typing", detail: "" })).toBe(
      true,
    );
    expect(
      isPartialTypingPaste({ kind: "nothing_delivered", detail: "" }),
    ).toBe(false);
    expect(isPartialTypingPaste(new Error("boom"))).toBe(false);
  });

  it("reports the detail, and falls back for an unknown rejection", () => {
    expect(
      pasteFailureMessage({
        kind: "partial_typing",
        detail: "typed 3 then blocked",
      }),
    ).toBe("typed 3 then blocked");
    expect(pasteFailureMessage(new Error("boom"))).toBe("Error: boom");
  });
});
