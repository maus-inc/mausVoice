import type { Transcription } from "@maus-inc/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  navigateMock,
  scheduleAutomaticPostProcessEditRetryMock,
  surfaceMainWindowMock,
  warningMock,
} = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  scheduleAutomaticPostProcessEditRetryMock: vi.fn(),
  surfaceMainWindowMock: vi.fn(),
  warningMock: vi.fn(),
}));

vi.mock("../../router", () => ({
  getBrowserRouter: () => ({ navigate: navigateMock }),
}));
vi.mock("../../actions/transcriptions.actions", () => ({
  scheduleAutomaticPostProcessEditRetry:
    scheduleAutomaticPostProcessEditRetryMock,
}));
vi.mock("../../hooks/tauri.hooks", () => ({
  useTauriListen: () => {},
}));
vi.mock("../../hooks/toast.hooks", () => ({
  useToastAction: () => {},
}));
vi.mock("../../hooks/hotkey.hooks", () => ({
  useHotkeyFire: () => {},
  useHotkeyHold: () => {},
  useHotkeyHoldMany: () => {},
}));
vi.mock("../../utils/window.utils", () => ({
  surfaceMainWindow: surfaceMainWindowMock,
}));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: warningMock,
    error: vi.fn(),
    verbose: vi.fn(),
    stopwatch: vi.fn(),
  }),
}));

import {
  createStartupCompletionBarrier,
  claimVoiceTakeForStop,
  consumeVoiceTake,
  createPhaseBookkeeper,
  endVoiceTake,
  orderExternalPhaseWrite,
  formatReviewPersistenceFailure,
  handleEmptyTranscriptionResult,
  postProcessFinalizedTranscript,
  releaseCancelledWake,
  releaseWakeOnAbort,
  runCurrentRecordingControl,
  surfacePersistedReviewInHistory,
} from "./DictationSideEffects";
import { POST_PROCESS_ERROR_CATEGORY } from "../../actions/post-process-error-category";
import type { PostProcessMetadata } from "../../actions/transcribe.actions";
import type { HandleTranscriptResult } from "../../types/strategy.types";
import type {
  HandleEmptyResultInput,
  PostTranscriptInput,
} from "./DictationSideEffects";
import type { BaseStrategy } from "../../strategies/base.strategy";
import { LIVE_PROVIDER_UNAVAILABLE_WARNING } from "./dictation-live-start";
import type { ToastAction } from "../../types/toast.types";
import {
  enqueueHistoryPersist,
  flushHistoryPersist,
  MAX_HISTORY_PERSIST_QUEUE,
  resetHistoryPersistQueue,
} from "../../utils/history-persist.utils";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";

type ToastCall = {
  message: string;
  toastType: "info" | "error";
  duration?: number;
  action?: ToastAction;
};

type StoreCall = {
  rawTranscript: string | null;
  transcript: string | null;
  warnings: string[];
};

type StorageStrategy = Pick<BaseStrategy, "shouldStoreTranscript">;

const baseStrategyStub = (
  overrides: Partial<StorageStrategy> = {},
): StorageStrategy => ({
  shouldStoreTranscript: () => true,
  ...overrides,
});

const asToastCall = (spy: ReturnType<typeof vi.fn>, index = 0): ToastCall =>
  spy.mock.calls[index]?.[0] as ToastCall;

const asStoreCall = (spy: ReturnType<typeof vi.fn>, index = 0): StoreCall =>
  spy.mock.calls[index]?.[0] as StoreCall;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

describe("recording startup barrier", () => {
  it("keeps stop waiting through live-provider startup, including an early capture", async () => {
    const startup = createStartupCompletionBarrier(7);
    let settleTake!: () => void;
    let settled = false;
    const takeStartup = startup.entry.promise.then(() => {
      settled = true;
    });

    const providerStartup = new Promise<void>((resolve) => {
      settleTake = resolve;
    });
    startup.extendUntil(providerStartup);
    startup.complete();
    await Promise.resolve();

    expect(startup.entry.operationId).toBe(7);
    expect(settled).toBe(false);
    settleTake();
    await takeStartup;
    expect(settled).toBe(true);
  });

  it("settles once setup completes when no separate provider startup exists", async () => {
    const startup = createStartupCompletionBarrier(8);
    startup.complete();
    await expect(startup.entry.promise).resolves.toBeUndefined();
  });
});

