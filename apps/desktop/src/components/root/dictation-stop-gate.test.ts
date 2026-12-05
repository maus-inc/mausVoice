import { describe, expect, it } from "vitest";
import {
  createDictationStopGate,
  shouldAbortPublishIdle,
  shouldHeartbeatPublishIdle,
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
    // The debt is paid once: nothing is still owed after the release.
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

describe("shouldHeartbeatPublishIdle", () => {
  const quiet = {
    recordingActive: false,
    idleSettled: false,
    idleInFlight: false,
    teardownOwnsIdle: false,
  };

  it("publishes when nothing else owns the phase", () => {
    expect(shouldHeartbeatPublishIdle(quiet)).toBe(true);
  });

  it("stays out of a recording", () => {
    expect(
      shouldHeartbeatPublishIdle({ ...quiet, recordingActive: true }),
    ).toBe(false);
  });

  it("stays out of an idle that is already settled or in flight", () => {
    expect(shouldHeartbeatPublishIdle({ ...quiet, idleSettled: true })).toBe(
      false,
    );
    expect(shouldHeartbeatPublishIdle({ ...quiet, idleInFlight: true })).toBe(
      false,
    );
  });

  it("stays out of a teardown that owns the idle it will publish itself", () => {
    // A standalone abort clears the recording mode before it stops the native
    // stream, so "nothing is recording" is true while the pill is still being
    // torn down. Publishing idle there invites a press the teardown refuses.
    expect(
      shouldHeartbeatPublishIdle({ ...quiet, teardownOwnsIdle: true }),
    ).toBe(false);
  });
});

describe("shouldAbortPublishIdle", () => {
  it("publishes while the teardown still owns the operation", () => {
    // The control: nothing happened during the teardown, so the idle it owes is
    // the one the pill is waiting for.
    expect(
      shouldAbortPublishIdle({ currentOperation: 7, operationAtAbort: 7 }),
    ).toBe(true);
  });

  it("stands down when a newer recording took the pill", () => {
    // A start admitted during the teardown takes the next operation. Painting
    // idle then advertises a ready pill over a live microphone.
    expect(
      shouldAbortPublishIdle({ currentOperation: 8, operationAtAbort: 7 }),
    ).toBe(false);
  });
});
