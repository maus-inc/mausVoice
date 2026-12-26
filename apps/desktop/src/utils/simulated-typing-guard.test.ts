import { afterEach, describe, expect, it } from "vitest";
import {
  beginSimulatedTypingGuard,
  endSimulatedTypingGuard,
  isSimulatedTypingSuppressed,
  resetSimulatedTypingGuardForTests,
} from "./simulated-typing-guard";

afterEach(() => {
  resetSimulatedTypingGuardForTests();
});

describe("simulated typing guard", () => {
  it("suppresses during sessions and for the 400ms drain only", () => {
    beginSimulatedTypingGuard();
    expect(isSimulatedTypingSuppressed(1_000)).toBe(true);
    endSimulatedTypingGuard(1_000);
    expect(isSimulatedTypingSuppressed(1_300)).toBe(true);
    expect(isSimulatedTypingSuppressed(1_400)).toBe(false);
  });

  it("keeps the drain bounded across a clock rollback after completion", () => {
    beginSimulatedTypingGuard();
    endSimulatedTypingGuard(10_000);
    const rolledBackNowMs = 10_000 - 3_600_000;
    expect(isSimulatedTypingSuppressed(rolledBackNowMs)).toBe(true);
    expect(isSimulatedTypingSuppressed(rolledBackNowMs + 400)).toBe(false);
  });

  it("keeps active sessions suppressing regardless of clock jumps", () => {
    beginSimulatedTypingGuard();
    expect(isSimulatedTypingSuppressed(50)).toBe(true);
  });
});
