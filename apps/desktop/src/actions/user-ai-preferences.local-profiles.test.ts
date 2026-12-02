import { beforeEach, expect, it, vi } from "vitest";
import type { UserPreferences } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";
import { localProfileToneId } from "../utils/local-style/local-style.ids";

const mocks = vi.hoisted(() => ({
  get: vi.fn<() => Promise<UserPreferences | null>>(),
  save: vi.fn<(value: UserPreferences) => Promise<UserPreferences>>(),
  showError: vi.fn(),
  clearAssignments: vi.fn<(toneIds: ReadonlySet<string>) => Promise<void>>(),
}));
vi.mock("./app-target.actions", () => ({
  clearDeletedToneAssignments: mocks.clearAssignments,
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
import { createDefaultPreferences } from "./user-actions-core";
import {
  setLocalStyleProfileOverrides,
  setLocalStyleProfiles,
} from "./user-ai-preferences.actions";

const profile = {
  id: "profile-1",
  name: "My style",
  baseToneId: "default",
  overrides: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  const preferences = createDefaultPreferences();
  setAppState(
    {
      ...structuredClone(INITIAL_APP_STATE),
      userPrefs: {
        ...preferences,
        activeToneId: localProfileToneId(profile.id),
      },
      settings: {
        ...structuredClone(INITIAL_APP_STATE).settings,
        localStyleProfiles: { builtIn: {}, custom: [profile] },
      },
      tones: {
        ...structuredClone(INITIAL_APP_STATE).tones,
        selectedToneId: localProfileToneId(profile.id),
      },
    },
    true,
  );
  mocks.get.mockReset().mockResolvedValue(null);
  mocks.save.mockReset().mockImplementation((value) => Promise.resolve(value));
});

it("clears the selected style when its local profile is deleted", async () => {
  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  expect(mocks.clearAssignments).toHaveBeenCalledWith(
    new Set([localProfileToneId(profile.id)]),
  );
  expect(getAppState().userPrefs?.activeToneId).toBeNull();
  expect(getAppState().tones.selectedToneId).toBeNull();
  expect(
    getAppState().toneById[localProfileToneId(profile.id)],
  ).toBeUndefined();
  expect(mocks.save.mock.calls[0]?.[0]?.activeToneId).toBeNull();
});

it("keeps an unrelated selected style when another profile is deleted", async () => {
  const preferences = createDefaultPreferences();
  setAppState(
    {
      ...getAppState(),
      userPrefs: { ...preferences, activeToneId: "default" },
    },
    true,
  );

  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  expect(getAppState().userPrefs?.activeToneId).toBe("default");
});

it("stores a built-in override and removes the key when reset", async () => {
  await setLocalStyleProfileOverrides("default", { concision: "strong" });

  expect(getAppState().settings.localStyleProfiles.builtIn.default).toEqual({
    concision: "strong",
  });

  await setLocalStyleProfileOverrides("default", {});

  expect(getAppState().settings.localStyleProfiles.builtIn).toEqual({});
  const persisted = JSON.parse(
    mocks.save.mock.calls.at(-1)?.[0]?.localStyleProfiles ?? "{}",
  );
  expect(persisted.builtIn).toEqual({});
});
