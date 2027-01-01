// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const releaseLease = vi.fn();
  return {
    releaseLease,
    invoke: vi.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve()),
    acquireLease: vi.fn(() => releaseLease),
    getBaseUrl: vi.fn(() => Promise.resolve("http://sidecar")),
    getModelStatus: vi.fn(() =>
      Promise.resolve({ downloaded: true, valid: true }),
    ),
    downloadModel: vi.fn(
      (_args: {
        model?: string;
        preferGpu?: boolean;
        onProgress?: (snapshot: Record<string, unknown>) => void;
      }): Promise<unknown> => Promise.resolve(),
    ),
    cancelModelDownload: vi.fn(() => Promise.resolve({})),
    hasOtherDownloadConsumer: vi.fn(() => false),
    prepareVoiceActivation: vi.fn(() => Promise.resolve()),
    loadLanguage: vi.fn((): Promise<string> => Promise.resolve("en")),
    warning: vi.fn(),
    error: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: mocks.invoke };
});
vi.mock("../repos", () => ({
  getVoiceActivationRepo: () => ({
    start: (args: unknown) => mocks.invoke("voice_activation_start", { args }),
    stop: () => mocks.invoke("voice_activation_stop"),
    status: () => mocks.invoke("voice_activation_status"),
    testPhrase: (args: unknown) =>
      mocks.invoke("voice_activation_test_phrase", { args }),
    recordSample: (args: unknown) =>
      mocks.invoke("voice_activation_record_sample", { args }),
    deleteSample: (id: string) =>
      mocks.invoke("voice_activation_delete_sample", { id }),
    sampleAudio: (id: string) =>
      mocks.invoke("voice_activation_sample_audio", { id }),
  }),
}));
vi.mock("../sidecars", () => ({
  getLocalTranscriptionSidecarManager: () => ({
    acquireActivationLease: mocks.acquireLease,
    getBaseUrl: mocks.getBaseUrl,
    getModelStatus: mocks.getModelStatus,
    downloadModel: mocks.downloadModel,
    cancelModelDownload: mocks.cancelModelDownload,
    hasOtherDownloadConsumer: mocks.hasOtherDownloadConsumer,
    prepareVoiceActivation: mocks.prepareVoiceActivation,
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
  getIntl: () => ({
    formatMessage: (descriptor: { defaultMessage?: string }) =>
      descriptor.defaultMessage ?? "message",
  }),
}));
vi.mock("./user-actions-core", () => ({ updateUserPreferences: vi.fn() }));
vi.mock("./toast.actions", () => ({
  showToast: vi.fn(() => Promise.resolve()),
  runToast: vi.fn(),
}));
vi.mock("../utils/user.utils", () => ({
  getMyUserPreferences: (state: { userPrefs: unknown }) => state.userPrefs,
  loadMyEffectiveDictationLanguage: () => mocks.loadLanguage(),
}));

import { getAppState, setAppState } from "../store";
import { INITIAL_VOICE_ACTIVATION_RUNTIME_STATE } from "../state/voice-activation.state";
import {
  resetPendingVoiceSampleDeletes,
  VOICE_SAMPLE_UNDO_MS,
} from "../utils/pending-voice-sample-delete";
import { runToast } from "./toast.actions";
import { updateUserPreferences } from "./user-actions-core";
import {
  VOICE_ACTIVATION_STOPPED_FLAG,
  cancelVoiceActivationModelDownload,
  clearVoiceActivationSamples,
  deleteVoiceActivationSample,
  downloadVoiceActivationModel,
  getVoiceActivationStatus,
  commitVoiceActivationSample,
  discardVoiceActivationSample,
  recordVoiceActivationSample,
  stageVoiceActivationSample,
  recoverVoiceActivationSidecar,
  replaceVoiceActivationSample,
  restartVoiceActivationIfEnabled,
  restoreVoiceActivation,
  setVoiceActivationEnabled,
  setVoiceActivationPhrases,
  stopVoiceActivation,
  undoVoiceActivationSampleDeletes,
} from "./voice-activation.actions";

const enabledPrefs = {
  voiceActivationEnabled: true,
  voiceActivationStartPhrase: "Hey Maus",
  voiceActivationStopPhrase: "Stop listening",
  voiceActivationSensitivity: "balanced",
};

const setPrefs = (prefs: Record<string, unknown> | null): void => {
  setAppState({ userPrefs: prefs as never });
};

const userPrefs = (): Record<string, unknown> =>
  (getAppState().userPrefs ?? {}) as Record<string, unknown>;

const applyPrefsUpdate = (
  update: (prefs: Record<string, unknown>) => void | false,
): void => {
  const next = { ...userPrefs() };
  if (update(next as never) === false) return;
  setPrefs(next);
};

beforeEach(() => {
  setPrefs(null);
  setAppState({
    voiceActivationRuntime: { ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE },
  });
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(() => Promise.resolve());
  mocks.acquireLease.mockClear();
  mocks.releaseLease.mockClear();
  mocks.getBaseUrl.mockReset();
  mocks.getBaseUrl.mockImplementation(() => Promise.resolve("http://sidecar"));
  mocks.getModelStatus.mockReset();
  mocks.getModelStatus.mockImplementation(() =>
    Promise.resolve({ downloaded: true, valid: true }),
  );
  mocks.downloadModel.mockReset();
  mocks.downloadModel.mockImplementation(() => Promise.resolve());
  mocks.cancelModelDownload.mockReset();
  mocks.cancelModelDownload.mockImplementation(() => Promise.resolve({}));
  mocks.hasOtherDownloadConsumer.mockReset();
  mocks.hasOtherDownloadConsumer.mockImplementation(() => false);
  mocks.loadLanguage.mockReset();
  mocks.loadLanguage.mockImplementation(() => Promise.resolve("en"));
  mocks.warning.mockClear();
  vi.mocked(updateUserPreferences).mockReset();
  vi.mocked(runToast).mockClear();
  resetPendingVoiceSampleDeletes();
});

afterEach(() => {
  resetPendingVoiceSampleDeletes();
  vi.useRealTimers();
});

describe("restoreVoiceActivation", () => {
  it("re-arms the worker when the preference survived a restart", async () => {
    setPrefs(enabledPrefs);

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
    setPrefs({ ...enabledPrefs, voiceActivationEnabled: false });

    await restoreVoiceActivation();

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.acquireLease).not.toHaveBeenCalled();
  });

  it("logs and keeps the preference when the start fails", async () => {
    setPrefs(enabledPrefs);
    mocks.invoke.mockRejectedValueOnce(new Error("boom"));

    await restoreVoiceActivation();

    expect(mocks.warning).toHaveBeenCalled();
    expect(userPrefs().voiceActivationEnabled).toBe(true);
  });

  it("marks a failed write that follows a successful stop", async () => {
    // The worker is already stopped, so a caller must be able to report a
    // stopped microphone with an unsaved setting instead of one that may still
    // be listening. The write still attempts to persist off, so a retry works.
    const prefs = { ...enabledPrefs };
    setPrefs(prefs);
    vi.mocked(updateUserPreferences).mockRejectedValueOnce(
      new Error("disk full"),
    );

    const failure = await setVoiceActivationEnabled(false).catch(
      (cause: unknown) => cause,
    );

    expect(failure).toMatchObject({ [VOICE_ACTIVATION_STOPPED_FLAG]: true });
    expect(mocks.invoke).toHaveBeenCalledWith("voice_activation_stop");
    const update = vi.mocked(updateUserPreferences).mock.calls[0]?.[0];
    const next = { ...prefs } as { voiceActivationEnabled?: boolean };
    update?.(next as never);
    expect(next.voiceActivationEnabled).toBe(false);
  });

  it("does not claim a stopped microphone when the confirming stop fails", async () => {
    // The write failed, and a restart armed a worker the confirming stop could
    // not close. The flag says "stopped, not saved", so it must be absent.
    setPrefs({ ...enabledPrefs });
    vi.mocked(updateUserPreferences).mockRejectedValueOnce(
      new Error("disk full"),
    );
    mocks.invoke
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("worker wedged"));

    const failure = await setVoiceActivationEnabled(false).catch(
      (cause: unknown) => cause,
    );

    expect(failure).not.toMatchObject({
      [VOICE_ACTIVATION_STOPPED_FLAG]: true,
    });
  });

  it("releases the sidecar lease when a disable lands during restore", async () => {
    // restoreVoiceActivation does not stop the worker on failure, so a disable
    // that lands while the native start is in flight must still release the
    // lease this start acquired, or the sidecar stays pinned with no worker.
    const prefs = { ...enabledPrefs };
    setPrefs(prefs);
    let releaseStart: () => void = () => undefined;
    mocks.invoke.mockImplementation((command: unknown) =>
      command === "voice_activation_start"
        ? new Promise<void>((resolve) => {
            releaseStart = resolve;
          })
        : Promise.resolve(),
    );

    const restoring = restoreVoiceActivation();
    for (let turn = 0; turn < 50; turn += 1) {
      if (
        mocks.invoke.mock.calls.some((c) => c[0] === "voice_activation_start")
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(mocks.releaseLease).not.toHaveBeenCalled();
    setPrefs({ ...prefs, voiceActivationEnabled: false });
    releaseStart();
    await restoring;

    expect(mocks.releaseLease).toHaveBeenCalled();
  });

  it("keeps a second worker pinned when a stop is still closing", async () => {
    // A stop releases only the lease it took. A start that lands while the stop
    // awaits native teardown takes a pin of its own, so the stop finishing later
    // must not unpin a sidecar the new worker is posting to.
    const prefs = { ...enabledPrefs };
    setPrefs(prefs);
    const releaseFirst = vi.fn();
    const releaseSecond = vi.fn();
    mocks.acquireLease
      .mockReturnValueOnce(releaseFirst)
      .mockReturnValueOnce(releaseSecond);

    await restoreVoiceActivation();
    expect(mocks.acquireLease).toHaveBeenCalledTimes(1);

    let finishStop: () => void = () => undefined;
    mocks.invoke.mockImplementation((command: unknown) =>
      command === "voice_activation_stop"
        ? new Promise<void>((resolve) => {
            finishStop = resolve;
          })
        : Promise.resolve(),
    );

    const stopping = stopVoiceActivation();
    for (let turn = 0; turn < 50; turn += 1) {
      if (
        mocks.invoke.mock.calls.some(
          (call) => call[0] === "voice_activation_stop",
        )
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    await restoreVoiceActivation();
    expect(mocks.acquireLease).toHaveBeenCalledTimes(2);

    finishStop();
    await stopping;

    expect(releaseFirst).toHaveBeenCalledTimes(1);
    expect(releaseSecond).not.toHaveBeenCalled();
  });

  it("keeps the pin when a stop fails, so the next stop releases it", async () => {
    // A rejected stop can leave the worker armed, so its pin has to survive. The
    // next stop finds it in the slot and releases it once the teardown confirms.
    setPrefs(enabledPrefs);
    await restoreVoiceActivation();
    expect(mocks.acquireLease).toHaveBeenCalledTimes(1);

    mocks.invoke.mockImplementation((command: unknown) =>
      command === "voice_activation_stop"
        ? Promise.reject(new Error("sidecar busy"))
        : Promise.resolve(),
    );

    await expect(stopVoiceActivation()).rejects.toThrow("sidecar busy");
    expect(mocks.releaseLease).not.toHaveBeenCalled();

    mocks.invoke.mockImplementation(() => Promise.resolve());
    await stopVoiceActivation();

    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
  });

  it("releases its own pin when a rejected stop is covered by a new worker", async () => {
    // The failed stop cannot hand its pin to the slot, because a start that
    // landed during the failure put a pin of its own there. Releasing the old pin
    // is what keeps the refcount honest: the sidecar stays pinned by the new one.
    setPrefs(enabledPrefs);
    const releaseFirst = vi.fn();
    const releaseSecond = vi.fn();
    mocks.acquireLease
      .mockReturnValueOnce(releaseFirst)
      .mockReturnValueOnce(releaseSecond);

    await restoreVoiceActivation();
    expect(mocks.acquireLease).toHaveBeenCalledTimes(1);

    let rejectStop: (error: Error) => void = () => undefined;
    mocks.invoke.mockImplementation((command: unknown) =>
      command === "voice_activation_stop"
        ? new Promise<void>((_resolve, reject) => {
            rejectStop = reject;
          })
        : Promise.resolve(),
    );

    const stopping = stopVoiceActivation().catch((error: unknown) => error);
    for (let turn = 0; turn < 50; turn += 1) {
      if (
        mocks.invoke.mock.calls.some(
          (call) => call[0] === "voice_activation_stop",
        )
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    await restoreVoiceActivation();
    expect(mocks.acquireLease).toHaveBeenCalledTimes(2);

    rejectStop(new Error("sidecar busy"));
    await expect(stopping).resolves.toBeInstanceOf(Error);

    expect(releaseFirst).toHaveBeenCalledTimes(1);
    expect(releaseSecond).not.toHaveBeenCalled();
  });

  it("does not arm the worker when activation is turned off while the language loads", async () => {
    setPrefs(enabledPrefs);
    let resolveLanguage: (language: string) => void = () => undefined;
    mocks.loadLanguage.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveLanguage = resolve;
        }),
    );

    const restoring = restoreVoiceActivation();
    await vi.waitFor(() => expect(mocks.loadLanguage).toHaveBeenCalled());
    setPrefs({ ...enabledPrefs, voiceActivationEnabled: false });
    resolveLanguage("en");
    await restoring;

    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "voice_activation_start",
      expect.anything(),
    );
  });

  it("stops a worker whose start resolves after the user turned activation off", async () => {
    // The disable's stop can run before this start reaches the native side, so
    // the worker this start armed has to be stopped by the start itself.
    setPrefs(enabledPrefs);
    mocks.invoke.mockImplementation((command: unknown) => {
      if (command === "voice_activation_start") {
        setPrefs({ ...enabledPrefs, voiceActivationEnabled: false });
      }
      return Promise.resolve();
    });

    await restoreVoiceActivation();

    const startOrder = mocks.invoke.mock.invocationCallOrder.find(
      (_order, index) =>
        mocks.invoke.mock.calls[index]?.[0] === "voice_activation_start",
    );
    const stopOrder = mocks.invoke.mock.invocationCallOrder.find(
      (_order, index) =>
        mocks.invoke.mock.calls[index]?.[0] === "voice_activation_stop",
    );
    expect(stopOrder).toBeDefined();
    expect(stopOrder).toBeGreaterThan(startOrder ?? 0);
  });

  it("asks the user to download a missing model instead of fetching it", async () => {
    setPrefs(enabledPrefs);
    mocks.getModelStatus.mockResolvedValueOnce({
      downloaded: false,
      valid: false,
    });

    await restoreVoiceActivation();

    expect(mocks.downloadModel).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "voice_activation_start",
      expect.anything(),
    );
    expect(mocks.acquireLease).not.toHaveBeenCalled();
    expect(runToast).toHaveBeenCalled();
  });

  it("restores a present model without asking", async () => {
    setPrefs(enabledPrefs);

    await restoreVoiceActivation();

    expect(runToast).not.toHaveBeenCalled();
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_start",
      expect.anything(),
    );
  });
});

