import { describe, expect, it } from "vitest";
import { createDictationStopGate } from "./dictation-stop-gate";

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
