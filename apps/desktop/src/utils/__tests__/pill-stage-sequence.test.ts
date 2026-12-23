import { describe, expect, it } from "vitest";
import {
  createPillStageSequencer,
  STAGE_MIN_VISIBLE_MS,
} from "../pill-stage-sequence";

type FakeTimer = { run: () => void; at: number };

const harness = (minVisibleMs = STAGE_MIN_VISIBLE_MS) => {
  let clock = 0;
  const painted: (string | null)[] = [];
  const timers = new Map<FakeTimer, undefined>();
  const sequencer = createPillStageSequencer((text) => painted.push(text), {
    minVisibleMs,
    now: () => clock,
    setTimer: (run, delayMs) => {
      const timer: FakeTimer = { run, at: clock + delayMs };
      timers.set(timer, undefined);
      return timer as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (timer) => {
      timers.delete(timer as unknown as FakeTimer);
    },
  });
  const advance = (ms: number) => {
    clock += ms;
    for (const timer of timers.keys()) {
      if (timer.at <= clock) {
        timers.delete(timer);
        timer.run();
      }
    }
  };
  return { sequencer, painted, advance, pendingTimers: () => timers.size };
};

describe("pill stage sequencing", () => {
  it("paints the first label at once", () => {
    const { sequencer, painted } = harness();
    sequencer.send("Starting");
    expect(painted).toEqual(["Starting"]);
  });

  it("holds a label long enough to be read before a different one replaces it", () => {
    const { sequencer, painted, advance } = harness();
    sequencer.send("Finalizing audio");
    sequencer.send("Transcribing");
    expect(painted).toEqual(["Finalizing audio"]);
    advance(STAGE_MIN_VISIBLE_MS - 1);
    expect(painted).toEqual(["Finalizing audio"]);
    advance(1);
    expect(painted).toEqual(["Finalizing audio", "Transcribing"]);
  });

  it("collapses a burst into the newest label so nothing waits behind a queue", () => {
    const { sequencer, painted, advance } = harness();
    sequencer.send("Transcribing");
    sequencer.send("Polishing");
    sequencer.send("Inserting");
    expect(painted).toEqual(["Transcribing"]);
    advance(STAGE_MIN_VISIBLE_MS);
    expect(painted).toEqual(["Transcribing", "Inserting"]);
  });

  it("keeps the label readable for every step of a slow take", () => {
    const { sequencer, painted, advance } = harness();
    sequencer.send("Transcribing");
    advance(1_200);
    sequencer.send("Polishing");
    expect(painted).toEqual(["Transcribing", "Polishing"]);
  });

  it("clears at once, without waiting for the minimum, when the take ends", () => {
    const { sequencer, painted, advance } = harness();
    sequencer.send("Inserting");
    sequencer.send(null);
    expect(painted).toEqual(["Inserting", null]);
    advance(STAGE_MIN_VISIBLE_MS * 2);
    expect(painted).toEqual(["Inserting", null]);
  });

  it("drops a label that never reached the pill when the take ends first", () => {
    const { sequencer, painted, pendingTimers, advance } = harness();
    sequencer.send("Finalizing audio");
    sequencer.send("Transcribing");
    sequencer.send(null);
    advance(STAGE_MIN_VISIBLE_MS * 2);
    expect(painted).toEqual(["Finalizing audio", null]);
    expect(pendingTimers()).toBe(0);
  });

  it("paints the next take at once rather than behind the last label", () => {
    const { sequencer, painted, advance } = harness();
    sequencer.send("Inserting");
    sequencer.send(null);
    sequencer.send("Starting");
    expect(painted).toEqual(["Inserting", null, "Starting"]);
    advance(STAGE_MIN_VISIBLE_MS);
    expect(painted).toEqual(["Inserting", null, "Starting"]);
  });

  it("writes straight through when the hold is zero", () => {
    const { sequencer, painted } = harness(0);
    sequencer.send("Transcribing");
    sequencer.send("Polishing");
    expect(painted).toEqual(["Transcribing", "Polishing"]);
  });

  it("ignores a repeat of the label already on screen", () => {
    const { sequencer, painted } = harness();
    sequencer.send("Transcribing");
    sequencer.send("Transcribing");
    expect(painted).toEqual(["Transcribing"]);
  });

  it("ignores a repeat of the label already waiting", () => {
    const { sequencer, painted, advance } = harness();
    sequencer.send("Transcribing");
    sequencer.send("Polishing");
    sequencer.send("Polishing");
    advance(STAGE_MIN_VISIBLE_MS);
    expect(painted).toEqual(["Transcribing", "Polishing"]);
  });

  it("drops a queued label when the newest request is the one on screen", () => {
    const { sequencer, painted, advance } = harness();
    sequencer.send("Finalizing audio");
    sequencer.send("Transcribing");
    sequencer.send("Finalizing audio");
    advance(STAGE_MIN_VISIBLE_MS);
    expect(painted).toEqual(["Finalizing audio"]);
  });

  it("does not repeat a clear when nothing is on screen", () => {
    const { sequencer, painted } = harness();
    sequencer.send(null);
    expect(painted).toEqual([]);
  });
});