describe("recoverVoiceActivationSidecar", () => {
  it("restarts the worker with the new URL when the sidecar moved ports", async () => {
    await stopVoiceActivation();
    mocks.invoke.mockClear();
    setPrefs(enabledPrefs);
    // Start so the worker records the URL it is using.
    await restoreVoiceActivation();
    mocks.invoke.mockClear();
    // The sidecar crashed and came back on a new port.
    mocks.getBaseUrl.mockResolvedValue("http://sidecar-2");

    await recoverVoiceActivationSidecar();

    expect(mocks.invoke).toHaveBeenCalledWith("voice_activation_stop");
    expect(mocks.invoke).toHaveBeenCalledWith("voice_activation_start", {
      args: expect.objectContaining({ sidecarUrl: "http://sidecar-2" }),
    });
  });

  it("does not download a missing model when it recovers on its own", async () => {
    await stopVoiceActivation();
    mocks.invoke.mockClear();
    setPrefs(enabledPrefs);
    await restoreVoiceActivation();
    mocks.invoke.mockClear();
    mocks.downloadModel.mockClear();
    mocks.prepareVoiceActivation.mockClear();
    mocks.getModelStatus.mockResolvedValue({ downloaded: false, valid: false });
    mocks.getBaseUrl.mockResolvedValue("http://sidecar-2");

    await recoverVoiceActivationSidecar();

    expect(mocks.downloadModel).not.toHaveBeenCalled();
    expect(mocks.prepareVoiceActivation).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "voice_activation_start",
      expect.anything(),
    );
    // A recovery that cannot start must not turn the saved switch off.
    expect(userPrefs().voiceActivationEnabled).toBe(true);
    expect(updateUserPreferences).not.toHaveBeenCalled();
  });

  it("leaves the worker alone when the sidecar URL is unchanged", async () => {
    await stopVoiceActivation();
    mocks.invoke.mockClear();
    setPrefs(enabledPrefs);
    await restoreVoiceActivation();
    mocks.invoke.mockClear();

    await recoverVoiceActivationSidecar();

    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("does nothing when activation is off", async () => {
    setPrefs({ ...enabledPrefs, voiceActivationEnabled: false });
    mocks.getBaseUrl.mockResolvedValue("http://sidecar-2");

    await recoverVoiceActivationSidecar();

    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("getVoiceActivationStatus", () => {
  it("reads the worker status through the repo", async () => {
    mocks.invoke.mockResolvedValueOnce("Armed");

    await expect(getVoiceActivationStatus()).resolves.toBe("Armed");
    expect(mocks.invoke).toHaveBeenCalledWith("voice_activation_status");
  });
});

const sampleRecord = (id: string, createdAt: number) => ({
  id,
  kind: "start" as const,
  durationMs: 1_000,
  createdAt,
});

const persistPreferences = () => {
  vi.mocked(updateUserPreferences).mockImplementation((update) => {
    applyPrefsUpdate(update as never);
    return Promise.resolve();
  });
};

const recordResult = {
  id: "new",
  heard: "hey maus",
  detected: true,
  durationMs: 1_000,
};

const invokeForRecording = () => {
  mocks.invoke.mockImplementation((...args: unknown[]) => {
    const command = args[0];
    return Promise.resolve(
      command === "voice_activation_record_sample" ? recordResult : undefined,
    );
  });
};

describe("voice activation samples", () => {
  it("replacing at the cap keeps every unrelated clip", async () => {
    const samples = Array.from({ length: 10 }, (_, index) =>
      sampleRecord(`old-${index}`, index),
    );
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify(samples),
    });
    persistPreferences();
    invokeForRecording();

    await replaceVoiceActivationSample("start", "Hey Maus", "old-3");

    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as { id: string }[];
    expect(saved).toHaveLength(10);
    expect(saved.map((entry) => entry.id)).not.toContain("old-3");
    expect(saved.map((entry) => entry.id)).toContain("new");
    expect(saved.map((entry) => entry.id)).toContain("old-0");
    expect(saved.map((entry) => entry.id)).toContain("old-9");
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      { id: "old-3" },
    );
  });

  it("deletes the new clip when its descriptor cannot be saved", async () => {
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: "[]",
    });
    vi.mocked(updateUserPreferences).mockRejectedValue(new Error("disk full"));
    invokeForRecording();

    await expect(
      recordVoiceActivationSample("start", "Hey Maus"),
    ).rejects.toThrow("disk full");
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      { id: "new" },
    );
  });

  it("staging a capture leaves the saved library untouched", async () => {
    const samples = Array.from({ length: 10 }, (_, index) =>
      sampleRecord(`old-${index}`, index),
    );
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify(samples),
    });
    persistPreferences();
    invokeForRecording();

    const staged = await stageVoiceActivationSample("Hey Maus");

    // No descriptor is written and no clip is evicted, so a capture the user
    // cancels cannot delete the oldest clip for a sample it then throws away.
    expect(staged.recorded.id).toBe("new");
    expect(
      JSON.parse(
        (userPrefs() as { voiceActivationSamples: string })
          .voiceActivationSamples,
      ),
    ).toHaveLength(10);
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      expect.anything(),
    );

    await discardVoiceActivationSample(staged.recorded.id);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      {
        id: "new",
      },
    );
  });

  it("accepts a staged capture when retention leaves no clip to describe", async () => {
    setPrefs({
      voiceActivationRetainSamples: false,
      voiceActivationSamples: "[]",
    });
    persistPreferences();
    mocks.invoke.mockImplementation((...args: unknown[]) => {
      const command = args[0];
      return Promise.resolve(
        command === "voice_activation_record_sample"
          ? { id: null, heard: "hey maus", detected: true, durationMs: 1_000 }
          : undefined,
      );
    });

    const staged = await stageVoiceActivationSample("Hey Maus");

    await expect(commitVoiceActivationSample(staged, "start")).resolves.toBe(
      true,
    );
    expect(
      JSON.parse(
        (userPrefs() as { voiceActivationSamples: string })
          .voiceActivationSamples,
      ),
    ).toEqual([]);
  });

  it("rejects a staged capture that recorded no audio", async () => {
    setPrefs({
      voiceActivationRetainSamples: false,
      voiceActivationSamples: "[]",
    });
    persistPreferences();
    mocks.invoke.mockImplementation((...args: unknown[]) => {
      const command = args[0];
      return Promise.resolve(
        command === "voice_activation_record_sample"
          ? { id: null, heard: "", detected: false, durationMs: 0 }
          : undefined,
      );
    });

    const staged = await stageVoiceActivationSample("Hey Maus");

    await expect(commitVoiceActivationSample(staged, "start")).resolves.toBe(
      false,
    );
  });

  it("committing a staged capture applies the retention cap", async () => {
    const samples = Array.from({ length: 10 }, (_, index) =>
      sampleRecord(`old-${index}`, index),
    );
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify(samples),
    });
    persistPreferences();
    invokeForRecording();

    const staged = await stageVoiceActivationSample("Hey Maus");
    await commitVoiceActivationSample(staged, "start");

    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as { id: string }[];
    expect(saved).toHaveLength(10);
    expect(saved.map((entry) => entry.id)).toContain("new");
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      { id: "old-0" },
    );
  });

  it("removes the descriptor at once and deletes the file after the undo window", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([sampleRecord("keep", 0)]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      calls.push("save");
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });
    mocks.invoke.mockImplementation((...args: unknown[]) => {
      calls.push(String(args[0]));
      return Promise.resolve();
    });

    await deleteVoiceActivationSample("keep");

    // The clip leaves the list before its audio goes, so Undo has something to
    // restore and a failed save can never leave audio with no descriptor.
    expect(calls).toEqual(["save"]);
    expect(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ).toBe("[]");

    vi.advanceTimersByTime(VOICE_SAMPLE_UNDO_MS);

    expect(calls).toEqual(["save", "voice_activation_delete_sample"]);
  });

  it("restores a removed clip while the undo window is open", async () => {
    vi.useFakeTimers();
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([
        sampleRecord("first", 0),
        sampleRecord("keep", 1),
      ]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });

    await deleteVoiceActivationSample("keep");
    const restored = await undoVoiceActivationSampleDeletes(["keep"]);

    expect(restored).toBe(true);
    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as Array<{ id: string }>;
    expect(saved.map((entry) => entry.id)).toEqual(["first", "keep"]);

    vi.advanceTimersByTime(VOICE_SAMPLE_UNDO_MS);

    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      expect.anything(),
    );
  });

  it("restores adjacent clips in their original order after separate undos", async () => {
    vi.useFakeTimers();
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([
        sampleRecord("a", 0),
        sampleRecord("b", 1),
        sampleRecord("c", 2),
      ]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });

    await deleteVoiceActivationSample("a");
    await deleteVoiceActivationSample("b");
    await undoVoiceActivationSampleDeletes(["a"]);
    await undoVoiceActivationSampleDeletes(["b"]);

    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as Array<{ id: string }>;
    expect(saved.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  it("restores a later clip in order after an earlier delete expires", async () => {
    vi.useFakeTimers();
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([
        sampleRecord("a", 0),
        sampleRecord("b", 1),
        sampleRecord("c", 2),
      ]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });

    await deleteVoiceActivationSample("a");
    await vi.advanceTimersByTimeAsync(1_000);
    await deleteVoiceActivationSample("b");
    // A's window closes before B's, so its position leaves the pending map.
    await vi.advanceTimersByTimeAsync(VOICE_SAMPLE_UNDO_MS - 1_000);
    await undoVoiceActivationSampleDeletes(["b"]);

    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as Array<{ id: string }>;
    expect(saved.map((entry) => entry.id)).toEqual(["b", "c"]);
  });

  it("puts a cancelled delete back on the deletion path when the restore write never runs", async () => {
    vi.useFakeTimers();
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([sampleRecord("keep", 0)]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });
    await deleteVoiceActivationSample("keep");

    // The restore write rejects before its callback runs, so nothing was put
    // back into the list and the clip still owns its file on disk.
    vi.mocked(updateUserPreferences).mockRejectedValueOnce(new Error("save"));

    await expect(undoVoiceActivationSampleDeletes(["keep"])).resolves.toBe(
      false,
    );

    vi.advanceTimersByTime(VOICE_SAMPLE_UNDO_MS);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      { id: "keep" },
    );
  });

  it("keeps an unrelated clip when undo arrives at a full library", async () => {
    vi.useFakeTimers();
    const ten = Array.from({ length: 10 }, (_, index) =>
      sampleRecord(`clip-${index}`, index),
    );
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify(ten),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });

    await deleteVoiceActivationSample("clip-0");
    // A recording that finished during the undo window takes the freed slot.
    setPrefs({
      ...userPrefs(),
      voiceActivationSamples: JSON.stringify([
        ...ten.slice(1),
        sampleRecord("fresh", 10),
      ]),
    });

    await expect(undoVoiceActivationSampleDeletes(["clip-0"])).resolves.toBe(
      false,
    );
    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as Array<{ id: string }>;
    expect(saved).toHaveLength(10);
    expect(saved.map((entry) => entry.id)).not.toContain("clip-0");
    expect(saved.map((entry) => entry.id)).toContain("fresh");

    // The clip that could not be restored is still deleted, not leaked.
    vi.advanceTimersByTime(VOICE_SAMPLE_UNDO_MS);
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      { id: "clip-0" },
    );
  });

  it("reports that undo failed once the window has closed", async () => {
    vi.useFakeTimers();
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([sampleRecord("keep", 0)]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });

    await deleteVoiceActivationSample("keep");
    vi.advanceTimersByTime(VOICE_SAMPLE_UNDO_MS);

    await expect(undoVoiceActivationSampleDeletes(["keep"])).resolves.toBe(
      false,
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_delete_sample",
      { id: "keep" },
    );
  });
});

