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
import {
  createDefaultPreferences,
  updateUserPreferences,
} from "./user-actions-core";

beforeEach(() => {
  vi.clearAllMocks();
  setAppState(
    {
      ...structuredClone(INITIAL_APP_STATE),
      userPrefs: createDefaultPreferences(),
    },
    true,
  );
  mocks.get.mockReset().mockResolvedValue(null);
  mocks.save.mockReset().mockImplementation(async (value) => value);
});

it("reconciles a committed write whose response failed before the next change", async () => {
  const original = createDefaultPreferences();
  const committed = { ...original, handsFreeDelayMs: 9000 };
  mocks.save.mockRejectedValueOnce(new Error("response lost"));
  mocks.get.mockResolvedValueOnce(committed);
  await expect(
    updateUserPreferences((p) => {
      p.handsFreeDelayMs = 9000;
    }),
  ).rejects.toThrow("response lost");
  expect(getAppState().userPrefs?.handsFreeDelayMs).toBe(9000);
  await updateUserPreferences((p) => {
    p.incognitoModeEnabled = true;
  });
  expect(mocks.save.mock.calls[1]![0]).toMatchObject({
    handsFreeDelayMs: 9000,
    incognitoModeEnabled: true,
  });
});

it("blocks later saves until a failed reconciliation can reload preferences", async () => {
  const original = createDefaultPreferences();
  mocks.save.mockRejectedValueOnce(new Error("response lost"));
  mocks.get.mockRejectedValueOnce(new Error("read failed"));
  await expect(
    updateUserPreferences((p) => {
      p.handsFreeDelayMs = 9000;
    }),
  ).rejects.toThrow("response lost");
  mocks.get.mockRejectedValueOnce(new Error("still unavailable"));
  await expect(
    updateUserPreferences((p) => {
      p.incognitoModeEnabled = true;
    }),
  ).rejects.toThrow("still unavailable");
  expect(mocks.save).toHaveBeenCalledTimes(1);
  mocks.get.mockResolvedValueOnce({ ...original, handsFreeDelayMs: 9000 });
  await updateUserPreferences((p) => {
    p.incognitoModeEnabled = true;
  });
  expect(mocks.save.mock.calls[1]![0]).toMatchObject({
    handsFreeDelayMs: 9000,
    incognitoModeEnabled: true,
  });
});

it("keeps an app assignment when a failed save recovers from a row behind it", async () => {
  const profile = {
    id: "weekly",
    name: "Weekly",
    baseToneId: "default",
    overrides: {},
  };
  const toneId = "local:weekly";
  setAppState(
    {
      ...structuredClone(INITIAL_APP_STATE),
      userPrefs: {
        ...createDefaultPreferences(),
        localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
      },
      settings: {
        ...structuredClone(INITIAL_APP_STATE).settings,
        localStyleProfiles: { builtIn: {}, custom: [profile] },
      },
      tones: {
        ...structuredClone(INITIAL_APP_STATE).tones,
        // The sweep only runs against a complete registry, so a test that
        // wants to prove it does not clear has to offer it one.
        status: "success",
        userTonesComplete: true,
      },
      toneById: {
        [toneId]: {
          id: toneId,
          name: profile.name,
          promptTemplate: "",
          isSystem: false,
          createdAt: 0,
          sortOrder: 0,
          localProfileId: profile.id,
        },
      },
      appTargetById: {
        app: {
          id: "app",
          name: "App",
          createdAt: "2026-01-01T00:00:00.000Z",
          toneId,
          iconPath: null,
          pasteKeybind: null,
          insertionMethod: null,
          typingSpeedMs: null,
        },
      },
    },
    true,
  );
  // The stored row is behind a save that has not landed, so it does not hold
  // the profile the app already names. Recovery must not read that as a
  // deletion: the queued save is about to store the profile.
  mocks.save.mockRejectedValueOnce(new Error("response lost"));
  mocks.get.mockResolvedValueOnce(createDefaultPreferences());

  await expect(
    updateUserPreferences((p) => {
      p.handsFreeDelayMs = 9000;
    }),
  ).rejects.toThrow("response lost");

  expect(getAppState().appTargetById.app?.toneId).toBe(toneId);
});
