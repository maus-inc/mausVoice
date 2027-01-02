import { beforeEach, expect, it, vi } from "vitest";
import type { UserPreferences } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";

const mocks = vi.hoisted(() => ({
  get: vi.fn<() => Promise<UserPreferences | null>>(),
  save: vi.fn<(value: UserPreferences) => Promise<UserPreferences>>(),
  showError: vi.fn(),
}));
vi.mock("../repos", () => ({
  getUserPreferencesRepo: () => ({
    getUserPreferences: mocks.get,
    setUserPreferences: mocks.save,
  }),
}));
vi.mock("./app.actions", () => ({ showErrorSnackbar: mocks.showError }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ verbose: vi.fn(), warning: vi.fn(), error: vi.fn() }),
}));

import { setPreferredMicrophone } from "./user-preferences.actions";
import {
  createDefaultPreferences,
  markPreferencesReconciled,
} from "./user-actions-core";

beforeEach(() => {
  markPreferencesReconciled();
  mocks.get.mockReset();
  mocks.save.mockReset();
  mocks.showError.mockReset();
  setAppState(
    {
      ...structuredClone(INITIAL_APP_STATE),
      userPrefs: createDefaultPreferences(),
    },
    true,
  );
});

it("reproduces a committed microphone preference whose response was rejected", async () => {
  let stored = createDefaultPreferences();
  mocks.get.mockImplementation(() => Promise.resolve(structuredClone(stored)));
  mocks.save.mockImplementationOnce((value) => {
    stored = structuredClone(value);
    return Promise.reject(new Error("synthetic response loss"));
  });

  await expect(setPreferredMicrophone("First microphone")).rejects.toThrow(
    "synthetic response loss",
  );
  expect(stored.preferredMicrophone).toBe("First microphone");
  expect(getAppState().userPrefs?.preferredMicrophone).toBe("First microphone");
});

// Counterexample, not desired behavior: replace this assertion with the fixed
// settlement contract when native ordering and reconciliation are implemented.
it("reproduces a detached late preference commit after the recovery read and a later save", async () => {
  let stored = createDefaultPreferences();
  let detached: UserPreferences | undefined;
  mocks.get.mockImplementation(() => Promise.resolve(structuredClone(stored)));
  mocks.save
    .mockImplementationOnce((value) => {
      // Model an IPC rejection that did not cancel work on the native side.
      detached = structuredClone(value);
      return Promise.reject(new Error("synthetic detached response"));
    })
    .mockImplementation((value) => {
      stored = structuredClone(value);
      return Promise.resolve(structuredClone(value));
    });

  await expect(setPreferredMicrophone("First microphone")).rejects.toThrow(
    "synthetic detached response",
  );
  expect(mocks.get).toHaveBeenCalledTimes(1); // Recovery read predates settlement.
  await setPreferredMicrophone("Second microphone");
  expect(stored.preferredMicrophone).toBe("Second microphone");
  if (!detached) throw new Error("the rejected save never reached the mock");
  stored = structuredClone(detached); // The old native work settles last.
  expect(stored.preferredMicrophone).toBe("First microphone");
  expect(getAppState().userPrefs?.preferredMicrophone).toBe(
    "Second microphone",
  );
});
