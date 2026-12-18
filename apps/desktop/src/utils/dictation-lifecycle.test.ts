import { beforeEach, describe, expect, it, vi } from "vitest";

const verbose = vi.hoisted(() => vi.fn());

vi.mock("./log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose,
  }),
}));

import {
  createDictationLifecycleLog,
  formatDictationLifecycle,
  recordDictationLifecycle,
} from "./dictation-lifecycle";

beforeEach(() => {
  verbose.mockClear();
});

/**
 * The trace exists so a lost click can be read from the log instead of guessed
 * at, which means the order of its steps is the product. The clock is injected
 * so a test can assert the order deterministically rather than by how fast the
 * machine happened to be.
 */
const clockFrom = (values: number[]) => {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)] ?? 0;
};

/**
 * Trace numbers are allocated per process, so a test asserts the shape and the
 * order of a line rather than a number that depends on which test ran first.
 */
const withoutTraceId = (line: string): string =>
  line
    .replace(/^id=test-\d+ /, "")
    .replace(/^dictation-lifecycle test-\d+ /, "");

describe("dictation lifecycle trace", () => {
  it("keeps stop, idle, gate, click and start in the order they happened", () => {
    // One value opens the trace, then one per step. The trace begins when the
    // attempt does, so the stop is a later mark rather than zero.
    const log = createDictationLifecycleLog(
      "test",
      clockFrom([1000, 1240, 1380, 1381, 1390, 1400, 1402]),
    );

    log.beginAttempt();
    log.record("stop-requested");
    log.record("native-stopped");
    log.record("finalization-completed");
    log.record("idle-requested");
    log.record("idle-deferred");
    log.record("stop-gate-released", "idle-follows");
    log.record("idle-published");

    expect(log.trace()?.id).toMatch(/^test-\d+$/);
    expect(withoutTraceId(log.format())).toBe(
      "stop-requested=240ms native-stopped=380ms " +
        "finalization-completed=381ms idle-requested=390ms " +
        "idle-deferred=400ms stop-gate-released=402ms(idle-follows) " +
        "idle-published=402ms",
    );
  });

  it("does not reorder steps that share a millisecond", () => {
    const log = createDictationLifecycleLog("test", () => 5);

    log.record("stop-gate-released");
    log.record("idle-published");
    log.record("pill-click-received");

    expect(log.trace()?.steps.map((step) => step.event)).toEqual([
      "stop-gate-released",
      "idle-published",
      "pill-click-received",
    ]);
    expect(log.trace()?.steps.map((step) => step.atMs)).toEqual([0, 0, 0]);
  });

  it("carries the click that opened an attempt into that attempt", () => {
    // The handoff is the thing being diagnosed, so the trace that recorded the
    // click has to be the one that records the start it led to.
    const log = createDictationLifecycleLog("test", clockFrom([0, 1, 2, 3]));

    log.beginAttempt();
    log.record("pill-click-accepted", "intent=toggle");
    const attempt = log.beginAttempt();

    log.record("start-requested", "mode=dictate");

    expect(attempt.steps.map((step) => step.event)).toEqual([
      "pill-click-accepted",
      "start-requested",
    ]);
    expect(log.trace()).toBe(attempt);
  });

  it("starts a new trace once an attempt has admitted a start", () => {
    const log = createDictationLifecycleLog("test", clockFrom([0, 1, 2]));

    const first = log.beginAttempt();
    log.record("start-requested");
    log.record("start-admitted");
    const second = log.beginAttempt();

    expect(second).not.toBe(first);
    expect(first.id).not.toBe(second.id);
    expect(first.steps.map((step) => step.event)).toEqual([
      "start-requested",
      "start-admitted",
    ]);
    expect(second.steps).toEqual([]);
  });

  it("opens the new attempt before the click that starts the next take", () => {
    // The pill is idle while the previous utterance is still finishing, so the
    // click that starts the next take arrives after that attempt admitted its
    // start. The handler opens the attempt before it records the click, which is
    // what keeps the click on the trace its own start will be written to.
    const log = createDictationLifecycleLog("test", clockFrom([0, 1, 2, 3]));

    const previous = log.beginAttempt();
    log.record("start-requested", "mode=dictate");
    log.record("start-admitted", "op=1");

    log.beginAttempt();
    log.record("pill-click-received");
    log.record("pill-click-accepted", "intent=toggle");

    const current = log.trace();
    expect(current).not.toBe(previous);
    expect(current?.steps.map((step) => step.event)).toEqual([
      "pill-click-received",
      "pill-click-accepted",
    ]);
    expect(previous.steps.map((step) => step.event)).toEqual([
      "start-requested",
      "start-admitted",
    ]);
  });

  it("keeps a start the guard refused on the trace its click opened", () => {
    // A refusal admits nothing, so the click that caused it and the next real
    // start stay readable in the order they happened.
    const log = createDictationLifecycleLog("test", clockFrom([0, 1, 2]));

    log.beginAttempt();
    log.record("start-requested", "mode=dictate");
    const attempt = log.beginAttempt();
    log.record("start-admitted");

    expect(attempt.steps.map((step) => step.event)).toEqual([
      "start-requested",
      "start-admitted",
    ]);
  });

  it("ignores a trace a caller without a stop path never had", () => {
    // `storeTranscription` marks its steps on the trace it was handed. Most
    // callers have none, and a diagnostic must never change what a save does.
    expect(() =>
      recordDictationLifecycle(null, "history-persist-started"),
    ).not.toThrow();
    expect(() =>
      recordDictationLifecycle(undefined, "audio-snapshot-saved"),
    ).not.toThrow();
    expect(verbose).not.toHaveBeenCalled();
  });

  it("writes one line per step with the shared id", () => {
    const log = createDictationLifecycleLog("test", clockFrom([10, 25]));

    log.record("stop-requested");
    log.record("native-stopped", "samples-captured");

    expect(
      verbose.mock.calls.map((call) => withoutTraceId(String(call[0]))),
    ).toEqual(["stop-requested=15ms", "native-stopped=15ms(samples-captured)"]);
  });

  it("formats a surface that never began a trace", () => {
    expect(formatDictationLifecycle(null)).toBe("id=none");
  });

  it("records control flow only, never a sample or a transcript", () => {
    // The step shape is the guard: there is nowhere to put audio or text, so a
    // later caller cannot leak either by being helpful.
    const log = createDictationLifecycleLog("test", () => 0);
    log.record("history-row-created");

    const [step] = log.trace()?.steps ?? [];
    expect(Object.keys(step ?? {}).sort()).toEqual(["atMs", "event"]);
  });
});
