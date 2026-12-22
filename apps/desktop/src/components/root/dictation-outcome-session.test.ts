import { describe, expect, it } from "vitest";
import { createOutcomeSessionGate } from "./dictation-outcome-session";

describe("createOutcomeSessionGate", () => {
  it("starts with no recording owning the pill", () => {
    const gate = createOutcomeSessionGate();
    expect(gate.current()).toBe(0);
    expect(gate.owns(0)).toBe(false);
  });

  it("lets the recording that took the pill publish its outcome", () => {
    const gate = createOutcomeSessionGate();
    const session = gate.begin();
    expect(gate.owns(session)).toBe(true);
  });

  it("refuses an outcome from a take that finished after the next recording started", () => {
    const gate = createOutcomeSessionGate();
    const first = gate.begin();
    gate.begin();
    // The first take's History write lands while the second recording runs.
    // Painting it now would replace that recording's live pill state.
    expect(gate.owns(first)).toBe(false);
  });

  it("keeps numbering recordings so a repeated publish cannot alias an older one", () => {
    const gate = createOutcomeSessionGate();
    const first = gate.begin();
    const second = gate.begin();
    const third = gate.begin();
    expect(new Set([first, second, third]).size).toBe(3);
    expect(gate.owns(third)).toBe(true);
  });
});