describe("recording control completion", () => {
  it.each([false, true])(
    "ignores an old recording's completion (reject=%s)",
    async (reject) => {
      const native = deferred<void>();
      const apply = vi.fn(async () => {});
      let isCurrent = true;
      const pending = runCurrentRecordingControl(
        () => native.promise,
        () => isCurrent,
        apply,
      );
      isCurrent = false;
      if (reject) native.reject(new Error("recording aborted"));
      else native.resolve();
      await pending;
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it("applies current controls and propagates current failures", async () => {
    const apply = vi.fn(async () => {});
    await runCurrentRecordingControl(
      async () => {},
      () => true,
      apply,
    );
    expect(apply).toHaveBeenCalledOnce();
    const error = new Error("could not pause");
    await expect(
      runCurrentRecordingControl(
        async () => {
          throw error;
        },
        () => true,
        apply,
      ),
    ).rejects.toThrow(error);
    expect(apply).toHaveBeenCalledOnce();
  });
});

describe("formatReviewPersistenceFailure", () => {
  it.each([
    [
      "Incognito Mode",
      true,
      "History is unavailable in Incognito Mode. Your edited transcript remains on the pill.",
    ],
    [
      "a storage failure",
      false,
      "Could not save the edited transcript. It remains on the pill so you can retry.",
    ],
  ])(
    "uses an extractable literal message for %s",
    (_name, incognito, expected) => {
      const formatMessage = vi.fn(
        (descriptor: { defaultMessage: string }) => descriptor.defaultMessage,
      );

      expect(formatReviewPersistenceFailure(formatMessage, incognito)).toBe(
        expected,
      );
      expect(formatMessage).toHaveBeenCalledWith({ defaultMessage: expected });
    },
  );
});

describe("surfacePersistedReviewInHistory", () => {
  beforeEach(() => {
    navigateMock.mockReset();
    surfaceMainWindowMock.mockReset();
    warningMock.mockReset();
    navigateMock.mockResolvedValue(undefined);
    surfaceMainWindowMock.mockResolvedValue(true);
  });

  it("keeps durable review persistence successful when surfacing the window fails", async () => {
    surfaceMainWindowMock.mockResolvedValueOnce(false);

    await expect(surfacePersistedReviewInHistory()).resolves.toBeUndefined();

    expect(navigateMock).toHaveBeenCalledWith("/dashboard/transcriptions");
    expect(warningMock).toHaveBeenCalledWith(
      expect.stringContaining("Could not surface the saved transcript"),
    );
  });

  it("logs a navigation failure without throwing after the History row is saved", async () => {
    navigateMock.mockRejectedValueOnce(new Error("router unavailable"));

    await expect(surfacePersistedReviewInHistory()).resolves.toBeUndefined();

    expect(warningMock).toHaveBeenCalledWith(
      expect.stringContaining("Could not navigate to the saved transcript"),
    );
  });
});

describe("handleEmptyTranscriptionResult (#418)", () => {
  beforeEach(() => {
    warningMock.mockClear();
    resetHistoryPersistQueue();
  });

  const outcomeSink = () => vi.fn<HandleEmptyResultInput["showOutcome"]>();

  const storeWithAudio = () =>
    vi.fn<HandleEmptyResultInput["storeTranscriptionFn"]>(() =>
      Promise.resolve({
        transcription: {
          id: "failure-row",
          createdAt: "2026-01-01T00:00:00.000Z",
          createdByUserId: "user",
          transcript: "",
          isDeleted: false,
          audio: { filePath: "failure.wav", durationMs: 1 },
        },
        wordCount: 0,
      }),
    );

  const storeWithoutAudio = () =>
    vi.fn<HandleEmptyResultInput["storeTranscriptionFn"]>(() =>
      Promise.resolve({ transcription: null, wordCount: 0 }),
    );

  it("reports the outcome on the pill and stores a failure marker without emitting recording_failed", async () => {
    const showOutcome = outcomeSink();
    const storeTranscriptionFn = storeWithoutAudio();
    const refreshMember = vi.fn();

    const result = await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1, 0.2]), sampleRate: 16000 },
      transcribeResult: {
        rawTranscript: null,
        metadata: {},
        warnings: ["provider timed out"],
      },
      sessionKind: "live-streaming",
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember,
    });
    await flushHistoryPersist();

    expect(result).toEqual({ handled: true });
    expect(showOutcome).toHaveBeenCalledTimes(1);
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Audio not saved",
      tone: "error",
    });
    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
    expect(asStoreCall(storeTranscriptionFn)).toMatchObject({
      rawTranscript: null,
      transcript: null,
      warnings: ["provider timed out"],
    });
    // The synthetic `recording_failed` emission was removed along with the
    // `emitFailed` input: this path owns its own outcome, and forwarding to
    // the global listener stacked a second generic error over it.
    expect(refreshMember).toHaveBeenCalledTimes(1);
  });

  it("only claims recovery audio was saved when storage returned an audio snapshot", async () => {
    const showOutcome = outcomeSink();

    await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: {
        rawTranscript: null,
        metadata: {},
        warnings: ["provider timed out"],
      },
      sessionKind: "live-streaming",
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn: storeWithAudio(),
      refreshMember: vi.fn(),
    });
    await flushHistoryPersist();

    expect(showOutcome).toHaveBeenCalledWith({
      text: "Saved for retry",
      tone: "success",
    });
  });

  it("retains audio when the intake subscription failed without provider warnings", async () => {
    const showOutcome = outcomeSink();
    const storeTranscriptionFn = storeWithAudio();

    await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: { rawTranscript: null, metadata: {}, warnings: [] },
      sessionKind: "live-streaming",
      audioIntakeSubscriptionFailed: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
    });
    await flushHistoryPersist();

    expect(asStoreCall(storeTranscriptionFn).warnings).toContain(
      "Live audio could not be sent to the transcription provider because the audio-chunk subscription failed.",
    );
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Saved for retry",
      tone: "success",
    });
  });

  it("keeps the recording when the live provider never started", async () => {
    // A provider that could not open its socket produced no warnings of its
    // own. Without the explicit flag this result is an honest empty transcript
    // and would be dropped, taking the spoken audio with it.
    const showOutcome = outcomeSink();
    const storeTranscriptionFn = storeWithAudio();

    const result = await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: undefined,
      sessionKind: "live-streaming",
      liveProviderUnavailable: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
    });
    await flushHistoryPersist();

    expect(result).toEqual({ handled: true });
    expect(asStoreCall(storeTranscriptionFn).warnings).toContain(
      LIVE_PROVIDER_UNAVAILABLE_WARNING,
    );
    expect(storeTranscriptionFn).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: {
          samples: new Float32Array([0.1]),
          sampleRate: 16_000,
        },
      }),
    );
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Saved for retry",
      tone: "success",
    });
  });

  it("recovers rather than accepting a nonempty partial live transcript after audio loss", async () => {
    const showOutcome = outcomeSink();
    const storeTranscriptionFn = storeWithoutAudio();
    const result = await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: {
        rawTranscript: "partial words",
        metadata: {},
        warnings: [],
      },
      sessionKind: "live-streaming",
      audioIntakeDiscontinuous: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
    });
    await flushHistoryPersist();
    expect(result).toEqual({ handled: true });
    expect(asStoreCall(storeTranscriptionFn).rawTranscript).toBeNull();
    expect(asStoreCall(storeTranscriptionFn).warnings).toContain(
      "Live audio was incomplete; the transcript may be missing words.",
    );
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Partial result. Audio not saved",
      tone: "error",
    });
  });

  it("says the result was incomplete when a discontinuous live recording was retained", async () => {
    const showOutcome = outcomeSink();
    await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: undefined,
      sessionKind: "live-streaming",
      audioIntakeDiscontinuous: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn: storeWithAudio(),
      refreshMember: vi.fn(),
    });
    await flushHistoryPersist();
    // The waveform is kept, but the transcript is missing the words the
    // stream dropped and some of them may already be inserted. Reporting a
    // clean save would hide both facts, and the message names the audio so it
    // is not read as a failed save.
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Incomplete result. Audio saved for retry",
      tone: "info",
    });
  });

  it("says no audio was captured when the take holds no samples", async () => {
    const showOutcome = outcomeSink();
    await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array(0), sampleRate: 16_000 },
      transcribeResult: undefined,
      sessionKind: "live-streaming",
      liveProviderUnavailable: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn: storeWithoutAudio(),
      refreshMember: vi.fn(),
    });
    await flushHistoryPersist();
    expect(showOutcome).toHaveBeenCalledWith({
      text: "No audio captured",
      tone: "error",
    });
  });

  it("preserves failed audio even when the pill cannot return to idle", async () => {
    const storeTranscriptionFn = storeWithoutAudio();
    await expect(
      handleEmptyTranscriptionResult({
        audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
        transcribeResult: undefined,
        sessionKind: "live-streaming",
        audioIntakeDiscontinuous: true,
        strategy: baseStrategyStub(),
        formatMessage: (descriptor) => descriptor.defaultMessage,
        showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
        showOutcome: outcomeSink(),
        storeTranscriptionFn,
        refreshMember: vi.fn(),
        sendIdle: () => Promise.reject(new Error("pill unavailable")),
      }),
    ).resolves.toEqual({ handled: true });
    await flushHistoryPersist();
    expect(storeTranscriptionFn).toHaveBeenCalledOnce();
  });

  it("preserves failed audio when returning the pill to idle hangs", async () => {
    vi.useFakeTimers();
    try {
      const storeTranscriptionFn = storeWithoutAudio();
      const handling = handleEmptyTranscriptionResult({
        audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
        transcribeResult: undefined,
        sessionKind: "live-streaming",
        audioIntakeDiscontinuous: true,
        strategy: baseStrategyStub(),
        formatMessage: (descriptor) => descriptor.defaultMessage,
        showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
        showOutcome: outcomeSink(),
        storeTranscriptionFn,
        refreshMember: vi.fn(),
        sendIdle: () => new Promise(() => {}),
      });
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(handling).resolves.toEqual({ handled: true });
      await flushHistoryPersist();
      expect(storeTranscriptionFn).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not persist incomplete live audio when the capture policy forbids it", async () => {
    const showOutcome = outcomeSink();
    const storeTranscriptionFn =
      vi.fn<HandleEmptyResultInput["storeTranscriptionFn"]>();
    await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: undefined,
      sessionKind: "live-streaming",
      audioIntakeDiscontinuous: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
      persistAllowedAtCapture: false,
    });
    await flushHistoryPersist();
    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Partial result. Audio not saved",
      tone: "error",
    });
  });

  it("ignores live audio loss for non-live sessions with a complete result", async () => {
    const showOutcome = outcomeSink();
    const storeTranscriptionFn =
      vi.fn<HandleEmptyResultInput["storeTranscriptionFn"]>();
    const result = await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: {
        rawTranscript: "complete",
        metadata: {},
        warnings: [],
      },
      sessionKind: "after-stop",
      audioIntakeDiscontinuous: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
    });
    expect(result).toEqual({ handled: false });
    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(showOutcome).not.toHaveBeenCalled();
  });

  it("ignores a failed intake subscription for a batch/after-stop session", async () => {
    // The failure only disables pause pretranscription for these kinds; the
    // full recording is still transcribed at stop, so an empty provider result
    // must not gain the live-provider warning or be stored as a failure.
    const showOutcome = outcomeSink();
    const storeTranscriptionFn =
      vi.fn<HandleEmptyResultInput["storeTranscriptionFn"]>();

    const result = await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
      transcribeResult: { rawTranscript: null, metadata: {}, warnings: [] },
      sessionKind: "after-stop",
      audioIntakeSubscriptionFailed: true,
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
    });

    expect(result).toEqual({ handled: false });
    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(showOutcome).not.toHaveBeenCalled();
  });

  it("reports a storage failure without rejecting the stop flow", async () => {
    const showOutcome = outcomeSink();
    const storeTranscriptionFn = vi.fn<
      HandleEmptyResultInput["storeTranscriptionFn"]
    >(() => Promise.reject(new Error("disk full")));

    await expect(
      handleEmptyTranscriptionResult({
        audio: { samples: new Float32Array([0.1]), sampleRate: 16_000 },
        transcribeResult: {
          rawTranscript: null,
          metadata: {},
          warnings: ["provider timed out"],
        },
        sessionKind: "live-streaming",
        strategy: baseStrategyStub(),
        formatMessage: (descriptor) => descriptor.defaultMessage,
        showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
        showOutcome,
        storeTranscriptionFn,
        refreshMember: vi.fn(),
      }),
    ).resolves.toEqual({ handled: true });

    expect(warningMock).toHaveBeenCalledWith(
      expect.stringContaining("Could not preserve the failed recording"),
    );
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Audio not saved",
      tone: "error",
    });
  });

  it("reports a suppressed recording as not kept rather than as a failure", async () => {
    const showOutcome = outcomeSink();
    const storeTranscriptionFn = storeWithoutAudio();

    await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16000 },
      transcribeResult: {
        rawTranscript: null,
        metadata: {},
        warnings: ["provider failed"],
      },
      sessionKind: "live-streaming",
      strategy: baseStrategyStub({ shouldStoreTranscript: () => false }),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
    });

    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    // Agent mode declines to store, so the recording is not lost to a failure.
    // An error tone here would blame the app for the mode the user chose.
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Recording not kept",
      tone: "info",
    });
  });

  it("reports a full History queue as a lost recording, not as a suppression", async () => {
    for (let index = 0; index < MAX_HISTORY_PERSIST_QUEUE; index += 1) {
      void enqueueHistoryPersist(
        () => new Promise<void>(() => {}),
        "queue-full fixture",
        { awaited: true },
      );
    }
    const showOutcome = outcomeSink();
    const storeTranscriptionFn = storeWithoutAudio();

    await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array([0.1]), sampleRate: 16000 },
      transcribeResult: {
        rawTranscript: null,
        metadata: {},
        warnings: ["provider failed"],
      },
      sessionKind: "live-streaming",
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn,
      refreshMember: vi.fn(),
    });

    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(showOutcome).toHaveBeenCalledWith({
      text: "Audio not saved",
      tone: "error",
    });
  });

  it("keeps an ephemeral session out of History without reporting a failure", async () => {
    const previous = getAppState();
    setAppState(
      {
        ...previous,
        local: { ...previous.local, ephemeralSessionActive: true },
      },
      true,
    );
    try {
      const showOutcome = outcomeSink();
      const storeTranscriptionFn = storeWithoutAudio();

      await handleEmptyTranscriptionResult({
        audio: { samples: new Float32Array([0.1]), sampleRate: 16000 },
        transcribeResult: {
          rawTranscript: null,
          metadata: {},
          warnings: ["provider failed"],
        },
        sessionKind: "live-streaming",
        strategy: baseStrategyStub(),
        formatMessage: (descriptor) => descriptor.defaultMessage,
        showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
        showOutcome,
        storeTranscriptionFn,
        refreshMember: vi.fn(),
      });

      expect(storeTranscriptionFn).not.toHaveBeenCalled();
      expect(showOutcome).toHaveBeenCalledWith({
        text: "Recording not kept",
        tone: "info",
      });
    } finally {
      setAppState(structuredClone(INITIAL_APP_STATE), true);
    }
  });

  it("returns handled: false when rawTranscript is non-empty (caller continues)", async () => {
    const showOutcome = outcomeSink();
    const result = await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array(0), sampleRate: 16000 },
      transcribeResult: {
        rawTranscript: "ok",
        metadata: {},
        warnings: [],
      },
      sessionKind: "live-streaming",
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn:
        vi.fn<HandleEmptyResultInput["storeTranscriptionFn"]>(),
      refreshMember: vi.fn(),
    });

    expect(result).toEqual({ handled: false });
    expect(showOutcome).not.toHaveBeenCalled();
  });

  it("returns handled: false when warnings are empty (caller continues with no-op)", async () => {
    const showOutcome = outcomeSink();
    const result = await handleEmptyTranscriptionResult({
      audio: { samples: new Float32Array(0), sampleRate: 16000 },
      transcribeResult: {
        rawTranscript: null,
        metadata: {},
        warnings: [],
      },
      sessionKind: "live-streaming",
      strategy: baseStrategyStub(),
      formatMessage: (descriptor) => descriptor.defaultMessage,
      showToast: vi.fn<HandleEmptyResultInput["showToast"]>(),
      showOutcome,
      storeTranscriptionFn:
        vi.fn<HandleEmptyResultInput["storeTranscriptionFn"]>(),
      refreshMember: vi.fn(),
    });

    expect(result).toEqual({ handled: false });
    expect(showOutcome).not.toHaveBeenCalled();
  });
});

