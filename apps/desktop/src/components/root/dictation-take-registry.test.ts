import { describe, expect, it, vi } from "vitest";
import {
  createDictationTakeRegistry,
  type CancellableDictationTake,
} from "./dictation-take-registry";

const createTake = (overrides: Partial<CancellableDictationTake> = {}) => ({
  cancelled: false,
  delivering: false,
  session: { cancel: vi.fn() },
  slot: { release: vi.fn() },
  ...overrides,
});

describe("dictation take registry", () => {
  it("marks the take cancelled so its finalize path skips delivery", () => {
    const registry = createDictationTakeRegistry();
    const take = createTake();
    registry.add(take);

    expect(registry.cancelAll()).toBe(1);

    expect(take.cancelled).toBe(true);
    expect(take.session.cancel).toHaveBeenCalledTimes(1);
  });

  it("cancels only the takes from the utterance a prompt names", () => {
    // The cancel toast the user confirms names the recording they just made. An
    // older take still finalizing is someone else's words and keeps them.
    const registry = createDictationTakeRegistry();
    const older = createTake({ utterance: 1 });
    const prompted = createTake({ utterance: 2 });
    registry.add(older);
    registry.add(prompted);

    expect(registry.cancelUtterance(2)).toBe(1);

    expect(prompted.cancelled).toBe(true);
    expect(older.cancelled).toBe(false);
    expect(older.slot.release).not.toHaveBeenCalled();
    expect(registry.size()).toBe(2);
  });

  it("cancels nothing when the utterance has no unfinished take", () => {
    const registry = createDictationTakeRegistry();
    registry.add(createTake({ utterance: 1 }));

    expect(registry.cancelUtterance(2)).toBe(0);
  });

  it("gives the delivery slot back so the next utterance is not blocked", () => {
    // A cancelled take never delivers, so holding its place in the queue would
    // stall the text of the recording the user made after it.
    const registry = createDictationTakeRegistry();
    const take = createTake();
    registry.add(take);

    registry.cancelAll();

    expect(take.slot.release).toHaveBeenCalledTimes(1);
  });

  it("keeps the slot of a take that is already typing until it has stopped", () => {
    // Releasing a delivering take's slot hands the field to the next take while
    // a native typing session may still be running, and the second take's
    // insertion is then refused as "already in progress". Its own `finally`
    // gives the slot back, after the typing has settled.
    const registry = createDictationTakeRegistry();
    const typing = createTake({ delivering: true });
    registry.add(typing);

    expect(registry.cancelAll()).toBe(1);

    expect(typing.cancelled).toBe(true);
    expect(typing.session.cancel).toHaveBeenCalledTimes(1);
    expect(typing.slot.release).not.toHaveBeenCalled();
  });

  it("reports that there was nothing to cancel", () => {
    // The cancel shortcut falls back to aborting a recording when this returns
    // zero, which is the case where the user cancelled during capture.
    const registry = createDictationTakeRegistry();
    expect(registry.cancelAll()).toBe(0);
  });

  it("cancels once, however many times the shortcut is confirmed", () => {
    const registry = createDictationTakeRegistry();
    const take = createTake();
    registry.add(take);

    expect(registry.cancelAll()).toBe(1);
    // The take stays registered until its finalize ends, so the second press
    // must not claim it cancelled something.
    expect(registry.cancelAll()).toBe(0);

    expect(take.session.cancel).toHaveBeenCalledTimes(1);
    expect(take.slot.release).toHaveBeenCalledTimes(1);
  });

  it("keeps cancelling even when one session refuses to stop", () => {
    const onCancelError = vi.fn();
    const registry = createDictationTakeRegistry(onCancelError);
    const failing = createTake({
      session: {
        cancel: () => {
          throw new Error("sidecar already exited");
        },
      },
    });
    const healthy = createTake();
    registry.add(failing);
    registry.add(healthy);

    expect(registry.cancelAll()).toBe(2);

    expect(onCancelError).toHaveBeenCalledTimes(1);
    expect(healthy.cancelled).toBe(true);
    expect(healthy.slot.release).toHaveBeenCalledTimes(1);
  });

  it("still releases the slot and the rest of the takes when the reporter throws", () => {
    // The reporter is a logger. One that throws must not become the reason a
    // cancelled take keeps its place in the delivery order: this take is already
    // marked cancelled, so a retry skips it and the slot would never come back.
    const registry = createDictationTakeRegistry(() => {
      throw new Error("logger is broken");
    });
    const failing = createTake({
      session: {
        cancel: () => {
          throw new Error("sidecar already exited");
        },
      },
    });
    const healthy = createTake();
    registry.add(failing);
    registry.add(healthy);

    expect(registry.cancelAll()).toBe(2);

    expect(failing.slot.release).toHaveBeenCalledTimes(1);
    expect(healthy.cancelled).toBe(true);
    expect(healthy.slot.release).toHaveBeenCalledTimes(1);
  });

  it("reports how many takes are unfinished, so a shortcut can stay live", () => {
    // The cancel shortcut is otherwise disabled when no session is active,
    // which is exactly the window a finalizing take lives in.
    const counts: number[] = [];
    const registry = createDictationTakeRegistry<ReturnType<typeof createTake>>(
      undefined,
      (size) => counts.push(size),
    );
    const first = createTake();
    const second = createTake();

    registry.add(first);
    registry.add(second);
    registry.remove(first);

    expect(counts).toEqual([1, 2, 1]);
  });

  it("forgets a take once it has finished, so a later cancel misses it", () => {
    const registry = createDictationTakeRegistry();
    const take = createTake();
    registry.add(take);
    expect(registry.size()).toBe(1);

    registry.remove(take);

    expect(registry.size()).toBe(0);
    expect(registry.cancelAll()).toBe(0);
    expect(take.cancelled).toBe(false);
    expect(take.slot.release).not.toHaveBeenCalled();
  });
});
