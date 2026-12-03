// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state: { userPrefs: Record<string, unknown> | null } = {
    userPrefs: null,
  };
  return {
    state,
    invoke: vi.fn(() => Promise.resolve()),
    acquireLease: vi.fn(() => () => undefined),
    getBaseUrl: vi.fn(() => Promise.resolve("http://sidecar")),
    getModelStatus: vi.fn(() =>
      Promise.resolve({ downloaded: true, valid: true }),
    ),
    downloadModel: vi.fn(() => Promise.resolve()),
    warning: vi.fn(),
    error: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: mocks.invoke };
});
vi.mock("../store", () => ({ getAppState: () => mocks.state }));
vi.mock("../sidecars", () => ({
  getLocalTranscriptionSidecarManager: () => ({
    acquireActivationLease: mocks.acquireLease,
    getBaseUrl: mocks.getBaseUrl,
    getModelStatus: mocks.getModelStatus,
    downloadModel: mocks.downloadModel,
  }),
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    warning: mocks.warning,
    error: mocks.error,
    info: vi.fn(),
  }),
}));
vi.mock("../i18n", () => ({
  getIntl: () => ({ formatMessage: () => "message" }),
}));
vi.mock("./user-actions-core", () => ({ updateUserPreferences: vi.fn() }));
vi.mock("../utils/user.utils", () => ({
  getMyUserPreferences: (state: { userPrefs: unknown }) => state.userPrefs,
  loadMyEffectiveDictationLanguage: () => Promise.resolve("en"),
}));

import { restoreVoiceActivation } from "./voice-activation.actions";

const enabledPrefs = {
  voiceActivationEnabled: true,
  voiceActivationStartPhrase: "Hey Maus",
  voiceActivationStopPhrase: "Stop listening",
  voiceActivationSensitivity: "balanced",
};

beforeEach(() => {
  mocks.state.userPrefs = null;
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(() => Promise.resolve());
  mocks.acquireLease.mockClear();
  mocks.warning.mockClear();
});

describe("restoreVoiceActivation", () => {
  it("re-arms the worker when the preference survived a restart", async () => {
    mocks.state.userPrefs = enabledPrefs;

    await restoreVoiceActivation();

    expect(mocks.invoke).toHaveBeenCalledWith("voice_activation_start", {
      args: {
        sidecarUrl: "http://sidecar",
        model: expect.any(String),
        language: "en",
        startPhrase: "Hey Maus",
        stopPhrase: "Stop listening",
        sensitivity: "balanced",
      },
    });
  });

  it("does nothing when activation is off", async () => {
    mocks.state.userPrefs = { ...enabledPrefs, voiceActivationEnabled: false };

    await restoreVoiceActivation();

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.acquireLease).not.toHaveBeenCalled();
  });

  it("logs and keeps the preference when the start fails", async () => {
    mocks.state.userPrefs = enabledPrefs;
    mocks.invoke.mockRejectedValueOnce(new Error("boom"));

    await restoreVoiceActivation();

    expect(mocks.warning).toHaveBeenCalled();
    expect(mocks.state.userPrefs.voiceActivationEnabled).toBe(true);
  });
});
