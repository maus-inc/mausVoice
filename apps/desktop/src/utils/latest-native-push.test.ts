import { afterEach, describe, expect, it, vi } from "vitest";
import { createLatestNativePush } from "./latest-native-push";

describe("createLatestNativePush", () => {
  afterEach(() => vi.useRealTimers());

  it("bounds unresolved calls, coalesces waiting values, and repairs late delivery", async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    const finish: Record<string, () => void> = {};
    let applied = "";
    const report = vi.fn();
    const push = createLatestNativePush(
      (value: string) => {
        sent.push(value);
        if (value === "first" || value === "second") {
          return new Promise<void>((resolve) => {
            finish[value] = () => {
              applied = value;
              resolve();
            };
          });
        }
        applied = value;
        return Promise.resolve();
      },
      report,
      5000,
    );

    push("first");
    await vi.advanceTimersByTimeAsync(0);
    push("second");
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual(["first", "second"]);

    // The timeout settles the waiter, not the underlying native call. A
    // second stalled call must not allow every later preference to start yet
    // another unresolved operation.
    push("third");
    await vi.advanceTimersByTimeAsync(5000);
    push("latest");
    await vi.advanceTimersByTimeAsync(30000);
    expect(sent).toEqual(["first", "second"]);
    expect(report).toHaveBeenCalledTimes(2);

    // Once one slot really settles, only the latest queued choice is sent.
    finish.first();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["first", "second", "latest"]);
    expect(applied).toBe("latest");

    // The other old call can still land afterwards and must be repaired too.
    finish.second();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["first", "second", "latest", "latest"]);
    expect(applied).toBe("latest");
  });

  it("reopens a slot when a timed-out call rejects late", async () => {
    vi.useFakeTimers();
    let rejectFirst: (reason: Error) => void = () => {};
    let resolveSecond: () => void = () => {};
    const sent: string[] = [];
    const report = vi.fn();
    const push = createLatestNativePush(
      (value: string) => {
        sent.push(value);
        if (value === "first") {
          return new Promise<void>((_, reject) => {
            rejectFirst = reject;
          });
        }
        if (value === "second") {
          return new Promise<void>((resolve) => {
            resolveSecond = resolve;
          });
        }
        return Promise.resolve();
      },
      report,
      5000,
    );
    push("first");
    await vi.advanceTimersByTimeAsync(0);
    push("second");
    await vi.advanceTimersByTimeAsync(5000);
    push("latest");
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual(["first", "second"]);
    rejectFirst(new Error("late failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["first", "second", "latest"]);
    expect(report).toHaveBeenCalledTimes(2);
    resolveSecond();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["first", "second", "latest", "latest"]);
  });

  it("repairs an older timed-out write that applies before rejecting", async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    let applied = "";
    let rejectOld: () => void = () => {};
    const push = createLatestNativePush(
      (value: string) => {
        sent.push(value);
        if (value === "old") {
          return new Promise<void>((_, reject) => {
            rejectOld = () => {
              applied = value;
              reject(new Error("reply lost after write"));
            };
          });
        }
        applied = value;
        return Promise.resolve();
      },
      vi.fn(),
      5000,
    );
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("latest");
    await vi.advanceTimersByTimeAsync(0);
    expect(applied).toBe("latest");
    rejectOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(["old", "latest", "latest"]);
    expect(applied).toBe("latest");
  });

  it("retries a failed repair after an older write applies and rejects", async () => {
    vi.useFakeTimers();
    let rejectOld: () => void = () => {};
    let applied = "";
    let latestAttempts = 0;
    const sent: string[] = [];
    const push = createLatestNativePush(
      (value: string) => {
        sent.push(value);
        if (value === "old") {
          return new Promise<void>((_, reject) => {
            rejectOld = () => {
              applied = value;
              reject(new Error("reply lost after write"));
            };
          });
        }
        latestAttempts += 1;
        if (latestAttempts === 2)
          return Promise.reject(new Error("repair failed"));
        applied = value;
        return Promise.resolve();
      },
      vi.fn(),
      5000,
    );
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("latest");
    await vi.advanceTimersByTimeAsync(0);
    rejectOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(applied).toBe("old");
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(["old", "latest", "latest", "latest"]);
    expect(applied).toBe("latest");
  });

  it("gives a stale late delivery a fresh bounded repair budget", async () => {
    vi.useFakeTimers();
    let rejectOld: () => void = () => {};
    let applied = "";
    let latestAttempts = 0;
    const push = createLatestNativePush(
      (value: string) => {
        if (value === "old") {
          return new Promise<void>((_, reject) => {
            rejectOld = () => {
              applied = value;
              reject(new Error("reply lost after write"));
            };
          });
        }
        latestAttempts += 1;
        if (latestAttempts <= 9)
          return Promise.reject(new Error("unavailable"));
        applied = value;
        return Promise.resolve();
      },
      vi.fn(),
      5000,
    );
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("latest");
    await vi.advanceTimersByTimeAsync(100000);
    expect(latestAttempts).toBe(8);
    rejectOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(latestAttempts).toBe(9);
    await vi.advanceTimersByTimeAsync(500);
    expect(latestAttempts).toBe(10);
    expect(applied).toBe("latest");
  });

  it("stops again after a stale delivery exhausts the new repair budget", async () => {
    vi.useFakeTimers();
    let rejectOld: () => void = () => {};
    const send = vi.fn((value: string) => {
      if (value === "old") {
        return new Promise<void>((_, reject) => {
          rejectOld = () => reject(new Error("late failure"));
        });
      }
      return Promise.reject(new Error("unavailable"));
    });
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("latest");
    await vi.advanceTimersByTimeAsync(100000);
    expect(send).toHaveBeenCalledTimes(9);
    rejectOld();
    await vi.advanceTimersByTimeAsync(100000);
    expect(send).toHaveBeenCalledTimes(17);
    await vi.advanceTimersByTimeAsync(100000);
    expect(send).toHaveBeenCalledTimes(17);
  });

  it("retries an unavailable overlay with backoff until it accepts the choice", async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("native pill is unavailable"))
      .mockRejectedValueOnce(new Error("native pill is unavailable"))
      .mockResolvedValue();
    const report = vi.fn();
    const push = createLatestNativePush(send, report);

    push("line-only");
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "line-only",
      "line-only",
      "line-only",
    ]);
    expect(report).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("stops retrying when no overlay exists and resets the budget on a new choice", async () => {
    vi.useFakeTimers();
    const start = Date.now();
    const attempts: number[] = [];
    const send = vi.fn<(value: string) => Promise<void>>(() => {
      attempts.push(Date.now() - start);
      return Promise.reject(new Error("unavailable"));
    });
    const report = vi.fn();
    const push = createLatestNativePush(send, report);
    push("first");
    await vi.advanceTimersByTimeAsync(120000);
    expect(attempts).toEqual([0, 500, 1500, 3500, 7500, 15500, 31500, 61500]);
    expect(send).toHaveBeenCalledTimes(8);
    expect(report).toHaveBeenCalledTimes(8);
    expect(vi.getTimerCount()).toBe(0);
    push("second");
    await vi.advanceTimersByTimeAsync(500);
    expect(send.mock.calls.slice(-2).map(([value]) => value)).toEqual([
      "second",
      "second",
    ]);
  });

  it("cancels a stale retry and sends a new choice immediately", async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("native pill is unavailable"))
      .mockResolvedValue();
    const push = createLatestNativePush(send, vi.fn());
    push("old");
    await vi.advanceTimersByTimeAsync(0);
    push("new");
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([value]) => value)).toEqual(["old", "new"]);
    await vi.advanceTimersByTimeAsync(30000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("uses the spare slot to retry a timed-out choice without another user change", async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>(() => {}))
      .mockResolvedValue();
    const report = vi.fn();
    const push = createLatestNativePush(send, report, 5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(5499);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "desired",
      "desired",
    ]);
    expect(report).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("cancels a timeout retry when the original call completes before backoff", async () => {
    vi.useFakeTimers();
    let finish: () => void = () => {};
    const send = vi.fn<(value: string) => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(5000);
    finish();
    await vi.advanceTimersByTimeAsync(120000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not exceed two hung calls and resumes with the newest choice", async () => {
    vi.useFakeTimers();
    let finishFirst: () => void = () => {};
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockImplementationOnce(() => new Promise<void>(() => {}))
      .mockResolvedValue();
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("old");
    await vi.advanceTimersByTimeAsync(12000);
    push("new");
    await vi.advanceTimersByTimeAsync(120000);
    expect(send.mock.calls.map(([value]) => value)).toEqual(["old", "old"]);
    finishFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "old",
      "old",
      "new",
    ]);
  });

  it("drops a queued timeout retry when an in-flight copy succeeds", async () => {
    vi.useFakeTimers();
    let finishFirst: () => void = () => {};
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockImplementationOnce(() => new Promise<void>(() => {}))
      .mockResolvedValue();
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(12000);
    expect(send).toHaveBeenCalledTimes(2);
    finishFirst();
    await vi.advanceTimersByTimeAsync(30000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not discard a queued stale-write repair when a newer reply arrives", async () => {
    vi.useFakeTimers();
    let finishOld: () => void = () => {};
    let finishDesired: () => void = () => {};
    let applied = "";
    const send = vi.fn((value: string): Promise<void> => {
      if (value === "old") {
        return new Promise<void>((resolve) => {
          finishOld = () => {
            applied = value;
            resolve();
          };
        });
      }
      applied = value;
      if (send.mock.calls.length === 2) {
        return new Promise<void>((resolve) => {
          finishDesired = resolve;
        });
      }
      return Promise.resolve();
    });
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(0);
    finishOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(applied).toBe("old");
    expect(send).toHaveBeenCalledTimes(2);
    finishDesired();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "old",
      "desired",
      "desired",
    ]);
    expect(applied).toBe("desired");
  });

  it("retries a failed repair despite a late reply to a pre-stale write", async () => {
    vi.useFakeTimers();
    let finishOld: () => void = () => {};
    let finishDesired: () => void = () => {};
    let applied = "";
    const send = vi.fn((value: string): Promise<void> => {
      if (value === "old") {
        return new Promise<void>((resolve) => {
          finishOld = () => {
            applied = value;
            resolve();
          };
        });
      }
      if (send.mock.calls.length === 2) {
        applied = value;
        return new Promise<void>((resolve) => {
          finishDesired = resolve;
        });
      }
      if (send.mock.calls.length === 3)
        return Promise.reject(new Error("repair unavailable"));
      applied = value;
      return Promise.resolve();
    });
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(0);
    finishOld();
    await vi.advanceTimersByTimeAsync(0);
    finishDesired();
    await vi.advanceTimersByTimeAsync(0);
    expect(applied).toBe("old");
    expect(send).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(500);
    expect(send).toHaveBeenCalledTimes(4);
    expect(applied).toBe("desired");
  });

  it("retries a late rejection if no newer attempt has succeeded", async () => {
    vi.useFakeTimers();
    let reject: (reason: Error) => void = () => {};
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, fail) => {
            reject = fail;
          }),
      )
      .mockResolvedValue();
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(5000);
    reject(new Error("late unavailable"));
    await vi.advanceTimersByTimeAsync(499);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "desired",
      "desired",
    ]);
  });

  it("does not retry a late rejection after a newer attempt delivered the same choice", async () => {
    vi.useFakeTimers();
    let finishOld: () => void = () => {};
    let rejectDesired: (reason: Error) => void = () => {};
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            rejectDesired = reject;
          }),
      )
      .mockResolvedValue();
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(5000);
    finishOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "old",
      "desired",
      "desired",
    ]);
    rejectDesired(new Error("late failure"));
    await vi.advanceTimersByTimeAsync(30000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("retries a failed repair even if the desired choice had previously succeeded", async () => {
    vi.useFakeTimers();
    let finishOld: () => void = () => {};
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(new Error("repair failed"))
      .mockResolvedValue();
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(0);
    finishOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "old",
      "desired",
      "desired",
    ]);
    await vi.advanceTimersByTimeAsync(500);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "old",
      "desired",
      "desired",
      "desired",
    ]);
  });

  it("does not cancel a repair retry on a pre-stale write's late success", async () => {
    vi.useFakeTimers();
    let finishOld: () => void = () => {};
    let finishDesired: () => void = () => {};
    const send = vi
      .fn<(value: string) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishDesired = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("repair failed"))
      .mockResolvedValue();
    const push = createLatestNativePush(send, vi.fn(), 5000);
    push("old");
    await vi.advanceTimersByTimeAsync(5000);
    push("desired");
    await vi.advanceTimersByTimeAsync(5000);
    finishOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "old",
      "desired",
      "desired",
    ]);
    finishDesired();
    await vi.advanceTimersByTimeAsync(500);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "old",
      "desired",
      "desired",
      "desired",
    ]);
    await vi.advanceTimersByTimeAsync(30000);
    expect(send).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("converges after adversarial delivery and rejection orders", async () => {
    vi.useFakeTimers();
    let randomState = 0x6d617573;
    const random = (limit: number) => {
      randomState ^= randomState << 13;
      randomState ^= randomState >>> 17;
      randomState ^= randomState << 5;
      randomState >>>= 0;
      return randomState % limit;
    };

    for (let scenario = 0; scenario < 64; scenario += 1) {
      let desired = "";
      let applied = "";
      const pending: Array<{
        value: string;
        done: boolean;
        resolve: () => void;
        reject: (error: Error) => void;
      }> = [];
      let peakOutstanding = 0;
      const push = createLatestNativePush(
        (value: string) =>
          new Promise<void>((resolve, reject) => {
            pending.push({ value, done: false, resolve, reject });
            // Record the peak here and assert it in the test body: an expect that
            // throws inside this executor becomes a rejected send, which the push
            // reports to a mock nobody checks.
            peakOutstanding = Math.max(
              peakOutstanding,
              pending.filter((item) => !item.done).length,
            );
          }),
        vi.fn(),
        5000,
      );
      const settle = (item: (typeof pending)[number], fail: boolean) => {
        item.done = true;
        // A transport failure can be observed after the side effect.
        applied = item.value;
        if (fail) item.reject(new Error("ambiguous failure"));
        else item.resolve();
      };
      const choose = () => {
        desired = ["a", "b", "c"][random(3)];
        push(desired);
      };
      choose();
      await vi.advanceTimersByTimeAsync(0);
      for (let step = 0; step < 24; step += 1) {
        if (random(3) === 0) choose();
        await vi.advanceTimersByTimeAsync([0, 500, 5000, 8000][random(4)]);
        const outstanding = pending.filter((item) => !item.done);
        if (outstanding.length > 0 && random(3) !== 0) {
          settle(outstanding[random(outstanding.length)], random(2) === 0);
          await vi.advanceTimersByTimeAsync(0);
        }
      }
      // Eventually the transport becomes available and every remaining call
      // succeeds. Drain real outstanding operations, then any bounded retries.
      for (let step = 0; step < 40; step += 1) {
        const outstanding = pending.filter((item) => !item.done);
        if (outstanding.length > 0) {
          settle(outstanding[random(outstanding.length)], false);
          await vi.advanceTimersByTimeAsync(0);
        } else if (vi.getTimerCount() > 0) {
          await vi.advanceTimersByTimeAsync(30000);
        } else {
          break;
        }
      }
      expect(
        pending.filter((item) => !item.done),
        `scenario ${scenario}`,
      ).toEqual([]);
      expect(vi.getTimerCount(), `scenario ${scenario}`).toBe(0);
      expect(applied, `scenario ${scenario}`).toBe(desired);
      expect(peakOutstanding, `scenario ${scenario}`).toBeLessThanOrEqual(2);
    }
  });

  it("converges when side effects and replies occur in different orders", async () => {
    vi.useFakeTimers();
    let seed = 0x428429;
    const random = (limit: number) => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      seed >>>= 0;
      return seed % limit;
    };
    for (let scenario = 0; scenario < 128; scenario += 1) {
      let desired = "";
      let applied = "";
      const calls: Array<{
        value: string;
        effect: boolean;
        done: boolean;
        resolve: () => void;
        reject: (error: Error) => void;
      }> = [];
      let peakOutstanding = 0;
      const push = createLatestNativePush(
        (value: string) =>
          new Promise<void>((resolve, reject) => {
            calls.push({ value, effect: false, done: false, resolve, reject });
            // Asserted in the test body; see the note in the converges test above.
            peakOutstanding = Math.max(
              peakOutstanding,
              calls.filter((call) => !call.done).length,
            );
          }),
        vi.fn(),
        5000,
      );
      const effect = (call: (typeof calls)[number]) => {
        call.effect = true;
        applied = call.value;
      };
      const settle = (call: (typeof calls)[number], reject: boolean) => {
        if (!reject && !call.effect) effect(call);
        call.done = true;
        if (reject) call.reject(new Error("reply failed"));
        else call.resolve();
      };
      const choose = () => {
        desired = ["a", "b", "c"][random(3)];
        push(desired);
      };
      choose();
      await vi.advanceTimersByTimeAsync(0);
      for (let step = 0; step < 32; step += 1) {
        if (random(4) === 0) choose();
        await vi.advanceTimersByTimeAsync([0, 500, 5000, 8000][random(4)]);
        const outstanding = calls.filter((call) => !call.done);
        if (outstanding.length > 0) {
          const call = outstanding[random(outstanding.length)];
          if (!call.effect && random(2) === 0) effect(call);
          if (random(3) !== 0) settle(call, random(2) === 0);
          await vi.advanceTimersByTimeAsync(0);
        }
      }
      for (let step = 0; step < 60; step += 1) {
        const outstanding = calls.filter((call) => !call.done);
        if (outstanding.length > 0) {
          settle(outstanding[random(outstanding.length)], false);
          await vi.advanceTimersByTimeAsync(0);
        } else if (vi.getTimerCount() > 0) {
          await vi.advanceTimersByTimeAsync(30000);
        } else break;
      }
      expect(
        calls.filter((call) => !call.done),
        `scenario ${scenario}`,
      ).toEqual([]);
      expect(vi.getTimerCount(), `scenario ${scenario}`).toBe(0);
      expect(applied, `scenario ${scenario}`).toBe(desired);
      expect(peakOutstanding, `scenario ${scenario}`).toBeLessThanOrEqual(2);
    }
  });

  it("continues with the latest choice after a synchronous send failure", async () => {
    vi.useFakeTimers();
    const report = vi.fn();
    const send = vi.fn((value: string): Promise<void> => {
      if (value === "first") throw new Error("transport unavailable");
      return Promise.resolve();
    });
    const push = createLatestNativePush(send, report, 5000);
    push("first");
    push("latest");
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([value]) => value)).toEqual([
      "first",
      "latest",
    ]);
    expect(report).toHaveBeenCalledTimes(1);
  });
});