describe("orderExternalPhaseWrite", () => {
  it("makes an older write's retry stale before the recording lands", async () => {
    // The recording phase does not go through `sendPhaseToPill`, so the
    // bookkeeper would not know a newer write had been sent. An idle whose first
    // attempt failed could then retry and store idle over the live recording,
    // which the heartbeat reads as settled and never repairs.
    const bookkeeper = createPhaseBookkeeper();
    const idle = bookkeeper.issue("idle");
    bookkeeper.markFailed(idle);
    expect(bookkeeper.isLatest(idle)).toBe(true);

    const write = vi.fn().mockResolvedValue(undefined);
    await orderExternalPhaseWrite(bookkeeper, "recording", write);

    expect(write).toHaveBeenCalledOnce();
    expect(bookkeeper.isLatest(idle)).toBe(false);
    expect(bookkeeper.getLastSent()).toBe("recording");
    // The newest write is the recording and it landed, so the heartbeat has
    // nothing to repair.
    expect(bookkeeper.getLastIssued()).toBe("recording");
    expect(bookkeeper.isSettled()).toBe(true);
    expect(bookkeeper.isInFlight()).toBe(false);
  });

  it("issues before the write so a write that never lands still orders", async () => {
    const bookkeeper = createPhaseBookkeeper();
    const idle = bookkeeper.issue("idle");
    // Acknowledged first, so the assertion below is about `markFailed` and not
    // about an answer that never existed.
    bookkeeper.markSent(idle, "idle");
    const retry = bookkeeper.issue("idle");
    let latestDuringWrite = false;
    await expect(
      orderExternalPhaseWrite(bookkeeper, "recording", async () => {
        latestDuringWrite = bookkeeper.isLatest(retry);
        throw new Error("set_phase failed");
      }),
    ).rejects.toThrow("set_phase failed");
    expect(latestDuringWrite).toBe(false);
    // A write that never landed is reported as failed, so its sequence does not
    // sit in the in-flight set for the life of the page.
    expect(bookkeeper.getLastSent()).toBeNull();
    expect(bookkeeper.isInFlight()).toBe(false);
  });
});

