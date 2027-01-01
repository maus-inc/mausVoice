import { describe, expect, it } from "vitest";
import {
  createDictationStopGate,
  resolveHeartbeatPhase,
  shouldAbortPublishIdle,
  shouldReleasePublishIdle,
} from "./dictation-stop-gate";

/**
 * The gate exists for one ordering rule: the pill must not be told to show an
 * actionable idle until a new recording can actually start. The tests below pin
 * that rule, and the one that matters most is "holds an idle request until the
 * gate opens", because the defect it prevents is a pill that looks ready and
 * answers a click with nothing.
 */
describe("dictation stop gate", () => {
  it("publishes idle straight away when no stop is in progress", () => {
    const gate = createDictationStopGate();

    expect(gate.isHeld()).toBe(false);
    expect(gate.requestIdle()).toBe("publish");
  });

  it("holds an idle request until the gate opens", () => {
    const gate = createDictationStopGate();
    gate.hold();

    // The old code sent the phase here, which is the whole defect: the pill
    // showed idle while the stop still owned the recording and refused a start.
    expect(gate.requestIdle()).toBe("defer");
    expect(gate.isHeld()).toBe(true);

    expect(gate.release()).toBe(true);
    expect(gate.isHeld()).toBe(false);
    // The debt is paid when the idle is sent, not when the gate opens: a
    // release that hands it to a teardown must not forget it.
    expect(gate.release()).toBe(true);
    expect(gate.requestIdle()).toBe("publish");
    expect(gate.release()).toBe(false);
  });

  it("owes the pill one phase no matter how many paths ask for idle", () => {
    // A stop asks from the delivery path, from the stop path's own convergence
    // block, and from the idle heartbeat while it runs. One phase is what the
    // pill needs, and the debt must not survive the release.
    const gate = createDictationStopGate();
    gate.hold();
    expect(gate.requestIdle()).toBe("defer");
    expect(gate.requestIdle()).toBe("defer");
    expect(gate.requestIdle()).toBe("defer");

    expect(gate.release()).toBe(true);
    expect(gate.requestIdle()).toBe("publish");
    expect(gate.release()).toBe(false);
  });

  it("keeps a repeated hold from clearing the debt it already owes", () => {
    const gate = createDictationStopGate();
    gate.hold();
    gate.requestIdle();
    gate.hold();

    expect(gate.isHeld()).toBe(true);
    expect(gate.release()).toBe(true);
    // Still owed until an idle is sent, so the teardown that publishes last can
    // pay a debt this release declined to send.
    expect(gate.release()).toBe(true);
    expect(gate.requestIdle()).toBe("publish");
    expect(gate.release()).toBe(false);
  });

  it("reports no debt when a stop never asked for idle", () => {
    const gate = createDictationStopGate();
    gate.hold();

    expect(gate.release()).toBe(false);
  });

  it("stays open after a release that followed no request", () => {
    const gate = createDictationStopGate();
    gate.release();

    expect(gate.isHeld()).toBe(false);
    expect(gate.requestIdle()).toBe("publish");
  });
});

describe("resolveHeartbeatPhase", () => {
  const quiet = {
    recordingActive: false,
    intended: "idle" as const,
    settled: false,
    inFlight: false,
    teardownOwnsIdle: false,
  };

  it("re-publishes idle when nothing else owns the phase", () => {
    expect(resolveHeartbeatPhase(quiet)).toBe("idle");
  });

  it("stays out of a recording while the pill is owed an idle", () => {
    expect(
      resolveHeartbeatPhase({ ...quiet, recordingActive: true }),
    ).toBeNull();
  });

  it("stays out of a phase that is already settled or in flight", () => {
    expect(resolveHeartbeatPhase({ ...quiet, settled: true })).toBeNull();
    expect(resolveHeartbeatPhase({ ...quiet, inFlight: true })).toBeNull();
  });

  it("stays out of a teardown that owns the phase it will publish itself", () => {
    // A standalone abort clears the recording mode before it stops the native
    // stream, so "nothing is recording" is true while the pill is still being
    // torn down. Publishing idle there invites a press the teardown refuses.
    expect(
      resolveHeartbeatPhase({ ...quiet, teardownOwnsIdle: true }),
    ).toBeNull();
  });

  it("re-sends a recording phase that never reached the pill", () => {
    // The class the idle-only heartbeat left open: two failed writes of the
    // recording phase left the pill idle for the whole take, and every log line
    // said the recording was running.
    expect(
      resolveHeartbeatPhase({
        ...quiet,
        recordingActive: true,
        intended: "recording",
      }),
    ).toBe("recording");
  });

  it("re-sends a paused phase while the take still owns the pill", () => {
    expect(
      resolveHeartbeatPhase({
        ...quiet,
        recordingActive: true,
        intended: "paused",
      }),
    ).toBe("paused");
  });

  it("never re-asserts a non-idle phase after the take ended", () => {
    // The intended phase outlives the recording only when the idle write is
    // missing, and that write is what the heartbeat re-sends instead.
    expect(
      resolveHeartbeatPhase({ ...quiet, intended: "recording" }),
    ).toBeNull();
  });

  it("waits when nothing has been issued yet", () => {
    expect(resolveHeartbeatPhase({ ...quiet, intended: null })).toBeNull();
  });
});

describe("shouldAbortPublishIdle", () => {
  it("publishes while the teardown still owns the operation", () => {
    // The control: nothing happened during the teardown, so the idle it owes is
    // the one the pill is waiting for.
    expect(shouldAbortPublishIdle({ takeActive: false })).toBe(true);
  });

  it("stands down when a newer recording took the pill", () => {
    // A start admitted during the teardown takes the next operation. Painting
    // idle then advertises a ready pill over a live microphone.
    expect(shouldAbortPublishIdle({ takeActive: true })).toBe(false);
  });

  it("still publishes when only the retired surface moved the token", () => {
    // Retiring the surface invalidates the operation without admitting a take.
    // The stop that finished first left the idle to this teardown, so declining
    // here would lose the phase and leave the pill showing a take that ended.
    expect(shouldAbortPublishIdle({ takeActive: false })).toBe(true);
  });
});

describe("shouldReleasePublishIdle", () => {
  it("publishes the idle a stop owes when no teardown is closing", () => {
    expect(
      shouldReleasePublishIdle({ idleWasHeld: true, teardownOwnsIdle: false }),
    ).toBe(true);
  });

  it("leaves the idle to a teardown that is still closing the microphone", () => {
    // The pill must not advertise a press while the previous capture is still
    // stopping, and that teardown publishes its own idle last.
    expect(
      shouldReleasePublishIdle({ idleWasHeld: true, teardownOwnsIdle: true }),
    ).toBe(false);
  });

  it("sends nothing when no path asked for idle", () => {
    expect(
      shouldReleasePublishIdle({ idleWasHeld: false, teardownOwnsIdle: false }),
    ).toBe(false);
  });
});
