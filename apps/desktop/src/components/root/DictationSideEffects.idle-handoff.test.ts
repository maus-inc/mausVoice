// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/api/window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/window")>()),
  getCurrentWindow: () => ({ label: "main" }),
}));

import { ActivationController } from "../../utils/activation.utils";
import {
  enqueueHistoryPersist,
  flushHistoryPersist,
  resetHistoryPersistQueue,
} from "../../utils/history-persist.utils";
import {
  resolveDictationInteractable,
  resolvePillBodyClickIntent,
} from "../../utils/pill-click.utils";
import { ActiveRecordingError } from "../../utils/native-recording-session";
import { createDictationStopGate } from "./dictation-stop-gate";
import { assertDictationStartAvailable } from "./recording-start-gate";

/**
 * The pill used to be told to go idle before the stop had finished, so a click
 * on the ready-looking pill arrived while the recording-start guard still
 * refused it, and the click was dropped without a trace.
 *
 * The sequence below is the one `DictationSideEffects` runs, built from the same
 * helpers it uses: the stop gate, `resolveDictationInteractable`,
 * `resolvePillBodyClickIntent`, `assertDictationStartAvailable` and the real
 * `ActivationController`. Finalization is held on a promise the test resolves,
 * so the vulnerable window is opened by hand instead of by hoping a slow machine
 * lands inside it. The component's own wiring is pinned separately in
 * `DictationSideEffects.stop-order.test.ts`, which fails if any path sends an
 * idle phase without asking the gate first.
 */

const createSurface = () => {
  const gate = createDictationStopGate();
  const log: string[] = [];
  /** Phases the native pill was told to draw, in the order it drew them. */
  const phases: string[] = [];
  let hasActiveTake = false;
  let pendingReview = false;
  let unlocked = true;
  let recordings = 0;
  /** Runs on the frame the pill would redraw, before the caller resumes. */
  let onIdleShown: (() => void) | null = null;
  /** Held while the test wants finalization to take its time. */
  let finalization: Promise<void> | null = null;

  const tellPill = (phase: string) => {
    phases.push(phase);
    if (phase !== "idle" || onIdleShown === null) return;
    const react = onIdleShown;
    onIdleShown = null;
    react();
  };

  /**
   * The component's `publishIdle`, minus the IPC: the simulated pill draws on
   * the spot, so there is nothing here to await.
   */
  const publishIdle = () => {
    log.push("idle-requested");
    if (gate.requestIdle() === "defer") {
      log.push("idle-deferred");
      return;
    }
    tellPill("idle");
    log.push("idle-published");
  };

  const releaseStopGate = () => {
    const idleWasHeld = gate.release();
    log.push("stop-gate-released");
    if (idleWasHeld) publishIdle();
  };

  const controller: ActivationController = new ActivationController(
    async () => {
      assertDictationStartAvailable(hasActiveTake, gate.isHeld());
      hasActiveTake = true;
      recordings += 1;
      log.push("start-admitted");
      tellPill("recording");
    },
    async () => {
      gate.hold();
      log.push("stop-requested");
      await Promise.resolve();
      tellPill("loading");
      if (finalization !== null) await finalization;
      // The delivery path asks for idle, then the stop path's convergence block
      // asks again, then the abort path a third time. One phase is owed.
      publishIdle();
      publishIdle();
      publishIdle();
      hasActiveTake = false;
      // `hardResetHotkeyState` runs before the gate opens.
      controller.forceReset();
      releaseStopGate();
    },
  );

  const click = () => {
    log.push("pill-click-received");
    const intent = resolvePillBodyClickIntent({
      isMainWindow: true,
      isDictationInteractable: resolveDictationInteractable({
        isDictationUnlocked: unlocked,
        isStopping: gate.isHeld(),
        hasPendingReview: pendingReview,
      }),
      isPaused: false,
    });
    if (intent === "ignore") {
      log.push("pill-click-rejected");
      return intent;
    }
    log.push("pill-click-accepted");
    controller.toggle();
    return intent;
  };

  return {
    gate,
    log,
    phases,
    click,
    controller,
    /**
     * The pre-fix behaviour, kept so the counterexample below can measure the
     * fix against it: send the phase without asking the gate.
     */
    sendIdleWithoutGate: () => {
      tellPill("idle");
      log.push("idle-published");
    },
    recordings: () => recordings,
    hasActiveTake: () => hasActiveTake,
    /** Reacts on the frame the idle phase reaches the pill. */
    idleShown: (react: () => void) => {
      onIdleShown = react;
    },
    /** Holds finalization open; the returned function finishes it. */
    holdFinalization: () => {
      let release!: () => void;
      finalization = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        release();
      };
    },
    setPendingReview: (value: boolean) => {
      pendingReview = value;
    },
    setUnlocked: (value: boolean) => {
      unlocked = value;
    },
  };
};

/** Lets promise continuations run without a timer, so no test sleeps. */
const settle = async (turns = 12) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

const startRecording = async (surface: ReturnType<typeof createSurface>) => {
  surface.controller.toggle();
  await settle();
};

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue(undefined);
  resetHistoryPersistQueue();
});

