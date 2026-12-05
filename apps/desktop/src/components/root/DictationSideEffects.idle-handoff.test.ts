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
import {
  createDictationDeliveryQueue,
  shouldPublishTakeIdle,
} from "./dictation-delivery-queue";
import { createDictationStopGate } from "./dictation-stop-gate";
import { assertDictationStartAvailable } from "./recording-start-gate";
import { runDictationStop } from "./dictation-stop-runner";

/**
 * The pill used to be told to go idle before the stop had finished, so a click
 * on the ready-looking pill arrived while the recording-start guard still
 * refused it, and the click was dropped without a trace.
 *
 * That is fixed by the stop gate, and this file now pins the second half of the
 * same rule: the pill must be released as soon as the microphone is free, not
 * when the transcript lands. A stop is two things -- capture, which the user
 * waits for, and finalization, which the user should not -- and only the second
 * one is allowed to outlive the gate.
 *
 * The sequence below is the one `DictationSideEffects` runs, built from the same
 * helpers it uses: the stop gate, the delivery queue,
 * `resolveDictationInteractable`, `resolvePillBodyClickIntent`,
 * `assertDictationStartAvailable` and the real `ActivationController`.
 * Finalization is held on a promise the test resolves, so the overlap is opened
 * by hand instead of by hoping a slow machine lands inside it. The component's
 * own wiring is pinned separately in `DictationSideEffects.stop-order.test.ts`.
 */

type StopResult = { shouldContinue: boolean };