describe("clearVoiceActivationSamples", () => {
  it("removes every descriptor in one write, keeps a clip added during the clear, and defers the files", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([
        sampleRecord("first", 0),
        sampleRecord("second", 1),
      ]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      calls.push("save");
      applyPrefsUpdate(update as never);
      // A clip committed after the clear's write must survive it.
      setPrefs({
        ...userPrefs(),
        voiceActivationSamples: JSON.stringify([sampleRecord("during", 0)]),
      });
      return Promise.resolve();
    });
    mocks.invoke.mockImplementation((...args: unknown[]) => {
      calls.push(String(args[0]));
      return Promise.resolve();
    });

    const removed = await clearVoiceActivationSamples();

    expect(calls).toEqual(["save"]);
    expect(removed).toEqual(["first", "second"]);
    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as Array<{ id: string }>;
    expect(saved.map((entry) => entry.id)).toEqual(["during"]);

    vi.advanceTimersByTime(VOICE_SAMPLE_UNDO_MS);

    expect(
      calls.filter((call) => call === "voice_activation_delete_sample"),
    ).toHaveLength(2);
  });

  it("restores every cleared clip on undo", async () => {
    vi.useFakeTimers();
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([
        sampleRecord("first", 0),
        sampleRecord("second", 1),
      ]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });

    const removed = await clearVoiceActivationSamples();
    await expect(undoVoiceActivationSampleDeletes(removed)).resolves.toBe(true);

    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as Array<{ id: string }>;
    expect(saved.map((entry) => entry.id)).toEqual(["first", "second"]);
  });

  it("restores a cleared list in original order after an earlier delete", async () => {
    vi.useFakeTimers();
    setPrefs({
      voiceActivationRetainSamples: true,
      voiceActivationSamples: JSON.stringify([
        sampleRecord("a", 0),
        sampleRecord("b", 1),
        sampleRecord("c", 2),
      ]),
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      applyPrefsUpdate(update as never);
      return Promise.resolve();
    });

    await deleteVoiceActivationSample("a");
    const removed = await clearVoiceActivationSamples();
    expect(removed).toEqual(["b", "c"]);

    await expect(
      undoVoiceActivationSampleDeletes(["a", ...removed]),
    ).resolves.toBe(true);

    const saved = JSON.parse(
      (userPrefs() as { voiceActivationSamples: string })
        .voiceActivationSamples,
    ) as Array<{ id: string }>;
    expect(saved.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });
});

