import { expect, it, vi } from "vitest";
import {
  beginHotkeySyncFailureNotice,
  hotkeySyncSuccessRevision,
  recordHotkeySyncSuccess,
  subscribeToHotkeySyncSuccess,
} from "./hotkey-sync-episode";

it("tracks complete successes by generation and lets subscribers unsubscribe", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeToHotkeySyncSuccess(listener);
  try {
    const previous = hotkeySyncSuccessRevision(10);
    recordHotkeySyncSuccess(10);
    expect(hotkeySyncSuccessRevision(10)).toBeGreaterThan(previous);
    expect(hotkeySyncSuccessRevision(11)).toBe(0);
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
    recordHotkeySyncSuccess(11);
    expect(hotkeySyncSuccessRevision(10)).toBe(0);
    expect(hotkeySyncSuccessRevision(11)).toBeGreaterThan(0);
    expect(listener).toHaveBeenCalledOnce();
  } finally {
    unsubscribe();
  }
});

it("does not let one failing observer hide a successful activation from others", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const removeBroken = subscribeToHotkeySyncSuccess(() => {
    throw new Error("observer failed");
  });
  const listener = vi.fn();
  const removeListener = subscribeToHotkeySyncSuccess(listener);
  try {
    expect(() => recordHotkeySyncSuccess(12)).not.toThrow();
    expect(listener).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith(
      "Failed to update hotkey activation status",
      expect.any(Error),
    );
  } finally {
    removeBroken();
    removeListener();
    error.mockRestore();
  }
});

it("ends an automatic failure episode only after success in its generation", () => {
  expect(beginHotkeySyncFailureNotice(13)).toBe(true);
  expect(beginHotkeySyncFailureNotice(13)).toBe(false);
  recordHotkeySyncSuccess(14);
  expect(beginHotkeySyncFailureNotice(13)).toBe(false);
  recordHotkeySyncSuccess(13);
  expect(beginHotkeySyncFailureNotice(13)).toBe(true);
});
