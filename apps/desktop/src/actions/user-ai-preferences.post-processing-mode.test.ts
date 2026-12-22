import { beforeEach, expect, it, vi } from "vitest";
import type { UserPreferences } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, setAppState } from "../store";
import { getEffectivePostProcessingMode } from "../utils/user.utils";

const mocks = vi.hoisted(() => ({
  get: vi.fn<() => Promise<UserPreferences | null>>(),
  save: vi.fn<(value: UserPreferences) => Promise<UserPreferences>>(),
  showError: vi.fn(),
}));
vi.mock("./app-target.actions", () => ({
  clearDeletedToneAssignments: vi.fn(async () => true),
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
import { setPreferredPostProcessingMode } from "./user-ai-preferences.actions";

beforeEach(() => {
  vi.clearAllMocks();
  const preferences = createDefaultPreferences();
  preferences.postProcessingMode = "api";
  preferences.postProcessingApiKeyId = "pp-key";
  const state = structuredClone(INITIAL_APP_STATE);
  state.userPrefs = preferences;
  state.settings.aiPostProcessing.mode = "api";
  state.settings.aiPostProcessing.selectedApiKeyId = "pp-key";
  setAppState(state, true);
  mocks.get.mockReset().mockResolvedValue(null);
  mocks.save.mockReset().mockImplementation((value) => Promise.resolve(value));
});

// Issue #512: switching post-processing to Local must move the settings
// slice, the persisted preferences, and the effective mode together —
// the Overview card reads the slice, so a write that only reached storage
// (or only the slice) would keep showing the previously selected provider.
it("persists a switch to Local through the settings slice and storage", async () => {
  await setPreferredPostProcessingMode("local");

  expect(mocks.save.mock.calls[0]?.[0]?.postProcessingMode).toBe("local");
  expect(getAppState().settings.aiPostProcessing.mode).toBe("local");
  expect(getAppState().userPrefs?.postProcessingMode).toBe("local");
  expect(getEffectivePostProcessingMode(getAppState())).toBe("local");
});

it("persists a switch back to API and then Off", async () => {
  await setPreferredPostProcessingMode("local");
  await setPreferredPostProcessingMode("api");

  expect(getAppState().settings.aiPostProcessing.mode).toBe("api");
  expect(getAppState().userPrefs?.postProcessingMode).toBe("api");

  await setPreferredPostProcessingMode("none");

  expect(getAppState().settings.aiPostProcessing.mode).toBe("none");
  expect(getAppState().userPrefs?.postProcessingMode).toBe("none");
  expect(getEffectivePostProcessingMode(getAppState())).toBe("none");
  // The selected key is remembered across modes; only the mode moves.
  expect(getAppState().settings.aiPostProcessing.selectedApiKeyId).toBe(
    "pp-key",
  );
});