const createSurface = () => {
  const gate = createDictationStopGate();
  const delivery = createDictationDeliveryQueue();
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
  /** Finalizations that have not finished yet. */
  let finalizationsInFlight = 0;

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

  /**
   * `publishIdleForTake`: a take that no longer owns the pill may not repaint a
   * newer recording as ready.
   */
  const publishIdleForTake = (detached: boolean) => {
    // The production rule, not a copy of it: a take that does not own the pill
    // may not repaint it as ready.
    const mayPublish = shouldPublishTakeIdle(detached, {
      hasActiveTake,
      activeRecordingMode: hasActiveTake ? "dictate" : null,
    });
    if (!mayPublish) {
      log.push("take-idle-skipped");
      return;
    }
    publishIdle();
  };

  const releaseStopGate = () => {
    const idleWasHeld = gate.release();
    log.push("stop-gate-released");
    if (idleWasHeld) publishIdle();
  };

  // The capture step resets the controller, and the controller is built from
  // the stop callback it interrupts. The reset therefore travels through a seam
  // that is filled in once the controller exists, which keeps both bindings
  // `const` and defined before either is read.
  const resetController = {
    current: (): void => {
      // Nothing to reset before the controller exists; the assignment below
      // replaces this no-op.
    },
  };

  /**
   * One stop, run by the production orchestration.
   *
   * The order -- gate held, capture, retire, idle, release, finalize -- is
   * `runDictationStop`'s, not this file's: the fixture only supplies the pieces
   * the component supplies in the app (the gate, the phase pipe, the take and
   * its finalization). A stop that started waiting for the transcript before
   * releasing the gate would therefore fail these cases, which is what the
   * earlier hand-rolled copy of the sequence could not promise.
   */
  const stop = () =>
    runDictationStop<
      { detached: boolean; retiresSurface: boolean },
      StopResult
    >({
      holdGate: () => {
        gate.hold();
        log.push("stop-requested");
      },
      beginTake: async () => {
        await Promise.resolve();
        tellPill("loading");

        // Capture ends here: `stop_recording` has returned and the take has
        // copied everything it needs out of the refs.
        hasActiveTake = false;
        resetController.current();
        log.push("recorder-free");
        return {
          status: "captured" as const,
          take: { detached: true, retiresSurface: true },
        };
      },
      abortFailedStart: async () => {
        log.push("stop-aborted");
      },
      releaseGate: releaseStopGate,
      // The fixture's pipe draws on the spot; there is no acknowledgement.
      publishIdle: async () => publishIdle(),
      retireSurface: () => {
        log.push("surface-retired");
      },
      retireSerialSurface: () => {
        log.push("surface-kept");
      },
      runTake: async () => {
        finalizationsInFlight += 1;
        try {
          await (finalization ?? Promise.resolve());
        } finally {
          finalizationsInFlight -= 1;
        }
        // The take still asks for idle at the end of its delivery, exactly as
        // the serial stop used to; the guard is what keeps it off a live pill.
        publishIdleForTake(true);
        return { shouldContinue: false };
      },
      reportOutcome: () => {
        log.push("take-reported");
      },
      onDetachedHandoff: () => {
        log.push("finalize-detached");
      },
      onDetachedError: (error) => {
        log.push(`finalize-failed:${String(error)}`);
      },
      onCaptureError: (error) => {
        log.push(`capture-failed:${String(error)}`);
      },
      onRetireError: (error) => {
        log.push(`retire-failed:${String(error)}`);
      },
    });

  const controller: ActivationController = new ActivationController(
    async () => {
      assertDictationStartAvailable(hasActiveTake, gate.isHeld());
      hasActiveTake = true;
      recordings += 1;
      log.push("start-admitted");
      tellPill("recording");
    },
    stop,
  );
  resetController.current = () => controller.forceReset();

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
    delivery,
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
    finalizationsInFlight: () => finalizationsInFlight,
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

/**
 * Phases drawn after the newest recording phase began. Nothing a finished take
 * does may appear here: repainting a live recording as idle is the lost-click
 * defect in its other direction.
 */
const phasesAfterLastRecording = (phases: string[]): string[] => {
  const lastRecording = phases.lastIndexOf("recording");
  return lastRecording < 0 ? [] : phases.slice(lastRecording + 1);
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
  it("releases the pill while the transcript is still being produced", async () => {
    const surface = createSurface();
    await startRecording(surface);
    expect(surface.phases).toEqual(["recording"]);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();

    // The microphone is free, so the pill is idle and the gate is open even
    // though the transcript has not arrived. This is the whole point of the
    // split: the user waits for capture, not for the provider.
    expect(surface.gate.isHeld()).toBe(false);
    expect(surface.phases).toEqual(["recording", "loading", "idle"]);
    expect(surface.finalizationsInFlight()).toBe(1);

    finishFinalization();
    await settle();
    expect(surface.finalizationsInFlight()).toBe(0);
  });

  it("starts the next recording while the previous finalize is still running", async () => {
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();
    expect(surface.phases).toEqual(["recording", "loading", "idle"]);

    // The click the idle pill invites is accepted with a finalize still in
    // flight; before the split this was exactly the click that was lost.
    expect(surface.click()).toBe("toggle");
    await settle();

    expect(surface.log).toContain("pill-click-accepted");
    expect(surface.log).not.toContain("pill-click-rejected");
    expect(surface.recordings()).toBe(2);
    expect(surface.finalizationsInFlight()).toBe(1);
    expect(surface.phases.slice(0, 3)).toEqual([
      "recording",
      "loading",
      "idle",
    ]);
    expect(surface.phases.at(-1)).toBe("recording");

    finishFinalization();
    await settle();
  });

  it("keeps the finished take from repainting a live recording as idle", async () => {
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();

    // A second recording is live when the first take finally reports in.
    surface.click();
    await settle();
    finishFinalization();
    await settle();

    expect(surface.log).toContain("take-idle-skipped");
    // The live recording's phase is the last thing the pill was told, and
    // nothing the finished take did repainted it.
    expect(surface.phases.at(-1)).toBe("recording");
    expect(phasesAfterLastRecording(surface.phases)).toEqual([]);
  });

  it("accepts the click that lands on the frame the idle phase appears", async () => {
    const surface = createSurface();
    await startRecording(surface);

    let acceptedOnIdleFrame: string | null = null;
    // The click arrives from native input, not from the code that published the
    // phase, which is why it is driven from inside the pill's draw rather than
    // after the stop promise resolves.
    surface.idleShown(() => {
      acceptedOnIdleFrame = surface.click();
    });

    surface.controller.toggle();
    await settle();

    expect(acceptedOnIdleFrame).toBe("toggle");
    expect(surface.log).toContain("pill-click-accepted");
    expect(surface.log).not.toContain("pill-click-rejected");
    expect(surface.recordings()).toBe(2);
    expect(surface.phases.slice(0, 3)).toEqual([
      "recording",
      "loading",
      "idle",
    ]);
    expect(surface.phases).toContain("recording");
    expect(surface.phases.at(-1)).toBe("recording");
  });

  it("shows idle only after the gate has opened", async () => {
    // The invariant behind the case above, stated directly so a regression names
    // the broken ordering and not only the lost click.
    const surface = createSurface();
    await startRecording(surface);

    let gateHeldWhenIdleShown: boolean | null = null;
    surface.idleShown(() => {
      gateHeldWhenIdleShown = surface.gate.isHeld();
    });

    surface.controller.toggle();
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
    // WAV is still going out. The hook is armed before the stop because the idle
    // phase now arrives during the stop, not after finalization.
    surface.idleShown(() => {
      surface.click();
    });
    surface.controller.toggle();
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

  it("publishes one idle per stop, and only at release", async () => {
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();

    expect(surface.log.filter((step) => step === "idle-deferred")).toHaveLength(
      1,
    );
    expect(
      surface.log.filter((step) => step === "idle-published"),
    ).toHaveLength(1);
    expect(surface.phases.slice(0, 3)).toEqual([
      "recording",
      "loading",
      "idle",
    ]);

    finishFinalization();
    await settle();
    // The take's own request after delivery is not a second phase: the pill was
    // already idle and nobody claimed a newer recording.
    expect(surface.phases.at(-1)).toBe("idle");
    expect(surface.recordings()).toBe(1);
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

describe("delivery ordering between overlapping takes", () => {
  it("holds a take's insertion until the one reserved before it delivers", async () => {
    const queue = createDictationDeliveryQueue();
    const first = queue.reserve();
    const second = queue.reserve();
    const order: string[] = [];

    void first.barrier.then(() => order.push("first"));
    void second.barrier.then(() => order.push("second"));
    await settle();
    expect(order).toEqual(["first"]);

    first.release();
    await settle();
    expect(order).toEqual(["first", "second"]);
    second.release();
    await settle();
  });

  it("gives a strategy the queue tail it must not paste past", async () => {
    const queue = createDictationDeliveryQueue();
    const first = queue.reserve();
    // What `startRecording` hands the new strategy: the tail as it stands.
    const barrier = queue.tail();
    let interimsMayRun = false;
    void barrier.then(() => {
      interimsMayRun = true;
    });

    await settle();
    expect(interimsMayRun).toBe(false);
    first.release();
    await settle();
    expect(interimsMayRun).toBe(true);
  });
});
