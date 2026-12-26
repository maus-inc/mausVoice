import { describe, expect, it, vi } from "vitest";

import { claimResolvedLanguage } from "./dictation-start-guards";

/** A start whose language lookup is still in flight. */
const claim = (
  overrides: {
    attempt?: number;
    currentAttempt?: number;
    survivedNoClear?: boolean;
  } = {},
) => {
  const accept = vi.fn();
  const releaseTake = vi.fn();
  const accepted = claimResolvedLanguage(
    "en-US",
    {
      attempt: overrides.attempt ?? 7,
      currentAttempt: overrides.currentAttempt ?? 7,
      survivedNoClear: overrides.survivedNoClear ?? true,
    },
    accept,
    releaseTake,
  );
  return { accepted, accept, releaseTake };
};

describe("claimResolvedLanguage", () => {
  it("hands the language to the start that still owns the surface", () => {
    const { accepted, accept, releaseTake } = claim();
    expect(accepted).toBe(true);
    expect(accept).toHaveBeenCalledWith("en-US");
    expect(releaseTake).not.toHaveBeenCalled();
  });

  it("drops the language when the next start took over", () => {
    const { accepted, accept, releaseTake } = claim({ currentAttempt: 8 });
    expect(accepted).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    // The newer start owns the claim; releasing it here would let a third start
    // interleave with the recording the second one is opening.
    expect(releaseTake).not.toHaveBeenCalled();
  });

  it("drops the language and gives the claim back when a clear ended the start", () => {
    const { accepted, accept, releaseTake } = claim({ survivedNoClear: false });
    expect(accepted).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    // Nothing newer exists, so leaving the claim set would refuse the next press
    // as if a recording were running.
    expect(releaseTake).toHaveBeenCalledTimes(1);
  });
});
