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
    // tail it chained onto moves it. The third slot is what makes that
    // distinction observable -- with two slots, an implementation that chained
    // each slot onto its own completion would pass this too, because nothing
    // was waiting behind the second.
    const queue = createDictationDeliveryQueue();
    const first = queue.reserve();
    const second = queue.reserve();
    const third = queue.reserve();

    let secondOpened = false;
    let thirdOpened = false;
    const observed = Promise.all([
      second.barrier.then(() => {
        secondOpened = true;
      }),
      third.barrier.then(() => {
        thirdOpened = true;
      }),
    ]);
    second.release();
    await settle();
    expect(secondOpened).toBe(false);
    // Releasing the second slot early must not let the third overtake the first.
    expect(thirdOpened).toBe(false);

    // The first slot is the one still holding: it is the only release that can
    // move the second, and the third cannot open before the second's own
    // release has been counted.
    expect(queue.pending()).toBe(2);
    first.release();
    await settle();
    expect(secondOpened).toBe(true);
    expect(thirdOpened).toBe(true);

    second.release();
    third.release();
    // Every barrier has opened by here, so this settles rather than waits.
    await observed;
    expect(queue.pending()).toBe(0);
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
  it("holds the slot while the settle is pending, and releases it when it rejects", async () => {
    const queue = createDictationDeliveryQueue();
    const failed = queue.reserve();
    const next = queue.reserve();
    let nextOpened = false;
    void next.barrier.then(() => {
      nextOpened = true;
    });

    let rejectSettle!: (error: unknown) => void;
    const settles = new Promise<unknown>((_resolve, reject) => {
      rejectSettle = reject;
    });
    // The release follows the wait, as it does in the finalize path. A promise
    // that has already rejected would resolve this sequence immediately and
    // prove nothing about the wait.
    const finishing = settleBeforeRelease(settles).then(() => {
      failed.release();
    });
    await settle();

    // Still typing: the slot is held, so the next take cannot deliver.
    expect(nextOpened).toBe(false);
    expect(queue.pending()).toBe(2);

    // The failure belongs to `persist`; the wait itself must not reject, or the
    // release would be skipped and `next` would wait forever.
    rejectSettle(new Error("typing session died"));
    await finishing;
    await settle();

    expect(nextOpened).toBe(true);
    expect(queue.pending()).toBe(1);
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

  it("keeps every take off the pill while an abort still holds it", () => {
    // The abort's native stop and cleanup have not finished, so the microphone
    // is still held. The abort publishes the idle itself afterwards, which is
    // why standing down here does not leave the pill stuck on loading.
    const pill = { hasActiveTake: false, activeRecordingMode: null };
    expect(
      shouldPublishTakeIdle(true, { ...pill, teardownOwnsIdle: true }),
    ).toBe(false);
    expect(
      shouldPublishTakeIdle(false, { ...pill, teardownOwnsIdle: true }),
    ).toBe(false);
    expect(
      shouldPublishTakeIdle(true, { ...pill, teardownOwnsIdle: false }),
    ).toBe(true);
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
  it("keeps a plain dictation stop serial until the transcript is inserted", () => {
    // The pill is held from capture through transcription, polishing and
    // insertion; only a completed delivery releases it. Detaching here would
    // let a second recording overlap the first take's transcription.
    expect(
      shouldDetachFinalize({ mode: "dictate", reviewBeforeInsert: false }),
    ).toBe(false);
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