describe("idle handoff between one dictation and the next", () => {
  it("does not advertise an idle pill while the stop still refuses a start", async () => {
    const surface = createSurface();
    await startRecording(surface);
    expect(surface.phases).toEqual(["recording"]);

    surface.holdFinalization();
    surface.controller.toggle();
    await settle();

    // Finalization is in flight, so the pill is drawing its processing phase and
    // has not been told idle: the phase that invites a click does not exist yet.
    expect(surface.gate.isHeld()).toBe(true);
    expect(surface.phases).toEqual(["recording", "loading"]);
    expect(surface.log).not.toContain("idle-published");
  });

  it("accepts the click that lands on the frame the idle phase appears", async () => {
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();
    expect(surface.phases).toEqual(["recording", "loading"]);

    let acceptedOnIdleFrame: string | null = null;
    // The click arrives from native input, not from the code that published the
    // phase, which is why it is driven from inside the pill's draw rather than
    // after the stop promise resolves.
    surface.idleShown(() => {
      acceptedOnIdleFrame = surface.click();
    });

    finishFinalization();
    await settle();

    expect(acceptedOnIdleFrame).toBe("toggle");
    expect(surface.log).toContain("pill-click-accepted");
    expect(surface.log).not.toContain("pill-click-rejected");
    expect(surface.recordings()).toBe(2);
    // One idle for the stop, then the phase of the recording the click started.
    expect(surface.phases).toEqual([
      "recording",
      "loading",
      "idle",
      "recording",
    ]);
  });

  it("shows idle only after the gate has opened", async () => {
    // The invariant behind the case above, stated directly so a regression names
    // the broken ordering and not only the lost click.
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();

    let gateHeldWhenIdleShown: boolean | null = null;
    surface.idleShown(() => {
      gateHeldWhenIdleShown = surface.gate.isHeld();
    });

    finishFinalization();
    await settle();

    expect(gateHeldWhenIdleShown).toBe(false);
  });

  it("starts the next recording while the previous History write is running", async () => {
    const surface = createSurface();
    await startRecording(surface);

    let finishWrite!: () => void;
    let storeStarted = false;
    invoke.mockImplementation((command: string) => {
      if (command !== "store_transcription_audio") return Promise.resolve(null);
      storeStarted = true;
      return new Promise((resolve) => {
        finishWrite = () => resolve(null);
      });
    });

    // The stop enqueues its write, the queue starts it, and it hangs.
    let writeFinished = false;
    const writing = enqueueHistoryPersist(async () => {
      await invoke("store_transcription_audio");
      writeFinished = true;
    }, "test history write");
    await settle();
    expect(storeStarted).toBe(true);

    // A slow write does not hold the gate: the stop still releases it, and the
    // click on the idle frame starts a second recording while the first row's
    // WAV is still going out.
    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();
    surface.idleShown(() => {
      surface.click();
    });
    finishFinalization();
    await settle();

    expect(surface.recordings()).toBe(2);
    expect(writeFinished).toBe(false);
    expect(surface.log).not.toContain("pill-click-rejected");

    finishWrite();
    await writing;
    await flushHistoryPersist();
    expect(writeFinished).toBe(true);
  });

  it("refuses a second recording while the first start is still in flight", async () => {
    const surface = createSurface();
    await startRecording(surface);

    expect(surface.hasActiveTake()).toBe(true);
    // Every path into a start runs this guard, so a duplicate click during one
    // start cannot open a second native capture.
    expect(() => assertDictationStartAvailable(true, false)).toThrow(
      ActiveRecordingError,
    );
    expect(surface.recordings()).toBe(1);
  });

  it("rejects a click while a review holds the pill", async () => {
    const surface = createSurface();
    surface.setPendingReview(true);

    expect(surface.click()).toBe("ignore");
    expect(surface.log).toContain("pill-click-rejected");
    expect(surface.recordings()).toBe(0);
  });

  it("rejects a click while dictation is locked", async () => {
    const surface = createSurface();
    surface.setUnlocked(false);

    expect(surface.click()).toBe("ignore");
    expect(surface.recordings()).toBe(0);
  });

  it("defers every idle request a stop makes from any of its paths", async () => {
    const surface = createSurface();
    await startRecording(surface);
    const finishFinalization = surface.holdFinalization();

    surface.controller.toggle();
    await settle();
    finishFinalization();
    await settle();

    // Three call sites ask while the gate is held, and the pill hears one phase
    // at release. Patching a single `sendPhaseToPill("idle")` would have left
    // two of them still able to publish early.
    expect(surface.log.filter((step) => step === "idle-deferred")).toHaveLength(
      3,
    );
    expect(
      surface.log.filter((step) => step === "idle-published"),
    ).toHaveLength(1);
    expect(surface.phases).toEqual(["recording", "loading", "idle"]);
  });

  it("loses the click when an idle phase is published ahead of the gate", async () => {
    // The counterexample the fix is measured against. Sending the phase straight
    // through, as the stop path used to, leaves the pill looking ready while the
    // gate still refuses a start, so the click it invites resolves to "ignore"
    // and nothing happens. This is what the deferral above prevents.
    const surface = createSurface();
    surface.gate.hold();

    surface.sendIdleWithoutGate();

    expect(surface.phases).toEqual(["idle"]);
    expect(surface.gate.isHeld()).toBe(true);
    expect(surface.click()).toBe("ignore");
    expect(surface.recordings()).toBe(0);
  });
});
