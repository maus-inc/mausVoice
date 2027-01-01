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
import {
  createDictationStopGate,
  shouldReleasePublishIdle,
} from "./dictation-stop-gate";
import { assertDictationStartAvailable } from "./recording-start-gate";
import { runDictationStop } from "./dictation-stop-runner";

/**
 * The pill used to be told to go idle before the stop had finished, so a click
 * on the ready-looking pill arrived while the recording-start guard still
 * refused it, and the click was dropped without a trace.
 *
 * That is fixed by the stop gate, and this file pins the rule that replaced the
 * early release: the pill stays busy until the transcript has been inserted. A
 * stop is two things -- capture and finalization -- and the gate stays held
 * across both, so no second recording can overlap the previous take's
 * transcription, polishing or delivery.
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
  /** A take that fails instead of holding, to model a failed delivery. */
  let takeFailure: string | null = null;
  /** A History write that rejects after the transcript was inserted. */
  let persistFailure = false;
  /** A History write the take starts after the gate opens, not before it. */
  let deferredPersist: (() => Promise<void>) | null = null;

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
   * `publishIdleForTake`: the idle a finished take owes the pill, unless an
   * abort in progress still owns it.
   */
  const publishIdleForTake = (teardownOwnsIdle = false) => {
    // The production rule, not a copy of it.
    const mayPublish = shouldPublishTakeIdle({ teardownOwnsIdle });
    if (!mayPublish) {
      log.push("take-idle-skipped");
      return;
    }
    publishIdle();
  };

  /** Teardowns closing a capture; the pill's idle belongs to them until done. */
  let teardownsInFlight = 0;

  const releaseStopGate = () => {
    const idleWasHeld = gate.release();
    log.push("stop-gate-released");
    // The production rule, not a copy of it.
    const shouldPublish = shouldReleasePublishIdle({
      idleWasHeld,
      teardownOwnsIdle: teardownsInFlight > 0,
    });
    if (!shouldPublish) {
      log.push("idle-left-to-teardown");
      return;
    }
    publishIdle();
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
   * The order -- gate held, capture, finalize, retire, idle, release -- is
   * `runDictationStop`'s, not this file's: the fixture only supplies the pieces
   * the component supplies in the app (the gate, the phase pipe, the take and
   * its finalization). A stop that released the gate before finalizing would
   * therefore fail these cases, which is what the earlier hand-rolled copy of
   * the sequence could not promise.
   */
  const stop = () =>
    runDictationStop<{ retiresSurface: boolean }, StopResult>({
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
          take: { retiresSurface: true },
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
          if (takeFailure !== null) {
            log.push(`insert-failed:${takeFailure}`);
            throw new Error(takeFailure);
          }
        } finally {
          finalizationsInFlight -= 1;
        }
        log.push("transcript-inserted");
        // The take still asks for idle when its delivery ends, exactly as the
        // serial stop does; the gate defers it until release. The History write
        // that follows is handed to the outcome, which runs after the gate
        // opens, so this fixture cannot serialize the write in front of it.
        publishIdleForTake();
        if (persistFailure) {
          deferredPersist = () =>
            enqueueHistoryPersist(
              () => Promise.reject(new Error("history write failed")),
              "test history write",
            ).catch((error: unknown) => {
              log.push(`persist-failed:${String(error)}`);
            });
        }
        return { shouldContinue: false };
      },
      reportOutcome: () => {
        log.push("take-reported");
        const startPersist = deferredPersist;
        deferredPersist = null;
        if (startPersist) void startPersist();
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
    /** Opens a teardown that owns the pill's idle, as a cancel does. */
    beginTeardown: () => {
      teardownsInFlight += 1;
      log.push("teardown-started");
    },
    /**
     * Ends that teardown, publishing the idle it owns unless a newer recording
     * took the pill.
     */
    finishTeardown: (newerRecordingTookThePill = false) => {
      teardownsInFlight -= 1;
      log.push("teardown-finished");
      if (newerRecordingTookThePill) return;
      publishIdle();
    },
    recordings: () => recordings,
    hasActiveTake: () => hasActiveTake,
    /**
     * Runs one stop directly, so a take that throws reaches the caller the way
     * the component's awaited stop does.
     */
    runStop: stop,
    /** Makes the next take fail its insertion instead of delivering. */
    failInsertion: (message = "could not insert the transcript") => {
      takeFailure = message;
    },
    /** Makes the History write after insertion reject. */
    failHistoryWrite: () => {
      persistFailure = true;
    },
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

/** Lets promise continuations run without a timer, so no test sleeps. */
const settle = async (turns = 40) => {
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
  it("holds the pill until the transcript has been inserted", async () => {
    const surface = createSurface();
    await startRecording(surface);
    expect(surface.phases).toEqual(["recording"]);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();

    // Capture ended, but the take is still transcribing: the gate stays held
    // and the pill stays busy, so no second recording can begin yet.
    expect(surface.gate.isHeld()).toBe(true);
    expect(surface.phases).toEqual(["recording", "loading"]);
    expect(surface.finalizationsInFlight()).toBe(1);

    finishFinalization();
    await settle();

    // Insertion completed, so the gate opened and the idle published.
    expect(surface.finalizationsInFlight()).toBe(0);
    expect(surface.gate.isHeld()).toBe(false);
    expect(surface.phases.at(-1)).toBe("idle");
  });

  it("refuses a second recording while the previous take is still finalizing", async () => {
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();
    expect(surface.phases).toEqual(["recording", "loading"]);

    // The pill is not idle, so the click is refused and no second recording
    // starts while the first take is still transcribing.
    expect(surface.click()).toBe("ignore");
    await settle();
    expect(surface.log).toContain("pill-click-rejected");
    expect(surface.recordings()).toBe(1);
    expect(surface.finalizationsInFlight()).toBe(1);

    finishFinalization();
    await settle();
    expect(surface.gate.isHeld()).toBe(false);
  });

  it("defers the take's idle request and publishes it only at release", async () => {
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    surface.controller.toggle();
    await settle();

    // Nothing repainted the pill while the take was still transcribing.
    expect(surface.phases).toEqual(["recording", "loading"]);
    expect(surface.log).not.toContain("idle-published");

    finishFinalization();
    await settle();

    // Exactly one idle reached the pill, and it arrived at release.
    expect(
      surface.log.filter((step) => step === "idle-published"),
    ).toHaveLength(1);
    expect(surface.phases.filter((phase) => phase === "idle")).toHaveLength(1);
    expect(surface.phases.at(-1)).toBe("idle");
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

    // A slow write does not hold the gate: the stop still releases it once the
    // transcript has been inserted, and the click on the idle frame starts a
    // second recording while the first row's WAV is still going out. Persistence
    // is enqueued behind delivery, so it never sits in front of the gate.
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

    // Still transcribing: nothing has been published to the pill.
    expect(
      surface.log.filter((step) => step === "idle-published"),
    ).toHaveLength(0);
    expect(surface.phases).toEqual(["recording", "loading"]);

    finishFinalization();
    await settle();

    // Exactly one idle reached the pill, and it arrived at release.
    expect(
      surface.log.filter((step) => step === "idle-published"),
    ).toHaveLength(1);
    expect(surface.phases.filter((phase) => phase === "idle")).toHaveLength(1);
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

  it("keeps the pill busy when a stop finishes while a teardown is closing", async () => {
    const surface = createSurface();
    await startRecording(surface);

    const finishFinalization = surface.holdFinalization();
    // A cancel closes the microphone at the same time as the stop, so the
    // teardown publishes the idle last and a stop that finishes first must not
    // paint a ready pill over a capture that has not stopped.
    surface.beginTeardown();
    surface.controller.toggle();
    await settle();
    expect(surface.phases).toEqual(["recording", "loading"]);

    finishFinalization();
    await settle();
    expect(surface.gate.isHeld()).toBe(false);
    expect(surface.log).toContain("idle-left-to-teardown");
    expect(surface.phases).toEqual(["recording", "loading"]);

    surface.finishTeardown();
    await settle();

    // The pill was owed exactly one idle, and the teardown that ended last paid
    // it.
    expect(surface.phases.filter((phase) => phase === "idle")).toHaveLength(1);
    expect(surface.phases.at(-1)).toBe("idle");
  });

  it("releases the pill when the insertion fails", async () => {
    const surface = createSurface();
    await startRecording(surface);
    surface.failInsertion();

    // The take throws out of `runTake`, which is the path a delivery failure
    // takes. The stop still owes the pill the idle it asked for and still owes
    // the gate, so a failed insert cannot leave a pill that shows a stop in
    // progress forever.
    await expect(surface.runStop()).rejects.toThrow(
      "could not insert the transcript",
    );
    await settle();

    expect(surface.log).toContain(
      "insert-failed:could not insert the transcript",
    );
    expect(surface.gate.isHeld()).toBe(false);
    expect(surface.finalizationsInFlight()).toBe(0);
    expect(
      surface.log.filter((step) => step === "idle-published"),
    ).toHaveLength(1);
    expect(surface.phases.at(-1)).toBe("idle");
    // The next recording is admitted, so the failed take did not wedge the pill.
    surface.controller.toggle();
    await settle();
    expect(surface.recordings()).toBe(2);
  });

  it("keeps the pill free when the History write fails after insertion", async () => {
    const surface = createSurface();
    await startRecording(surface);
    surface.failHistoryWrite();

    surface.controller.toggle();
    await settle();

    const inserted = surface.log.indexOf("transcript-inserted");
    const idle = surface.log.indexOf("idle-published");
    expect(inserted).toBeGreaterThanOrEqual(0);
    expect(idle).toBeGreaterThan(inserted);
    expect(surface.gate.isHeld()).toBe(false);
    expect(surface.phases.at(-1)).toBe("idle");

    await flushHistoryPersist();
    const failed = surface.log.findIndex((step) =>
      step.startsWith("persist-failed:"),
    );
    expect(failed).toBeGreaterThanOrEqual(0);
    // The take handed the write to the outcome, which runs after the gate, so a
    // rejecting write cannot sit in front of the idle phase or the next click.
    expect(failed).toBeGreaterThan(surface.log.indexOf("idle-published"));
    expect(failed).toBeGreaterThan(surface.log.indexOf("take-reported"));
    expect(
      surface.log.filter((step) => step.startsWith("persist-failed:")),
    ).toHaveLength(1);
    expect(surface.recordings()).toBe(1);
  });

  it("does not paint idle over a recording that started after the stop", async () => {
    const surface = createSurface();
    await startRecording(surface);

    // A cancel and a stop overlap. The stop finishes first and leaves the idle
    // to the teardown; a new recording then takes the pill before the teardown
    // ends, so the teardown's late idle belongs to nobody and must be dropped.
    const finishFinalization = surface.holdFinalization();
    surface.beginTeardown();
    surface.controller.toggle();
    await settle();
    finishFinalization();
    await settle();
    expect(surface.log).toContain("idle-left-to-teardown");

    surface.controller.toggle();
    await settle();
    expect(surface.phases.at(-1)).toBe("recording");

    surface.finishTeardown(true);
    await settle();

    expect(surface.phases.at(-1)).toBe("recording");
    expect(surface.phases.filter((phase) => phase === "idle")).toHaveLength(0);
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
