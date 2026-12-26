import { expect, it } from "vitest";
import {
  beginDeleteOrder,
  deleteRestoreIndex,
  endDeleteOrder,
  enqueueHotkeyWrite,
} from "./hotkey-write-queue";

it("continues later shortcut writes after a rejected write", async () => {
  const first = enqueueHotkeyWrite(async () => {
    throw new Error("write failed");
  });
  const second = enqueueHotkeyWrite(async () => "saved");
  await expect(first).rejects.toThrow("write failed");
  await expect(second).resolves.toBe("saved");
});

it("places a failed delete after its surviving predecessor", () => {
  beginDeleteOrder(["p", "a", "b"]);
  beginDeleteOrder(["p", "b"]);
  // a comes back first, into the list both deletes left behind.
  const afterA = ["p"];
  const atA = deleteRestoreIndex(afterA, "a");
  afterA.splice(atA, 0, "a");
  expect(afterA).toEqual(["p", "a"]);
  // b must land after a, not at the index it read before a was removed.
  const atB = deleteRestoreIndex(afterA, "b");
  afterA.splice(atB, 0, "b");
  expect(afterA).toEqual(["p", "a", "b"]);
  endDeleteOrder();
  endDeleteOrder();
});

it("does not resurrect a delete that succeeded", () => {
  beginDeleteOrder(["p", "a", "b"]);
  beginDeleteOrder(["p", "b"]);
  endDeleteOrder(); // a really went
  const ids = ["p"];
  ids.splice(deleteRestoreIndex(ids, "b"), 0, "b");
  expect(ids).toEqual(["p", "b"]);
  endDeleteOrder();
});

it("keeps rows added while the deletes were in flight", () => {
  beginDeleteOrder(["p", "a"]);
  const ids = ["p", "new"];
  ids.splice(deleteRestoreIndex(ids, "a"), 0, "a");
  expect(ids).toEqual(["p", "a", "new"]);
  endDeleteOrder();
});

it("falls back to the end once the run of deletes is over", () => {
  beginDeleteOrder(["p", "a"]);
  endDeleteOrder();
  expect(deleteRestoreIndex(["p"], "a")).toBe(1);
});
