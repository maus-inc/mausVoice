import { expect, it } from "vitest";
import {
  beginDeleteOrder,
  beginOnboardingHotkeyWrite,
  beginShortcutBaseline,
  deleteRestoreIndex,
  endDeleteOrder,
  endShortcutBaseline,
  enqueueHotkeyWrite,
  finishOnboardingHotkeyWrite,
  hasNewerOptimisticHotkeyWrite,
  hasPendingHotkeyWrites,
  markOptimisticHotkeyWrite,
  snapshotHotkeyWrites,
  snapshotOptimisticHotkeyRevision,
} from "./hotkey-write-queue";

it("continues later shortcut writes after a rejected write", async () => {
  const first = enqueueHotkeyWrite(async () => {
    throw new Error("write failed");
  });
  const second = enqueueHotkeyWrite(async () => "saved");
  await expect(first).rejects.toThrow("write failed");
  await expect(second).resolves.toBe("saved");
});

it("tracks pending writes and retains per-row revisions until the queue drains", async () => {
  let release!: () => void;
  const first = enqueueHotkeyWrite(
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  const revision = snapshotOptimisticHotkeyRevision();
  markOptimisticHotkeyWrite("one");
  const second = enqueueHotkeyWrite(async () => {
    throw new Error("write failed");
  });
  const rejected = expect(second).rejects.toThrow("write failed");
  expect(hasPendingHotkeyWrites()).toBe(true);
  expect(hasNewerOptimisticHotkeyWrite("one", revision)).toBe(true);
  expect(hasNewerOptimisticHotkeyWrite("two", revision)).toBe(false);
  await Promise.resolve();
  release();
  await first;
  expect(hasPendingHotkeyWrites()).toBe(true);
  await rejected;
  await snapshotHotkeyWrites().drained;
  expect(hasPendingHotkeyWrites()).toBe(false);
  expect(hasNewerOptimisticHotkeyWrite("one", revision)).toBe(false);
});

const beginDelete = (id: string, ids: string[]) => {
  beginShortcutBaseline(id, undefined);
  beginDeleteOrder(id, ids, ids);
};
const endDelete = (id: string) => {
  endShortcutBaseline(id);
  endDeleteOrder();
};

it("places a failed delete after its surviving predecessor", () => {
  beginDelete("a", ["p", "a", "b"]);
  beginDelete("b", ["p", "b"]);
  // a comes back first, into the list both deletes left behind.
  const afterA = ["p"];
  const atA = deleteRestoreIndex(afterA, "a");
  afterA.splice(atA, 0, "a");
  expect(afterA).toEqual(["p", "a"]);
  // b must land after a, not at the index it read before a was removed.
  const atB = deleteRestoreIndex(afterA, "b");
  afterA.splice(atB, 0, "b");
  expect(afterA).toEqual(["p", "a", "b"]);
  endDelete("a");
  endDelete("b");
});

it("does not resurrect a delete that succeeded", () => {
  beginDelete("a", ["p", "a", "b"]);
  beginDelete("b", ["p", "b"]);
  endDelete("a"); // a really went
  const ids = ["p"];
  ids.splice(deleteRestoreIndex(ids, "b"), 0, "b");
  expect(ids).toEqual(["p", "b"]);
  endDelete("b");
});

it("keeps rows added while the deletes were in flight", () => {
  beginDelete("a", ["p", "a"]);
  const ids = ["p", "new"];
  ids.splice(deleteRestoreIndex(ids, "a"), 0, "a");
  expect(ids).toEqual(["p", "a", "new"]);
  endDelete("a");
});

it("retains the delete order until a later write for the row settles", () => {
  beginDelete("a", ["a", "b"]);
  beginShortcutBaseline("a", undefined);
  endDelete("a");
  expect(deleteRestoreIndex(["b"], "a")).toBe(0);
  endShortcutBaseline("a");
  expect(deleteRestoreIndex(["b"], "a")).toBe(1);
});

it("retains the delete order across an overlapping onboarding write", () => {
  beginDelete("a", ["a", "b"]);
  beginOnboardingHotkeyWrite("a", undefined);
  endDelete("a");
  expect(deleteRestoreIndex(["b"], "a")).toBe(0);
  finishOnboardingHotkeyWrite("a");
  expect(deleteRestoreIndex(["b"], "a")).toBe(1);
});

it("falls back to the end once the run of deletes is over", () => {
  beginDelete("a", ["p", "a"]);
  endDelete("a");
  expect(deleteRestoreIndex(["p"], "a")).toBe(1);
});