describe("a start still in flight when the user turns voice activation off", () => {
  // Interleaving: enable pauses inside the native start, the user disables
  // while it is paused, and only then does the start complete. The start must
  // not report itself as running, and a stop must follow it.
  it("reports the start as failed and stops the worker it started", async () => {
    const prefs = { ...enabledPrefs, voiceActivationEnabled: false };
    setPrefs(prefs);
    vi.mocked(updateUserPreferences).mockImplementation((apply) => {
      apply(prefs as never);
      return Promise.resolve();
    });
    let releaseStart: () => void = () => undefined;
    mocks.invoke.mockImplementation((command: unknown) =>
      command === "voice_activation_start"
        ? new Promise<void>((resolve) => {
            releaseStart = resolve;
          })
        : Promise.resolve(),
    );

    const enabling = setVoiceActivationEnabled(true);
    for (let turn = 0; turn < 50; turn += 1) {
      if (
        mocks.invoke.mock.calls.some((c) => c[0] === "voice_activation_start")
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(mocks.invoke).toHaveBeenCalledWith(
      "voice_activation_start",
      expect.anything(),
    );

    await setVoiceActivationEnabled(false);
    releaseStart();
    const started = await enabling;

    const commands = mocks.invoke.mock.calls.map((c) => c[0]);
    expect(prefs.voiceActivationEnabled).toBe(false);
    expect(started).toBe(false);
    expect(commands.lastIndexOf("voice_activation_stop")).toBeGreaterThan(
      commands.indexOf("voice_activation_start"),
    );
  });
});

describe("a settings restart while a startup start is in flight", () => {
  // Interleaving: startup restore suspends inside the native start, and the
  // user saves new phrases before it resolves. The restart must not reuse that
  // start, or the worker arms the phrases from before the edit.
  it("waits for that start before arming the saved phrases", async () => {
    setPrefs({ ...enabledPrefs });
    const starts: Array<{ startPhrase?: string }> = [];
    let releaseStart: () => void = () => undefined;
    mocks.invoke.mockImplementation((command: unknown, payload: unknown) => {
      if (command !== "voice_activation_start") return Promise.resolve();
      const args = (payload as { args: { startPhrase?: string } }).args;
      starts.push(args);
      if (starts.length === 1) {
        return new Promise<void>((resolve) => {
          releaseStart = resolve;
        });
      }
      return Promise.resolve();
    });

    const restore = restoreVoiceActivation();
    for (let turn = 0; turn < 50 && starts.length === 0; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(starts).toHaveLength(1);

    setPrefs({ ...enabledPrefs, voiceActivationStartPhrase: "Hey Nova" });
    const restart = restartVoiceActivationIfEnabled();
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(
      mocks.invoke.mock.calls.some(
        (call) => call[0] === "voice_activation_stop",
      ),
    ).toBe(false);

    releaseStart();
    await restore;
    await expect(restart).resolves.toBe(true);
    expect(starts).toHaveLength(2);
    expect(starts[1].startPhrase).toBe("Hey Nova");
  });
});

describe("overlapping restarts after a phrase or sensitivity edit", () => {
  // Interleaving: the first edit's start is still in flight when a second edit
  // restarts the worker. A stop issued while a start is pending supersedes it
  // natively, and the superseded start reports failure. That supersession is
  // not a user disable, so the preference must stay on and no rollback runs.
  it("keeps voice activation on when a restart overlaps a pending start", async () => {
    const prefs = { ...enabledPrefs };
    setPrefs(prefs);
    let holdFirstStart = true;
    let pending: {
      resolve: () => void;
      reject: (error: Error) => void;
    } | null = null;
    let supersededByStop = false;
    mocks.invoke.mockImplementation((command: unknown) => {
      if (command === "voice_activation_start" && holdFirstStart) {
        holdFirstStart = false;
        return new Promise<void>((resolve, reject) => {
          pending = { resolve, reject };
        });
      }
      if (command === "voice_activation_stop" && pending) {
        supersededByStop = true;
        const { reject } = pending;
        pending = null;
        reject(new Error("voice activation was stopped while it was starting"));
      }
      return Promise.resolve();
    });

    const first = restartVoiceActivationIfEnabled();
    for (let turn = 0; turn < 50; turn += 1) {
      if (pending) break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const second = restartVoiceActivationIfEnabled();
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // The first start completes on its own, as it does natively when nothing
    // supersedes it.
    const release = pending as { resolve: () => void } | null;
    pending = null;
    release?.resolve();
    await Promise.all([first, second]);

    expect(supersededByStop).toBe(false);
    expect(prefs.voiceActivationEnabled).toBe(true);
    expect(updateUserPreferences).not.toHaveBeenCalled();
    expect(mocks.warning).not.toHaveBeenCalledWith(
      expect.stringContaining("could not restart"),
    );
    const commands = mocks.invoke.mock.calls.map((c) => c[0]);
    expect(commands.filter((c) => c === "voice_activation_start").length).toBe(
      2,
    );
    expect(commands.at(-1)).toBe("voice_activation_start");
  });
});

describe("setVoiceActivationPhrases", () => {
  it("rejects an overlapping pair while enabled and writes nothing", async () => {
    setPrefs(enabledPrefs);
    // The updater receives the live preferences; a rejected edit returns false
    // from it and must leave them untouched.
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await setVoiceActivationPhrases("computer", "computer please");

    expect(prefs.voiceActivationStartPhrase).toBe("Hey Maus");
    expect(prefs.voiceActivationStopPhrase).toBe("Stop listening");
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining("Voice activation phrase pair rejected"),
    );
    expect(mocks.invoke).not.toHaveBeenCalledWith(
      "voice_activation_start",
      expect.anything(),
    );
  });
});

describe("setVoiceActivationEnabled turning off", () => {
  it("stops the worker before the write and again after it", async () => {
    // The stop before the write keeps a failed write from reporting off over a
    // live microphone. The stop after it closes the window in which a queued
    // restart could have armed a worker, so the disable never returns with one
    // live behind a switch that reads off.
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    const order: string[] = [];
    mocks.invoke.mockImplementation((command: unknown) => {
      if (command === "voice_activation_stop") order.push("stop");
      return Promise.resolve();
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      order.push("write");
      update(prefs as never);
      return Promise.resolve();
    });

    await setVoiceActivationEnabled(false);

    expect(order).toEqual(["stop", "write", "stop"]);
    expect(prefs.voiceActivationEnabled).toBe(false);
  });

  it("reports a second stop that did not confirm and keeps the switch off", async () => {
    // The preference is durable by the time the second stop runs, so the switch
    // reads off. A stop that does not confirm means the microphone may still be
    // listening, and the caller has to say so instead of the failure dying in a
    // log line.
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    let stops = 0;
    mocks.invoke.mockImplementation((command: unknown) => {
      if (command !== "voice_activation_stop") return Promise.resolve();
      stops += 1;
      return stops === 1
        ? Promise.resolve()
        : Promise.reject(new Error("the worker did not confirm the stop"));
    });
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await expect(setVoiceActivationEnabled(false)).resolves.toBe(false);
    expect(stops).toBe(2);
    expect(prefs.voiceActivationEnabled).toBe(false);
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining("the second stop did not confirm"),
    );
  });

  it("treats a repeated stop as a no-op", async () => {
    // The worker is taken out of its slot by the first stop, so the second one
    // finds nothing to stop. Both confirm, and the disable reports success.
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    mocks.invoke.mockImplementation(() => Promise.resolve());
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await expect(setVoiceActivationEnabled(false)).resolves.toBe(true);
    expect(
      mocks.invoke.mock.calls.filter(
        ([command]) => command === "voice_activation_stop",
      ),
    ).toHaveLength(2);
    expect(prefs.voiceActivationEnabled).toBe(false);
  });

  it("leaves the preference on when the stop fails", async () => {
    // A failed stop must not leave the saved state off over a worker that is
    // still listening.
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    mocks.invoke.mockImplementation((command: unknown) =>
      command === "voice_activation_stop"
        ? Promise.reject(new Error("the microphone is busy"))
        : Promise.resolve(),
    );
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await expect(setVoiceActivationEnabled(false)).rejects.toThrow(
      "the microphone is busy",
    );
    expect(prefs.voiceActivationEnabled).toBe(true);
    expect(updateUserPreferences).not.toHaveBeenCalled();
  });

  it("keeps a failed cancel and the running transfer visible", async () => {
    // A cancel the sidecar rejects leaves the transfer running. Clearing the
    // model outcome here would hide a download that is still running and a
    // cancellation the user was never told failed.
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    setAppState({
      voiceActivationRuntime: {
        ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
        modelPhase: "downloading",
      },
    });
    mocks.invoke.mockImplementation(() => Promise.resolve());
    mocks.cancelModelDownload.mockRejectedValueOnce(new Error("ipc down"));
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await expect(setVoiceActivationEnabled(false)).resolves.toBe(true);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe(
      "cancel-failed",
    );
    expect(getAppState().voiceActivationRuntime.modelError).toBeTruthy();
  });

  it("retries the cancel while a rejected cancel still has a transfer running", async () => {
    // "cancel-failed" keeps the transfer running, so a second disable must
    // still ask the sidecar to stop it instead of leaving a hidden download.
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    setAppState({
      voiceActivationRuntime: {
        ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
        modelPhase: "cancel-failed",
      },
    });
    mocks.invoke.mockImplementation(() => Promise.resolve());
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await expect(setVoiceActivationEnabled(false)).resolves.toBe(true);
    expect(mocks.cancelModelDownload).toHaveBeenCalledTimes(1);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("idle");
  });

  it("clears the model outcome when the cancel succeeds", async () => {
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    setAppState({
      voiceActivationRuntime: {
        ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
        modelPhase: "downloading",
      },
    });
    mocks.invoke.mockImplementation(() => Promise.resolve());
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await expect(setVoiceActivationEnabled(false)).resolves.toBe(true);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("idle");
  });
});

describe("worker handles in the store", () => {
  it("records the lease and sidecar URL and clears both on stop", async () => {
    setPrefs(enabledPrefs);

    await restoreVoiceActivation();

    expect(getAppState().voiceActivationRuntime.leaseRelease).toBe(
      mocks.releaseLease,
    );
    expect(getAppState().voiceActivationRuntime.sidecarUrl).toBe(
      "http://sidecar",
    );

    await stopVoiceActivation();

    expect(mocks.releaseLease).toHaveBeenCalledTimes(1);
    expect(getAppState().voiceActivationRuntime.leaseRelease).toBeNull();
    expect(getAppState().voiceActivationRuntime.sidecarUrl).toBeNull();
  });

  it("takes one lease when two starts overlap", async () => {
    setPrefs(enabledPrefs);
    vi.mocked(updateUserPreferences).mockImplementation(async (apply) => {
      applyPrefsUpdate(apply as never);
    });
    let releaseStart: () => void = () => undefined;
    mocks.invoke.mockImplementation((command: unknown) =>
      command === "voice_activation_start"
        ? new Promise<void>((resolve) => {
            releaseStart = resolve;
          })
        : Promise.resolve(),
    );

    const first = setVoiceActivationEnabled(true);
    const second = setVoiceActivationEnabled(true);
    for (let turn = 0; turn < 50; turn += 1) {
      if (
        mocks.invoke.mock.calls.some((c) => c[0] === "voice_activation_start")
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    releaseStart();
    await Promise.all([first, second]);

    expect(mocks.acquireLease).toHaveBeenCalledTimes(1);
  });
});

describe("downloadVoiceActivationModel", () => {
  const snapshot = (patch: Record<string, unknown> = {}) => ({
    jobId: "job-1",
    model: "sense-voice",
    status: "running",
    bytesDownloaded: 100,
    totalBytes: 200,
    progress: 0.42,
    error: null,
    ...patch,
  });

  it("reports downloading, then verifying, then ready", async () => {
    const phases: string[] = [];
    mocks.downloadModel.mockImplementationOnce(
      (args: { onProgress?: (s: Record<string, unknown>) => void }) => {
        args.onProgress?.(snapshot());
        phases.push(getAppState().voiceActivationRuntime.modelPhase);
        args.onProgress?.(snapshot({ status: "completed", progress: 1 }));
        phases.push(getAppState().voiceActivationRuntime.modelPhase);
        return Promise.resolve({ downloaded: true, valid: true });
      },
    );

    const ok = await downloadVoiceActivationModel();

    expect(ok).toBe(true);
    expect(phases).toEqual(["downloading", "verifying"]);
    const runtime = getAppState().voiceActivationRuntime;
    expect(runtime.modelPhase).toBe("ready");
    expect(runtime.modelDownload).toBeNull();
  });

  it("keeps the transfer detail in the log and a fixed message on the card", async () => {
    mocks.downloadModel.mockImplementationOnce(() =>
      Promise.reject(new Error("disk full at C:\\Users\\me\\models")),
    );

    const ok = await downloadVoiceActivationModel();

    expect(ok).toBe(false);
    const runtime = getAppState().voiceActivationRuntime;
    expect(runtime.modelPhase).toBe("failed");
    // The sidecar text can name a path, a host or a request detail, so the card
    // shows a fixed message and the detail goes to the log.
    expect(runtime.modelError).toBe(
      "The speech model could not be downloaded.",
    );
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining("disk full"),
    );
  });

  it("names an incomplete download instead of a validation failure", async () => {
    mocks.downloadModel.mockImplementationOnce(
      (args: { onProgress?: (s: Record<string, unknown>) => void }) => {
        args.onProgress?.(snapshot());
        return Promise.resolve({ downloaded: false, valid: false });
      },
    );

    const ok = await downloadVoiceActivationModel();

    expect(ok).toBe(false);
    const runtime = getAppState().voiceActivationRuntime;
    expect(runtime.modelPhase).toBe("failed");
    expect(runtime.modelError).toBe(
      "The speech model could not be downloaded.",
    );
  });

  it("reports cancelled when the transfer returns null", async () => {
    mocks.downloadModel.mockImplementationOnce(
      (args: { onProgress?: (s: Record<string, unknown>) => void }) => {
        args.onProgress?.(snapshot());
        return Promise.resolve(null);
      },
    );

    const ok = await downloadVoiceActivationModel();

    expect(ok).toBe(false);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("cancelled");
  });

  it("cancels the sidecar transfer and records the phase", async () => {
    setAppState({
      voiceActivationRuntime: {
        ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
        modelPhase: "downloading",
      },
    });

    await cancelVoiceActivationModelDownload();

    expect(mocks.cancelModelDownload).toHaveBeenCalledWith({
      model: "sense-voice",
      preferGpu: false,
    });
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("cancelled");
  });

  it("leaves a transfer another feature is waiting on running", async () => {
    setAppState({
      voiceActivationRuntime: {
        ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
        modelPhase: "downloading",
      },
    });
    mocks.hasOtherDownloadConsumer.mockImplementation(() => true);

    await cancelVoiceActivationModelDownload();

    // The sidecar runs one job per model, so a cancel here would uninstall the
    // copy local dictation is waiting on.
    expect(mocks.cancelModelDownload).not.toHaveBeenCalled();
    const runtime = getAppState().voiceActivationRuntime;
    expect(runtime.modelPhase).toBe("cancel-failed");
    expect(runtime.modelError).toContain("could not be cancelled");
  });

  it("settles an in-flight transfer once when the cancel stops it", async () => {
    let finishTransfer: (status: null) => void = () => undefined;
    mocks.downloadModel.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          finishTransfer = resolve;
        }),
    );
    mocks.cancelModelDownload.mockImplementationOnce(() => {
      finishTransfer(null);
      return Promise.resolve({});
    });

    const downloading = downloadVoiceActivationModel();
    await Promise.resolve();
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("downloading");

    await cancelVoiceActivationModelDownload();

    await expect(downloading).resolves.toBe(false);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("cancelled");
    expect(getAppState().voiceActivationRuntime.modelDownload).toBeNull();
  });

  it("reports a failed cancel instead of claiming the transfer stopped", async () => {
    setAppState({
      voiceActivationRuntime: {
        ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
        modelPhase: "downloading",
      },
    });
    mocks.cancelModelDownload.mockRejectedValueOnce(new Error("ipc down"));

    await cancelVoiceActivationModelDownload();

    expect(getAppState().voiceActivationRuntime.modelPhase).toBe(
      "cancel-failed",
    );
    expect(getAppState().voiceActivationRuntime.modelError).toBeTruthy();
  });

  it("keeps the cancel outcome when the stopped transfer settles later", async () => {
    let finish!: (value: unknown) => void;
    mocks.downloadModel.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );

    const transfer = downloadVoiceActivationModel();
    await Promise.resolve();
    await cancelVoiceActivationModelDownload();
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("cancelled");

    finish(null);
    await expect(transfer).resolves.toBe(false);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("cancelled");
  });

  it("does not let a superseded transfer write over the retry", async () => {
    let finishFirst!: (value: unknown) => void;
    let finishSecond!: (value: unknown) => void;
    mocks.downloadModel
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishSecond = resolve;
        }),
      );

    const first = downloadVoiceActivationModel();
    await Promise.resolve();
    const second = downloadVoiceActivationModel();
    await Promise.resolve();

    finishFirst({ downloaded: false, valid: false });
    await expect(first).resolves.toBe(false);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("downloading");

    finishSecond({ downloaded: true, valid: true });
    await expect(second).resolves.toBe(true);
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("ready");
  });

  it("leaves a transfer another consumer is waiting on running", async () => {
    const prefs: Record<string, unknown> = { ...enabledPrefs };
    setPrefs(prefs);
    setAppState({
      voiceActivationRuntime: {
        ...INITIAL_VOICE_ACTIVATION_RUNTIME_STATE,
        modelPhase: "downloading",
      },
    });
    mocks.invoke.mockImplementation(() => Promise.resolve());
    mocks.hasOtherDownloadConsumer.mockReturnValueOnce(true);
    vi.mocked(updateUserPreferences).mockImplementation((update) => {
      update(prefs as never);
      return Promise.resolve();
    });

    await expect(setVoiceActivationEnabled(false)).resolves.toBe(true);
    // Cancelling would stop the model job the other feature is installing.
    expect(mocks.cancelModelDownload).not.toHaveBeenCalled();
    expect(getAppState().voiceActivationRuntime.modelPhase).toBe("idle");
  });

  it("settles two callers from the transfer the sidecar runs once", async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    mocks.downloadModel.mockReturnValue(pending);

    const first = downloadVoiceActivationModel();
    await Promise.resolve();
    const second = downloadVoiceActivationModel();
    await Promise.resolve();
    finish({ downloaded: true, valid: true });

    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    // Both callers asked the sidecar and both settle, which is what the action
    // owns. The join itself is the transport's: one job per model, proven
    // against the sidecar's own request path in
    // `src/sidecars/local-transcription.sidecar.test.ts`, under "joins the
    // running job for a model instead of starting a second one".
    expect(mocks.downloadModel).toHaveBeenCalledTimes(2);
  });
});
