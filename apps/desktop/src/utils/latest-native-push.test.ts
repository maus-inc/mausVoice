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