describe("createPhaseBookkeeper", () => {
  it("records each issued phase on success", () => {
    const bookkeeper = createPhaseBookkeeper();
    const first = bookkeeper.issue("loading");
    bookkeeper.markSent(first, "loading");
    expect(bookkeeper.getLastSent()).toBe("loading");
    const second = bookkeeper.issue("idle");
    bookkeeper.markSent(second, "idle");
    expect(bookkeeper.getLastSent()).toBe("idle");
  });

  it("ignores a stale completion that resolves after a newer phase", () => {
    const bookkeeper = createPhaseBookkeeper();
    const stale = bookkeeper.issue("loading");
    const latest = bookkeeper.issue("idle");
    bookkeeper.markSent(stale, "loading");
    expect(bookkeeper.getLastSent()).toBeNull();
    bookkeeper.markSent(latest, "idle");
    expect(bookkeeper.getLastSent()).toBe("idle");
  });

  it("reports a sequence stale once a newer phase is issued", () => {
    // A failed send retries only while its sequence is still the newest: a late
    // idle retry must not repaint a pill whose next stop already began.
    const bookkeeper = createPhaseBookkeeper();
    const first = bookkeeper.issue("loading");
    expect(bookkeeper.isLatest(first)).toBe(true);
    const second = bookkeeper.issue("idle");
    expect(bookkeeper.isLatest(first)).toBe(false);
    expect(bookkeeper.isLatest(second)).toBe(true);
  });

  it("tells the heartbeat an acknowledged idle is settled", () => {
    const bookkeeper = createPhaseBookkeeper();
    const idle = bookkeeper.issue("idle");
    expect(bookkeeper.isSettled()).toBe(false);
    bookkeeper.markSent(idle, "idle");
    expect(bookkeeper.isSettled()).toBe(true);
    expect(bookkeeper.isInFlight()).toBe(false);
  });

  it("tells the heartbeat an idle still on its way is pending", () => {
    // The heartbeat must not stack a second write behind one in flight, and must
    // not treat the silence as failure either.
    const bookkeeper = createPhaseBookkeeper();
    bookkeeper.issue("loading");
    bookkeeper.issue("idle");
    expect(bookkeeper.isInFlight()).toBe(true);
    expect(bookkeeper.isSettled()).toBe(false);
  });

  it("does not read a failed idle as settled, so the heartbeat repairs it", () => {
    const bookkeeper = createPhaseBookkeeper();
    const loading = bookkeeper.issue("loading");
    bookkeeper.markSent(loading, "loading");
    const idle = bookkeeper.issue("idle");
    // Both attempts failed: the pill is still on loading and the acknowledged
    // phase before this one says nothing about it.
    bookkeeper.markFailed(idle);
    expect(bookkeeper.isSettled()).toBe(false);
    expect(bookkeeper.isInFlight()).toBe(false);
    expect(bookkeeper.getLastSent()).toBeNull();
  });

  it("does not let a late acknowledgement of an older idle hide a failed one", () => {
    // The stop that dispatches loading without awaiting it can have its
    // acknowledgement arrive after the idle that followed. That acknowledgement
    // is ignored, as it must be, and the idle then fails: the pill stays on
    // loading, and the heartbeat has to see that.
    const bookkeeper = createPhaseBookkeeper();
    const earlierIdle = bookkeeper.issue("idle");
    bookkeeper.markSent(earlierIdle, "idle");
    const loading = bookkeeper.issue("loading");
    const idle = bookkeeper.issue("idle");
    bookkeeper.markSent(loading, "loading");
    bookkeeper.markFailed(idle);
    expect(bookkeeper.isSettled()).toBe(false);
    expect(bookkeeper.isInFlight()).toBe(false);
  });
});

