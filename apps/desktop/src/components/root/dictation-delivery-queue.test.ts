import { describe, expect, it } from "vitest";
import {
  createDictationDeliveryQueue,
  settleBeforeRelease,
  shouldDetachFinalize,
  shouldPublishTakeIdle,
} from "./dictation-delivery-queue";

const settle = async (turns = 8) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

describe("dictation delivery queue", () => {
  it("lets the first take deliver without waiting", async () => {
    const queue = createDictationDeliveryQueue();
    const first = queue.reserve();

    let delivered = false;
    void first.barrier.then(() => {
      delivered = true;
    });
    await settle();

    expect(delivered).toBe(true);
  });

  it("holds a later take until every earlier take has delivered", async () => {
    const queue = createDictationDeliveryQueue();
    const first = queue.reserve();
    const second = queue.reserve();
    const third = queue.reserve();

    const order: string[] = [];
    void first.barrier.then(() => order.push("first"));
    void second.barrier.then(() => order.push("second"));
    void third.barrier.then(() => order.push("third"));

    await settle();
    expect(order).toEqual(["first"]);

    first.release();
    await settle();
    expect(order).toEqual(["first", "second"]);

    second.release();
    await settle();
    expect(order).toEqual(["first", "second", "third"]);

    third.release();
    await settle();
    expect(order).toEqual(["first", "second", "third"]);
  });

  it("does not depend on the order the earlier takes release", async () => {
    // The slot's barrier is the tail as it was at reservation, so a middle slot
    // releasing early cannot let a later one through: only the release of the
    // tail it chained onto moves it.
    const queue = createDictationDeliveryQueue();
    const first = queue.reserve();
    const second = queue.reserve();

    let secondOpened = false;
    void second.barrier.then(() => {
      secondOpened = true;
    });
    second.release();
    await settle();
    expect(secondOpened).toBe(false);

    first.release();
    await settle();
    expect(secondOpened).toBe(true);
  });

  it("releases once, however many times a take reports its delivery done", async () => {
    const queue = createDictationDeliveryQueue();
    const slot = queue.reserve();
    expect(queue.pending()).toBe(1);

    slot.release();
    slot.release();
    slot.release();

    expect(queue.pending()).toBe(0);
    expect(slot.isReleased()).toBe(true);
    await settle();
  });

  it("reports the pending deliveries a reader can still be waiting on", async () => {
    const queue = createDictationDeliveryQueue();
    expect(queue.pending()).toBe(0);
    const first = queue.reserve();
    const second = queue.reserve();
    expect(queue.pending()).toBe(2);

    first.release();
    expect(queue.pending()).toBe(1);
    second.release();
    expect(queue.pending()).toBe(0);
  });

  it("handles a take that arrives while the tail is already waiting", async () => {
    const queue = createDictationDeliveryQueue();
    const first = queue.reserve();
    // The interims of the next recording take this snapshot at start.
    const startTail = queue.tail();
    let tailOpened = false;
    void startTail.then(() => {
      tailOpened = true;
    });

    await settle();
    expect(tailOpened).toBe(false);

    const second = queue.reserve();
    first.release();
    await settle();
    // The second slot is behind the first as well, and the tail a start read
    // earlier still opens on the first delivery, not on the second.
    expect(tailOpened).toBe(true);
    second.release();
    await settle();
  });
});

describe("settleBeforeRelease", () => {
  it("waits for a settle and gives the slot back when it rejects", async () => {
    const queue = createDictationDeliveryQueue();
    const failed = queue.reserve();
    const next = queue.reserve();
    let nextOpened = false;
    void next.barrier.then(() => {
      nextOpened = true;
    });

    const settles = Promise.reject(new Error("typing session died"));
    // The failure belongs to `persist`; the wait itself must not reject, or the
    // release below would be skipped and `next` would wait forever.
    await settleBeforeRelease(settles);
    failed.release();
    await settle();

    expect(nextOpened).toBe(true);
  });

  it("returns immediately for a take that never deferred anything", async () => {
    await expect(settleBeforeRelease(undefined)).resolves.toBeUndefined();
  });
});

describe("shouldPublishTakeIdle", () => {
  it("lets a serial take keep drawing on the pill it owns", () => {
    // Review-before-insert leaves `activeRecordingMode` set while the take is
    // post-processing, and that take still owns the surface.
    expect(
      shouldPublishTakeIdle(false, {
        hasActiveTake: true,
        activeRecordingMode: "dictate",
      }),
    ).toBe(true);
  });

  it("keeps a detached take off a pill a recording holds", () => {
    expect(
      shouldPublishTakeIdle(true, {
        hasActiveTake: true,
        activeRecordingMode: null,
      }),
    ).toBe(false);
    expect(
      shouldPublishTakeIdle(true, {
        hasActiveTake: false,
        activeRecordingMode: "dictate",
      }),
    ).toBe(false);
  });

  it("lets a detached take fill an idle pill", () => {
    expect(
      shouldPublishTakeIdle(true, {
        hasActiveTake: false,
        activeRecordingMode: null,
      }),
    ).toBe(true);
  });
});

describe("shouldDetachFinalize", () => {
  it("detaches a dictation stop that does not wait for a review", () => {
    expect(
      shouldDetachFinalize({ mode: "dictate", reviewBeforeInsert: false }),
    ).toBe(true);
  });

  it("keeps review-before-insert on the pill", () => {
    // The review card already refuses a new take, so releasing the pill there
    // would invite a click that is refused.
    expect(
      shouldDetachFinalize({ mode: "dictate", reviewBeforeInsert: true }),
    ).toBe(false);
  });

  it("keeps agent mode serial", () => {
    // Agent stops answer on the pill and keep their conversation open.
    expect(
      shouldDetachFinalize({ mode: "agent", reviewBeforeInsert: false }),
    ).toBe(false);
    expect(
      shouldDetachFinalize({ mode: "agent", reviewBeforeInsert: true }),
    ).toBe(false);
  });
});
