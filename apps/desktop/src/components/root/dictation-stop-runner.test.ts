import { describe, expect, it, vi } from "vitest";

import {
  type DictationStopDeps,
  runDictationStop,
} from "./dictation-stop-runner";

/**
 * The stop ordering, executed rather than described.
 *
 * `DictationSideEffects` owns the closures, but the order it runs them in is
 * this function: gate held, capture, then either a handoff (gate open, idle
 * published, take finalized in the background) or a finalize inside the gate.
 * These cases drive that order with controlled capture, finalize and report
 * promises, so a stop that started waiting for persistence before releasing the
 * gate would fail here instead of being described in a comment.
 */

type Take = { detached: boolean; retiresSurface: boolean };
type Result = { shouldContinue: boolean };

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const flush = async (turns = 8) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

const createDeps = (
  overrides: Partial<DictationStopDeps<Take, Result>> = {},
): {
  deps: DictationStopDeps<Take, Result>;
  order: string[];
} => {
  const order: string[] = [];
  const deps: DictationStopDeps<Take, Result> = {
    holdGate: () => order.push("hold"),
    beginTake: () => {
      order.push("capture");
      return Promise.resolve({
        status: "captured" as const,
        take: { detached: false, retiresSurface: true },
      });
    },
    abortFailedStart: () => {
      order.push("abort");
      return Promise.resolve();
    },
    releaseGate: () => order.push("release"),
    publishIdle: () => {
      order.push("idle");
      return Promise.resolve();
    },
    retireSurface: () => order.push("retire"),
    retireSerialSurface: () => order.push("retire-serial"),
    runTake: () => {
      order.push("run");
      return Promise.resolve({ shouldContinue: false });
    },
    reportOutcome: () => order.push("report"),
    onDetachedHandoff: () => order.push("handoff"),
    onDetachedError: (error) => order.push(`detached-error:${String(error)}`),
    onCaptureError: (error) => order.push(`capture-error:${String(error)}`),
    onRetireError: (error) => order.push(`retire-error:${String(error)}`),
    ...overrides,
  };
  // The marker belongs to the sequence, not to the default fake: a case that
  // supplies its own capture still has to appear in the order.
  if (overrides.beginTake) {
    const capture = overrides.beginTake;
    deps.beginTake = () => {
      order.push("capture");
      return capture();
    };
  }
  return { deps, order };
};