describe("postProcessFinalizedTranscript", () => {
  beforeEach(() => {
    resetHistoryPersistQueue();
  });

  const buildInput = (
    options: {
      store?: boolean;
      storeResult?: boolean;
      storeRejects?: boolean;
      agent?: boolean;
      droppedChars?: number;
      postProcessMetadata?: PostProcessMetadata;
      editFailed?: boolean;
      warnings?: string[];
      deliveryWarnings?: string[];
    } = {},
  ) => {
    const order: string[] = [];
    const handleTranscript = vi.fn<
      PostTranscriptInput["strategy"]["handleTranscript"]
    >(() => {
      order.push("handleTranscript");
      return Promise.resolve({
        shouldContinue: false,
        transcript: "hello world",
        sanitizedTranscript: "hello world",
        postProcessMetadata: {
          ...options.postProcessMetadata,
          ...(options.droppedChars === undefined
            ? undefined
            : { fastStyleTruncatedChars: options.droppedChars }),
          ...(options.editFailed === true
            ? { postProcessEditFailed: true }
            : undefined),
        },
        postProcessWarnings: options.warnings ?? [],
        deliveryWarnings: options.deliveryWarnings ?? [],
        remoteStatus: null,
        remoteDeviceId: null,
      });
    });
    const storeTranscriptionFn = vi.fn<
      PostTranscriptInput["storeTranscriptionFn"]
    >(() => {
      order.push("store");
      if (options.storeRejects === true) {
        return Promise.reject(new Error("database is locked"));
      }
      return Promise.resolve({
        transcription:
          options.storeResult === false ? null : ({} as Transcription),
        wordCount: 0,
      });
    });
    const strategy: PostTranscriptInput["strategy"] = {
      handleTranscript,
      shouldStoreTranscript: () => options.store !== false,
    };
    const sendIdle = vi.fn(() => {
      order.push("idle");
      return Promise.resolve();
    });
    const refreshMember = vi.fn(() => {
      order.push("refresh");
    });
    const showToast = vi.fn(
      (_options: {
        message: string;
        toastType: "info" | "error";
        duration?: number;
        action?: string;
      }) => {
        order.push("toast");
        return Promise.resolve();
      },
    );
    const input: PostTranscriptInput = {
      audio: { samples: new Float32Array([0.1, 0.2]), sampleRate: 16000 },
      a11yInfo: null,
      appTarget: null,
      toneId: null,
      rawTranscript: "hello world",
      transcribeResult: {
        rawTranscript: "hello world",
        processedTranscript: "hello world",
        postProcessMetadata: {},
        metadata: {},
        warnings: [],
      },
      strategy,
      isAgentMode: options.agent === true,
      handleTranscriptTimeoutMs: 60_000,
      sendIdle,
      storeTranscriptionFn,
      refreshMember,
      showToast,
    };
    return {
      input,
      order,
      handleTranscript,
      sendIdle,
      storeTranscriptionFn,
      refreshMember,
      showToast,
    };
  };

  /**
   * Runs the pipeline the way the stop path does: the pipeline resolves with
   * persistence deferred, then the caller runs the persistence step.
   */
  const runPipeline = async (input: PostTranscriptInput) => {
    const result = await postProcessFinalizedTranscript(input);
    await result.persist?.();
    return result;
  };

  it("tells the user when fast styling dropped the end of a long dictation", async () => {
    // The warning used to be recorded on the row and nowhere else, so the user
    // received incomplete text with no notice during dictation at all.
    const { input, showToast } = buildInput({ droppedChars: 42 });

    await runPipeline(input);

    expect(showToast).toHaveBeenCalledTimes(1);
    const call = showToast.mock.calls[0]?.[0];
    expect(call?.toastType).toBe("info");
    // The row is stored here, so promising History is accurate.
    expect(call?.message).toContain("History");
  });

  it("does not promise History when the row is not stored", async () => {
    // Incognito mode skips storage, so the untruncated ending exists nowhere.
    // The same message would send the user looking for text that was never
    // written.
    const { input, showToast } = buildInput({ store: false, droppedChars: 42 });

    await runPipeline(input);

    expect(showToast).toHaveBeenCalledTimes(1);
    const call = showToast.mock.calls[0]?.[0];
    expect(call?.message).toContain("42");
    expect(call?.message).toContain("did not save them in History");
    expect(call?.message).not.toContain("ending is in History");
  });

  it("uses the actual store result when warning about History", async () => {
    const { input, storeTranscriptionFn, showToast } = buildInput({
      storeResult: false,
      droppedChars: 42,
    });

    await runPipeline(input);

    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Fast styling left the last 42 characters unstyled. The app did not save them in History.",
        toastType: "info",
      }),
    );
  });

  it("stays quiet when nothing was truncated", async () => {
    const { input, showToast } = buildInput();
    await runPipeline(input);
    expect(showToast).not.toHaveBeenCalled();
  });

  it("offers History only after a failed transcript was stored", async () => {
    const { input, order, showToast } = buildInput({
      postProcessMetadata: {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });

    await runPipeline(input);

    expect(order).toEqual([
      "handleTranscript",
      "idle",
      "store",
      "toast",
      "refresh",
    ]);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Styling failed because the provider reported a quota or billing issue. The raw transcript is saved in History.",
        toastType: "error",
        duration: 8_000,
        action: "open_transcriptions",
      }),
    );
  });

  it("preserves the History action when failure and truncation feedback are combined", async () => {
    const { input, showToast } = buildInput({
      droppedChars: 42,
      postProcessMetadata: {
        postProcessFailed: true,
        postProcessFallback: false,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
    });

    await runPipeline(input);

    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Styling failed because the provider request or usage limit was reached. The raw transcript is saved in History. Fast styling left the last 42 characters of that dictation unstyled. The unstyled ending is in History.",
        toastType: "error",
        duration: 8_000,
        action: "open_transcriptions",
      }),
    );
  });

  it("does not claim or open History when a failed transcript was not stored", async () => {
    const { input, showToast } = buildInput({
      storeResult: false,
      postProcessMetadata: {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
    });

    await runPipeline(input);

    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Styling failed because the provider request or usage limit was reached. The app did not insert the transcript or save it in History.",
        toastType: "error",
        action: undefined,
      }),
    );
  });

  it("still surfaces the not-saved feedback when the history write rejects", async () => {
    // A rejected History write used to reject the whole deferred persist step,
    // which the caller only logged: the transcript was not inserted, not
    // saved, and the user got no message at all. The write failure is caught
    // like the concurrent path catches its own, so the member refresh and the
    // not-saved feedback still run.
    const { input, order, refreshMember, showToast } = buildInput({
      storeRejects: true,
      postProcessMetadata: {
        postProcessFailed: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
    });

    await expect(runPipeline(input)).resolves.toBeDefined();

    expect(order).toEqual([
      "handleTranscript",
      "idle",
      "store",
      "toast",
      "refresh",
    ]);
    expect(refreshMember).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Styling failed because the provider request or usage limit was reached. The app did not insert the transcript or save it in History.",
        toastType: "error",
        action: undefined,
      }),
    );
  });

  it("shows a delivery warning even when History is missed", async () => {
    const { input, showToast } = buildInput({
      storeRejects: true,
      warnings: [
        "Some dictated text did not reach the focused field because the paste was blocked.",
      ],
      deliveryWarnings: [
        "Some dictated text did not reach the focused field because the paste was blocked.",
      ],
    });

    await expect(runPipeline(input)).resolves.toBeDefined();

    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Some dictated text did not reach the focused field because the paste was blocked.",
        toastType: "error",
      }),
    );
  });

  it("does not raise an error toast for a post-process notice", async () => {
    const { input, showToast, storeTranscriptionFn } = buildInput({
      warnings: ["Fast local style applied instead of the LLM post-processor."],
    });

    await runPipeline(input);

    // The notice belongs on the History row. An error toast would tell the
    // person their words went missing when the field received every one.
    const messages = showToast.mock.calls
      .map(([options]) => options.message)
      .join(" ");
    expect(messages).not.toContain("Fast local style applied instead");
    expect(asStoreCall(storeTranscriptionFn)?.warnings).toContain(
      "Fast local style applied instead of the LLM post-processor.",
    );
  });

  it("shows the delivery warning before the History write settles", async () => {
    const storeSettled = deferred<void>();
    let writeSettled = false;
    const { input, order, showToast, storeTranscriptionFn } = buildInput({
      deliveryWarnings: [
        "Some dictated text did not reach the focused field because the paste was blocked.",
      ],
    });
    storeTranscriptionFn.mockImplementationOnce(() => {
      order.push("store");
      return storeSettled.promise.then(() => {
        writeSettled = true;
        return { transcription: {} as Transcription, wordCount: 0 };
      });
    });

    const stopping = runPipeline(input);

    await vi.waitFor(() => {
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            "Some dictated text did not reach the focused field because the paste was blocked.",
          toastType: "error",
        }),
      );
    });
    // The write is still open, so the warning did not wait for it.
    expect(writeSettled).toBe(false);
    storeSettled.resolve();
    await expect(stopping).resolves.toBeDefined();
  });

  it("offers settings when local styling handled a provider failure", async () => {
    const { input, showToast } = buildInput({
      postProcessMetadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });

    await runPipeline(input);

    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Online styling failed because the provider reported a quota or billing issue. Your local style was applied instead.",
        toastType: "info",
        action: "open_post_processing_settings",
      }),
    );
  });

  it("keeps local-fallback and truncation feedback in one actionable toast", async () => {
    const { input, showToast } = buildInput({
      droppedChars: 42,
      postProcessMetadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });

    await runPipeline(input);

    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith({
      message:
        "Online styling failed because the provider reported a quota or billing issue. Your local style was applied instead. Fast styling left the last 42 characters of that dictation unstyled. The unstyled ending is in History.",
      toastType: "info",
      duration: 8_000,
      action: "open_post_processing_settings",
    });
  });

  it("keeps a failed edit and truncation feedback in one toast", async () => {
    const { input, showToast } = buildInput({
      droppedChars: 42,
      editFailed: true,
    });

    await runPipeline(input);

    // The pill shows one toast at a time: shown back to back, the truncation
    // report replaced the edit failure mid-read and the user only ever saw
    // one of the two outcomes.
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith({
      message:
        "Styling was discarded because not all requested edits could be applied. The complete raw transcript is saved in History. Fast styling left the last 42 characters of that dictation unstyled. The unstyled ending is in History.",
      toastType: "error",
      duration: 8_000,
      action: "open_transcriptions",
    });
  });

  it("keeps the History action when a failed edit combines with a fallback outcome", async () => {
    const { input, showToast } = buildInput({
      editFailed: true,
      postProcessMetadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });

    await runPipeline(input);

    expect(showToast).toHaveBeenCalledTimes(1);
    const call = asToastCall(showToast);
    expect(call?.message).toContain(
      "Styling was discarded because not all requested edits could be applied.",
    );
    expect(call?.message).toContain(
      "Online styling failed because the provider reported a quota or billing issue. Your local style was applied instead.",
    );
    expect(call?.toastType).toBe("error");
    // One action per toast: a partial edit batch blocked insertion, so
    // recovering the words from History outranks the settings shortcut.
    expect(call?.action).toBe("open_transcriptions");
  });

  it("tells the user the raw transcript is in History once the row is stored", async () => {
    const { input, showToast, storeTranscriptionFn } = buildInput({
      editFailed: true,
    });

    await runPipeline(input);

    // The toast waits for the store call, so its promise is backed by a row.
    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
    const call = asToastCall(showToast);
    expect(call?.toastType).toBe("error");
    expect(call?.message).toContain("saved in History");
    expect(call?.action).toBe("open_transcriptions");
  });

  it("does not promise History when the store returns no row", async () => {
    // Persistence is allowed and the store path runs, but the write itself
    // came back empty, so the saved-in-History wording would point the user
    // at a row that does not exist.
    const { input, showToast, storeTranscriptionFn } = buildInput({
      editFailed: true,
      storeResult: false,
    });

    await runPipeline(input);

    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
    const call = asToastCall(showToast);
    expect(call?.message).not.toContain("saved in History");
    expect(call?.action).toBeUndefined();
  });

  it("does not promise History for a failed edit when nothing is stored", async () => {
    // Incognito mode skips storage entirely, so the raw transcript exists
    // nowhere and the open-History action is dropped with the row.
    const { input, showToast, storeTranscriptionFn } = buildInput({
      editFailed: true,
      store: false,
    });

    await runPipeline(input);

    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledTimes(1);
    const call = asToastCall(showToast);
    expect(call?.message).not.toContain("saved in History");
    expect(call?.action).toBeUndefined();
  });

  it("resolves with persistence deferred until after the pill goes idle", async () => {
    const { input, order, handleTranscript, storeTranscriptionFn } =
      buildInput();
    const result = await postProcessFinalizedTranscript(input);

    // The stop path releases its gate here: the pill shows idle and storage
    // has not begun.
    expect(result.shouldContinue).toBe(false);
    expect(typeof result.persist).toBe("function");
    expect(handleTranscript).toHaveBeenCalledTimes(1);
    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(order).toEqual(["handleTranscript", "idle"]);

    await result.persist?.();
    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["handleTranscript", "idle", "store", "refresh"]);
  });

  it("does not hold the pipeline on a slow store", async () => {
    // The race both reviewers flagged: storage kept the stop gate closed
    // after the pill went idle, so dictation starts clicked during a slow
    // save were dropped. The pipeline must resolve while the write is still
    // in flight, leaving persistence to run after the gate opens.
    const { input, order, storeTranscriptionFn, refreshMember } = buildInput();
    let releaseStore: (() => void) | undefined;
    storeTranscriptionFn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          order.push("store");
          releaseStore = () =>
            resolve({ transcription: {} as Transcription, wordCount: 0 });
        }),
    );

    const result = await postProcessFinalizedTranscript(input);
    const persisting = result.persist?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
    expect(refreshMember).not.toHaveBeenCalled();

    releaseStore?.();
    await persisting;
    expect(order).toEqual(["handleTranscript", "idle", "store", "refresh"]);
  });

  it("does not store a transcript the review already persisted", async () => {
    // The review callback wrote the row, so storing here would be a second
    // transcription of the same utterance.
    const { input, storeTranscriptionFn } = buildInput();
    input.strategy = {
      ...input.strategy,
      handleTranscript: vi.fn(() =>
        Promise.resolve({
          shouldContinue: false,
          transcript: "hello world",
          sanitizedTranscript: "hello world",
          postProcessMetadata: {},
          postProcessWarnings: [],
          deliveryWarnings: [],
          remoteStatus: null,
          remoteDeviceId: null,
          historyOwner: "review" as const,
        }),
      ),
    };

    await runPipeline(input);

    expect(storeTranscriptionFn).not.toHaveBeenCalled();
  });

  it("does not store a transcript the review left on the pill to retry from", async () => {
    // The failure toast told the user the transcript is still on the pill to
    // retry from. Storing it here anyway would contradict that and leave the
    // retry writing a duplicate row.
    const { input, storeTranscriptionFn } = buildInput();
    input.strategy = {
      ...input.strategy,
      handleTranscript: vi.fn(() =>
        Promise.resolve({
          shouldContinue: false,
          transcript: "hello world",
          sanitizedTranscript: "hello world",
          postProcessMetadata: {},
          postProcessWarnings: [],
          deliveryWarnings: [],
          remoteStatus: null,
          remoteDeviceId: null,
          historyOwner: "pill" as const,
        }),
      ),
    };

    await runPipeline(input);

    expect(storeTranscriptionFn).not.toHaveBeenCalled();
  });

  it("stores a transcript the strategy left unowned", async () => {
    // The no-review path: nothing was written, so this is the only write.
    const { input, storeTranscriptionFn } = buildInput();
    input.strategy = {
      ...input.strategy,
      handleTranscript: vi.fn(() =>
        Promise.resolve({
          shouldContinue: false,
          transcript: "hello world",
          sanitizedTranscript: "hello world",
          postProcessMetadata: {},
          postProcessWarnings: [],
          deliveryWarnings: [],
          remoteStatus: null,
          remoteDeviceId: null,
          historyOwner: "stop-path" as const,
        }),
      ),
    };

    await runPipeline(input);

    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
  });

  it("schedules live recovery only after the durable row is stored", async () => {
    scheduleAutomaticPostProcessEditRetryMock.mockClear();
    const { input, storeTranscriptionFn } = buildInput();
    input.languageCode = "fr";
    const stored: Transcription = {
      id: "live-partial",
      transcript: "hello world",
      createdAt: "2026-10-06T00:00:00.000Z",
      createdByUserId: "user-1",
      isDeleted: false,
      audio: { filePath: "/tmp/live-partial.wav", durationMs: 1000 },
      postProcessEditFailed: true,
      postProcessEditFailureCount: 3,
      postProcessEditAutoRetryUsed: null,
    };
    storeTranscriptionFn.mockResolvedValueOnce({
      transcription: stored,
      wordCount: 2,
    });

    await runPipeline(input);

    expect(storeTranscriptionFn).toHaveBeenCalledTimes(1);
    expect(scheduleAutomaticPostProcessEditRetryMock).toHaveBeenCalledWith({
      transcription: stored,
      toneId: null,
      languageCode: "fr",
    });
  });

  it("awaits the strategy's concurrent write instead of storing again", async () => {
    // The strategy persisted during delivery. The stop path resolves with
    // persistence deferred, and its persist step must settle that write
    // instead of storing a second row.
    const { input, order, storeTranscriptionFn } = buildInput();
    let resolvePersistence:
      ((value: { transcription: null; wordCount: number }) => void) | undefined;
    const pendingPersistence = new Promise<{
      transcription: null;
      wordCount: number;
    }>((resolve) => {
      resolvePersistence = resolve;
    });
    input.strategy = {
      ...input.strategy,
      handleTranscript: vi.fn(() => {
        order.push("handleTranscript");
        return Promise.resolve({
          shouldContinue: false,
          transcript: "hello world",
          sanitizedTranscript: "hello world",
          postProcessMetadata: {},
          postProcessWarnings: [],
          deliveryWarnings: [],
          remoteStatus: null,
          remoteDeviceId: null,
          historyOwner: "concurrent" as const,
          pendingPersistence,
        });
      }),
    };

    const result = await postProcessFinalizedTranscript(input);
    expect(order).toEqual(["handleTranscript", "idle"]);

    let persisted = false;
    const persisting = result.persist?.().then(() => {
      persisted = true;
    });
    // The persist step reaches the pending write but must not settle before
    // the concurrent write does, and it never stores a second row.
    await Promise.resolve();
    expect(persisted).toBe(false);
    expect(storeTranscriptionFn).not.toHaveBeenCalled();

    resolvePersistence?.({ transcription: null, wordCount: 2 });
    await persisting;

    expect(persisted).toBe(true);
    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(order).toEqual(["handleTranscript", "idle", "refresh"]);
  });

  it("promises History for a truncated dictation persisted concurrently", async () => {
    // The concurrent owner is not `willStore`, but the row is written; the
    // truncation toast must use the stored wording, not the incognito one.
    const { input, showToast } = buildInput({ droppedChars: 42 });
    input.strategy = {
      ...input.strategy,
      handleTranscript: vi.fn(() =>
        Promise.resolve({
          shouldContinue: false,
          transcript: "hello world",
          sanitizedTranscript: "hello world",
          postProcessMetadata: { fastStyleTruncatedChars: 42 },
          postProcessWarnings: [],
          deliveryWarnings: [],
          remoteStatus: null,
          remoteDeviceId: null,
          historyOwner: "concurrent" as const,
          pendingPersistence: Promise.resolve({
            transcription: null,
            wordCount: 2,
          }),
        }),
      ),
    };

    await runPipeline(input);

    const call = asToastCall(showToast);
    expect(call.message).toContain("History");
  });

  it("defers History until simulated typing settles after the handler timeout", async () => {
    vi.useFakeTimers();
    try {
      const {
        input,
        handleTranscript,
        storeTranscriptionFn,
        sendIdle,
        refreshMember,
        showToast,
      } = buildInput();
      const eventualResult = deferred<HandleTranscriptResult>();
      handleTranscript.mockImplementationOnce((params) => {
        params.onSimulatedTypingStart?.();
        return eventualResult.promise;
      });
      input.handleTranscriptTimeoutMs = 50;

      let incognitoEnabled = false;
      storeTranscriptionFn.mockImplementation(() =>
        Promise.resolve({
          transcription: incognitoEnabled ? null : ({} as Transcription),
          wordCount: 2,
        }),
      );

      const stopping = postProcessFinalizedTranscript(input);
      await vi.advanceTimersByTimeAsync(50);
      const response = await stopping;

      expect(response.shouldContinue).toBe(false);
      expect(storeTranscriptionFn).not.toHaveBeenCalled();
      expect(refreshMember).not.toHaveBeenCalled();

      // The user can switch to Incognito while typing continues; the serial
      // store must consult that live preference only after delivery settles.
      incognitoEnabled = true;
      let persisted = false;
      const persistence = response.persist?.().then(() => {
        persisted = true;
      });
      await Promise.resolve();
      expect(persisted).toBe(false);
      expect(storeTranscriptionFn).not.toHaveBeenCalled();

      eventualResult.resolve({
        shouldContinue: false,
        transcript: "hello world",
        sanitizedTranscript: "hello world",
        postProcessMetadata: {},
        postProcessWarnings: [],
        deliveryWarnings: [],
        remoteStatus: null,
        remoteDeviceId: null,
        historyOwner: "stop-path",
      });
      await persistence;

      expect(persisted).toBe(true);
      expect(storeTranscriptionFn).toHaveBeenCalledOnce();
      expect(asStoreCall(storeTranscriptionFn)).toMatchObject({
        transcript: "hello world",
      });
      expect(refreshMember).toHaveBeenCalledOnce();
      expect(sendIdle).not.toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles on the typing, not on the acknowledgement of the cancel", async () => {
    // `cancel_typing` only sets a latch and returns. Treating its return as the
    // end of the typing would give the take's delivery slot back while
    // `simulate_type` is still running, and the next take's insertion is then
    // refused as "already in progress".
    vi.useFakeTimers();
    try {
      const { input, handleTranscript } = buildInput();
      const eventualResult = deferred<HandleTranscriptResult>();
      handleTranscript.mockImplementationOnce((params) => {
        params.onSimulatedTypingStart?.();
        return eventualResult.promise;
      });
      input.handleTranscriptTimeoutMs = 50;

      const stopping = postProcessFinalizedTranscript(input);
      await vi.advanceTimersByTimeAsync(50);
      const response = await stopping;

      let settled = false;
      const observed = response.settles?.then(() => {
        settled = true;
      });

      // The cancel was sent and answered during the wait above; the handling it
      // was asked to stop has not finished, so the slot is still held.
      await vi.advanceTimersByTimeAsync(10);
      expect(settled).toBe(false);

      eventualResult.resolve({
        shouldContinue: false,
        transcript: "hello world",
        sanitizedTranscript: "hello world",
        postProcessMetadata: {},
        postProcessWarnings: [],
        deliveryWarnings: [],
        remoteStatus: null,
        remoteDeviceId: null,
        historyOwner: "stop-path",
      });
      await observed;

      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a handler timeout fatal when simulated typing has not started", async () => {
    vi.useFakeTimers();
    try {
      const { input, handleTranscript, storeTranscriptionFn } = buildInput();
      const eventualResult = deferred<HandleTranscriptResult>();
      handleTranscript.mockReturnValueOnce(eventualResult.promise);
      input.handleTranscriptTimeoutMs = 25;

      const stopping = postProcessFinalizedTranscript(input);
      const timeout = expect(stopping).rejects.toThrow(
        "Transcript post-processing timed out after 25ms",
      );
      await vi.advanceTimersByTimeAsync(25);
      await timeout;
      expect(storeTranscriptionFn).not.toHaveBeenCalled();
      eventualResult.resolve({
        shouldContinue: false,
        transcript: "hello world",
        sanitizedTranscript: "hello world",
        postProcessMetadata: {},
        postProcessWarnings: [],
        deliveryWarnings: [],
        remoteStatus: null,
        remoteDeviceId: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates a post-processing failure without sending idle or persisting", async () => {
    const {
      input,
      handleTranscript,
      sendIdle,
      storeTranscriptionFn,
      refreshMember,
    } = buildInput();
    const failure = new Error("post-processing failed");
    handleTranscript.mockRejectedValueOnce(failure);

    await expect(postProcessFinalizedTranscript(input)).rejects.toThrow(
      failure,
    );
    expect(sendIdle).not.toHaveBeenCalled();
    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(refreshMember).not.toHaveBeenCalled();
  });

  it("still sends idle when the strategy skips history storage", async () => {
    const { input, order, storeTranscriptionFn } = buildInput({
      store: false,
    });
    await runPipeline(input);
    expect(storeTranscriptionFn).not.toHaveBeenCalled();
    expect(order).toEqual(["handleTranscript", "idle", "refresh"]);
  });

  it("sends idle up front in agent mode without skipping the post-routing idle", async () => {
    const { input, order } = buildInput({ agent: true });
    await runPipeline(input);
    expect(order).toEqual([
      "idle",
      "handleTranscript",
      "idle",
      "store",
      "refresh",
    ]);
  });
});

describe("consumeVoiceTake", () => {
  it("returns the wake values and clears them from the refs", () => {
    const origin = { current: true };
    const keepFromSample = { current: 4_800 };
    const cue = { current: "start" as "start" | "stop" | null };
    expect(consumeVoiceTake({ origin, keepFromSample }, cue)).toEqual({
      activated: true,
      keepFromSample: 4_800,
      cue: "start",
    });
    expect(origin.current).toBe(false);
    expect(keepFromSample.current).toBeNull();
    expect(cue.current).toBeNull();
  });

  it("reports a manual take with no wake values", () => {
    const origin = { current: false };
    const keepFromSample = { current: null };
    const cue = { current: null };
    expect(consumeVoiceTake({ origin, keepFromSample }, cue)).toEqual({
      activated: false,
      keepFromSample: undefined,
      cue: null,
    });
  });
});

describe("releaseCancelledWake", () => {
  const refsFor = (generation: number) => ({
    generation: { current: generation },
    origin: { current: true },
    keepFromSample: { current: 4_800 },
  });

  it("clears and declines the attempt that set the refs", () => {
    const refs = refsFor(3);
    const cue = { current: "start" as "start" | "stop" | null };
    const decline = vi.fn();

    releaseCancelledWake(refs, cue, 3, decline);

    expect(refs.origin.current).toBe(false);
    expect(refs.keepFromSample.current).toBeNull();
    expect(cue.current).toBeNull();
    expect(decline).toHaveBeenCalledTimes(1);
  });

  it("leaves a newer wake's refs and worker wake alone", () => {
    const refs = refsFor(4);
    const cue = { current: "start" as "start" | "stop" | null };
    const decline = vi.fn();

    releaseCancelledWake(refs, cue, 3, decline);

    expect(refs.origin.current).toBe(true);
    expect(refs.keepFromSample.current).toBe(4_800);
    expect(cue.current).toBe("start");
    expect(decline).not.toHaveBeenCalled();
  });
});

describe("releaseWakeOnAbort", () => {
  it("declines the wake and clears the ref when the take owns it", () => {
    const take = { current: true };
    const decline = vi.fn();
    releaseWakeOnAbort(take, decline);
    expect(decline).toHaveBeenCalledTimes(1);
    expect(take.current).toBe(false);
  });

  it("leaves a manual take alone", () => {
    const take = { current: false };
    const decline = vi.fn();
    releaseWakeOnAbort(take, decline);
    expect(decline).not.toHaveBeenCalled();
    expect(take.current).toBe(false);
  });
});

describe("endVoiceTake", () => {
  const stop = (accepted: boolean) => ({ kind: "stop", cue: "stop", accepted });
  const setup = () => ({
    cue: { current: null as "start" | "stop" | null },
    refs: {
      origin: { current: true },
      takeActivated: { current: true },
      keepFromSample: { current: null },
      stopCommand: { current: false },
      stopSealed: { current: false },
      generation: { current: 0 },
    },
  });
  const noController = { current: null };

  it("marks the take when the stop phrase was accepted", () => {
    const { cue, refs } = setup();
    endVoiceTake(stop(true), cue, noController, refs);
    expect(refs.stopCommand.current).toBe(true);
    expect(cue.current).toBe("stop");
  });

  it("keeps the mark when a retire halt follows an accepted stop", () => {
    const { cue, refs } = setup();
    endVoiceTake(stop(true), cue, noController, refs);
    endVoiceTake(stop(false), cue, noController, refs);
    expect(refs.stopCommand.current).toBe(true);
  });

  it("records whether native capture sealed the accepted stop phrase", () => {
    const known = setup();
    endVoiceTake(
      { kind: "stop", cue: "stop", accepted: true, phraseStartSample: 8_000 },
      known.cue,
      noController,
      known.refs,
    );
    expect(known.refs.stopSealed.current).toBe(true);

    // A rebuilt sink sends u64::MAX, so the capture kept the phrase and the
    // text fallback still has to remove it.
    const kept = setup();
    endVoiceTake(
      {
        kind: "stop",
        cue: "stop",
        accepted: true,
        phraseStartSample: 18_446_744_073_709_552_000,
      },
      kept.cue,
      noController,
      kept.refs,
    );
    expect(kept.refs.stopSealed.current).toBe(false);
  });

  it("does not mark the take for a halt alone", () => {
    const { cue, refs } = setup();
    endVoiceTake(stop(false), cue, noController, refs);
    expect(refs.stopCommand.current).toBe(false);
  });

  it("leaves a manual take and its cue alone when a halt arrives", () => {
    const { cue, refs } = setup();
    refs.origin.current = false;
    refs.takeActivated.current = false;
    const toggle = vi.fn();
    endVoiceTake(
      stop(false),
      cue,
      { current: { isActive: true, isStopping: false, toggle } },
      refs,
    );
    expect(toggle).not.toHaveBeenCalled();
    expect(cue.current).toBeNull();
  });

  it("cancels a voice start that is still waiting for the pill", () => {
    // `beginVoiceTake` sets origin before the controller resolves its start.
    // A halt in that window must reach the controller, or the pending start
    // opens a recording after the worker that hears the stop phrase is gone.
    const { cue, refs } = setup();
    refs.takeActivated.current = false;
    const toggle = vi.fn();
    endVoiceTake(
      stop(false),
      cue,
      { current: { isActive: true, isStopping: false, toggle } },
      refs,
    );
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(cue.current).toBeNull();
  });

  it("ends a voice take when the halt reaches it", () => {
    // Rust only declines to emit a stop when the retired worker does not own
    // the take, and that is never a voice take: ownership survives every
    // dictating state. So a halt that arrives for a voice take must reach the
    // controller, or the recording and its listening indicator never end.
    const { cue, refs } = setup();
    const controller = {
      current: {
        isActive: true,
        isStopping: false,
        toggle: vi.fn(() => {
          // The controller goes idle once the take's stop runs.
          controller.current.isActive = false;
          return 0;
        }),
      },
    };
    endVoiceTake(stop(false), cue, controller, refs);
    expect(controller.current.toggle).toHaveBeenCalledTimes(1);
    // The take's own stop path drops ownership, so a second halt cannot cut
    // whatever records next.
    expect(claimVoiceTakeForStop(refs.takeActivated)).toBe(true);
    endVoiceTake(stop(false), cue, controller, refs);
    expect(controller.current.toggle).toHaveBeenCalledTimes(1);
  });

  it("drops the voice ownership when the take stops", () => {
    const ref = { current: true };
    expect(claimVoiceTakeForStop(ref)).toBe(true);
    expect(ref.current).toBe(false);
    // A second stop for the same take finds nothing to cut.
    expect(claimVoiceTakeForStop(ref)).toBe(false);
  });
});