describe("runDictationStop", () => {
  it("hands a detached take off only once the pill is free", async () => {
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({
          status: "captured" as const,
          take: { detached: true, retiresSurface: true },
        }),
    });

    await runDictationStop(deps);
    await flush();

    // Retire, then idle, then open the gate, and only then start the take: the
    // click the idle pill invites has to be honourable.
    expect(order).toEqual([
      "hold",
      "capture",
      "retire",
      "idle",
      "release",
      "handoff",
      "run",
      "report",
    ]);
  });

  it("does not wait for a detached take before opening the gate", async () => {
    // The persistence the take starts is the thing the user used to wait for.
    const finalize = deferred<Result>();
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({
          status: "captured" as const,
          take: { detached: true, retiresSurface: true },
        }),
      runTake: () => {
        order.push("run");
        return finalize.promise;
      },
    });

    await runDictationStop(deps);
    await flush();

    expect(order).toContain("release");
    expect(order).not.toContain("report");

    finalize.resolve({ shouldContinue: false });
    await flush();

    expect(order.indexOf("report")).toBeGreaterThan(order.indexOf("release"));
  });

  it("opens the gate and runs the take when retirement throws", async () => {
    // Retirement is bookkeeping the detached take no longer needs, but it runs
    // inside the gate. A throw there used to skip both the idle and the release,
    // which refuses every later recording, and the take never started at all.
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({
          status: "captured" as const,
          take: { detached: true, retiresSurface: true },
        }),
      retireSurface: () => {
        order.push("retire");
        throw new Error("surface already gone");
      },
    });

    await runDictationStop(deps);
    await flush();

    expect(order).toContain("retire-error:Error: surface already gone");
    expect(order).toEqual([
      "hold",
      "capture",
      "retire",
      "retire-error:Error: surface already gone",
      "idle",
      "release",
      "handoff",
      "run",
      "report",
    ]);
  });

  it("pays the idle and reports when serial retirement throws", async () => {
    // Serial retirement runs inside the gate, before the idle is asked for. A
    // throw there used to skip the request, so the gate opened with the pill
    // still on loading and nothing left to take it off.
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({
          status: "captured" as const,
          take: { detached: false, retiresSurface: false },
        }),
      retireSerialSurface: () => {
        order.push("retire-serial");
        throw new Error("surface already gone");
      },
    });

    await runDictationStop(deps);

    expect(order).toEqual([
      "hold",
      "capture",
      "run",
      "retire-serial",
      "retire-error:Error: surface already gone",
      "idle",
      "release",
      "report",
    ]);
  });

  it("keeps a serial take inside the gate", async () => {
    const finalize = deferred<Result>();
    const { deps, order } = createDeps({
      runTake: () => {
        order.push("run");
        return finalize.promise;
      },
    });

    const stop = runDictationStop(deps);
    await flush();

    // Review-before-insert and agent mode hold the pill until the take is done,
    // which is exactly what every stop did before the split.
    expect(order).toEqual(["hold", "capture", "run"]);

    finalize.resolve({ shouldContinue: true });
    await stop;

    expect(order.slice(3)).toEqual(["retire", "idle", "release", "report"]);
  });

  it("runs the serial teardown instead of retiring when the take keeps the surface", async () => {
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({
          status: "captured" as const,
          take: { detached: false, retiresSurface: false },
        }),
    });

    await runDictationStop(deps);

    expect(order).toContain("retire-serial");
    expect(order).not.toContain("retire");
  });

  it("tells the serial teardown whether the take finished", async () => {
    // A turn that produced nothing is not the turn agent mode keeps its
    // conversation for: it has to give the session and the mode back, or
    // ordinary dictation is refused until the panel is closed.
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({
          status: "captured" as const,
          take: { detached: false, retiresSurface: false },
        }),
      retireSerialSurface: (shouldContinue) =>
        order.push(`retire-serial:${String(shouldContinue)}`),
    });

    await runDictationStop(deps);

    // The default fake take answers `shouldContinue: false`.
    expect(order).toContain("retire-serial:false");
  });

  it("releases the gate when the capture fails", async () => {
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({ status: "failed" as const, message: "no audio" }),
    });

    await expect(runDictationStop(deps)).resolves.toBeNull();

    expect(order).toEqual(["hold", "capture", "abort", "release"]);
  });

  it("releases the gate when the capture throws", async () => {
    const { deps, order } = createDeps({
      beginTake: () => Promise.reject(new Error("device gone")),
    });

    await runDictationStop(deps);

    expect(order).toContain("capture-error:Error: device gone");
    expect(order).toContain("abort");
    expect(order[order.length - 1]).toBe("release");
  });

  it("releases the gate when a serial finalize throws", async () => {
    const { deps, order } = createDeps({
      runTake: () => Promise.reject(new Error("finalize exploded")),
    });

    await expect(runDictationStop(deps)).rejects.toThrow("finalize exploded");

    // A gate left held refuses every later recording, so the failure still pays
    // it back; the take's own failure surface is reported elsewhere. The pill is
    // on loading, and this stop is the only thing that can take it back, so the
    // idle is asked for as well -- while the gate is still held, like every
    // other path.
    expect(order.slice(-2)).toEqual(["idle", "release"]);
    expect(order).not.toContain("report");
  });

  it("reports a detached failure without wedging anything", async () => {
    const { deps, order } = createDeps({
      beginTake: () =>
        Promise.resolve({
          status: "captured" as const,
          take: { detached: true, retiresSurface: true },
        }),
      runTake: () => Promise.reject(new Error("provider down")),
    });

    await runDictationStop(deps);
    await flush();

    expect(order).toContain("detached-error:Error: provider down");
    expect(order).toContain("release");
  });

  it("holds the gate before it captures", async () => {
    const { deps, order } = createDeps();
    const holdBeforeCapture = vi.fn();

    await runDictationStop({
      ...deps,
      beginTake: () => {
        holdBeforeCapture(order.includes("hold"));
        return Promise.resolve({
          status: "captured" as const,
          take: { detached: false, retiresSurface: true },
        });
      },
    });

    // A click admitted between the hold and the capture would start a second
    // recording on a microphone the first one is still closing.
    expect(holdBeforeCapture).toHaveBeenCalledWith(true);
  });
});
