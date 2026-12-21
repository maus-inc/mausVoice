import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transcription } from "@maus-inc/types";
import type { IntlShape } from "react-intl";
import { INITIAL_APP_STATE } from "../state/app.state";
import {
  INITIAL_TRANSCRIPTIONS_STATE,
  RETRANSCRIPTION_SUCCESS_VISIBLE_MS,
} from "../state/transcriptions.state";
import type { PostProcessMetadata } from "./transcribe.actions";
import { createDefaultPreferences } from "./user.actions";
import { POST_PROCESS_ERROR_CATEGORY } from "./post-process-error-category";
import { getAppState, produceAppState, setAppState } from "../store";
import {
  beginLocalDataClear,
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../utils/local-data-write-gate";
import { sampleTranscription } from "../test/helpers/transcription-fixture";
import { KEYBOARD_LAYOUT_LANGUAGE } from "../utils/language.utils";

const {
  loadTranscriptionAudio,
  importAudioFile: importAudioFileMock,
  listTranscriptions,
  updateTranscription,
  storeTranscription: storeTranscriptionMock,
  transcribeAudio,
  postProcessTranscript,
  storeTranscription,
  generateText,
  showSnackbar,
  showErrorSnackbar,
  showPersistentToast,
  showCompletionToast,
  dismissToast,
} = vi.hoisted(() => ({
  loadTranscriptionAudio: vi.fn(),
  importAudioFile: vi.fn(),
  listTranscriptions: vi.fn(),
  updateTranscription: vi.fn(),
  transcribeAudio: vi.fn(),
  postProcessTranscript: vi.fn(),
  storeTranscription: vi.fn(),
  generateText: vi.fn(),
  showSnackbar: vi.fn(),
  showErrorSnackbar: vi.fn(),
  showPersistentToast: vi.fn(() => Promise.resolve()),
  showCompletionToast: vi.fn(() => Promise.resolve()),
  dismissToast: vi.fn(() => Promise.resolve()),
}));

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});

vi.mock("../repos", () => ({
  getTranscriptionRepo: () => ({
    loadTranscriptionAudio,
    importAudioFile: importAudioFileMock,
    listTranscriptions,
    updateTranscription,
  }),
  // Only the unparseable-response test below reaches the real post-processing
  // step, and it does so to produce genuine metadata for a provider answer.
  getGenerateTextRepo: () => ({
    repo: { generateText, streamChat: vi.fn() },
    apiKeyId: "test-key",
    provider: "test-provider",
    warnings: [],
  }),
}));

vi.mock("./transcribe.actions", () => ({
  transcribeAudio,
  postProcessTranscript,
  storeTranscription: storeTranscriptionMock,
}));

vi.mock("./app.actions", () => ({
  showSnackbar,
  showErrorSnackbar,
}));

// Only the unparseable-response test below builds a real post-processing
// request, and an empty app state carries no tone for it to resolve. Every
// other test here uses the mocked post-processing step.
// Partial, not wholesale: `fast-style.utils` reads the tone id constants at
// module load, so replacing the module outright left them undefined. Only the
// two lookups this file needs to control are stubbed.
vi.mock("../utils/tone.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/tone.utils")>()),
  getToneById: () => null,
  getToneConfig: () => ({ name: "Default", prompt: "" }),
}));

vi.mock("./toast.actions", async () => ({
  runToast: (await import("../../test/helpers/toast-mock")).runToastMock,
  showPersistentToast,
  showCompletionToast,
  dismissToast,
  getToastActionLabel: (action: string) => {
    switch (action) {
      case "open_post_processing_settings":
        return "Fix";
      case "open_transcriptions":
        return "Open history";
      default:
        return action;
    }
  },
  showToast: vi.fn(() => Promise.resolve()),
}));

const { intlFormatMessage } = vi.hoisted(() => ({
  /** Every descriptor the code under test asked the intl layer to format. */
  intlFormatMessage: vi.fn(),
}));

// The intl module is wrapped, never stubbed. `getIntl` short-circuits a
// descriptor with no `id` to its `defaultMessage` and only then delegates, so
// the string a formatted descriptor returns is the same string the source
// hardcodes. Output alone cannot tell a routed message from a copied one; the
// wrapper records the descriptors that were asked for and hands each one to
// the real formatter, so the copy on screen still travels the production path
// and a message that never reaches the intl layer cannot pass.
vi.mock("../i18n/intl", async () => {
  const actual =
    await vi.importActual<typeof import("../i18n/intl")>("../i18n/intl");
  return {
    ...actual,
    getIntl: (...args: Parameters<typeof actual.getIntl>) => {
      const intl = actual.getIntl(...args);
      const realFormatMessage = intl.formatMessage;
      return {
        ...intl,
        formatMessage: (...format: Parameters<IntlShape["formatMessage"]>) => {
          intlFormatMessage(format[0]);
          return realFormatMessage(...format);
        },
      };
    },
  };
});

const {
  importAudioFile,
  importAudioFile: runImportAudioFile,
  isUnstyledPostProcess,
  resolveRetranscribedBaseline,
  resolveRetranscribedText,
  resumeAllInterruptedPostProcessEditRetries,
  resumeInterruptedPostProcessEditRetries,
  retranscribeTranscription,
  retranscribeTranscriptionWithRecovery,
  openRetranscribeDialog,
} = await import("./transcriptions.actions");
const { POST_PROCESS_TRUNCATED_WARNING } =
  await import("../utils/prompt.utils");

/** A run that never settles, so it stays in flight for the whole test. */
const neverSettles = () => new Promise<never>(() => undefined);

/** Start a run whose rejection is irrelevant to the assertion under test. */
const startIgnoredRun = (transcriptionId: string): void => {
  retranscribeTranscription({ transcriptionId }).catch(() => undefined);
};

/**
 * Pin the jitter source to its maximum, which is one tick under the first cap.
 * The recovery pass draws its delay from the platform crypto generator rather
 * than `Math.random`, so this spy is what makes the wait deterministic.
 */
const pinJitterToMaximum = () =>
  vi
    .spyOn(globalThis.crypto, "getRandomValues")
    .mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      if (array instanceof Uint32Array) {
        array[0] = 0xffffffff;
      }
      return array;
    });

const seedTranscription = (id: string) => {
  produceAppState((draft) => {
    draft.transcriptionById[id] = sampleTranscription(id);
    draft.transcriptions.transcriptionIds = [
      id,
      ...draft.transcriptions.transcriptionIds.filter(
        (existing) => existing !== id,
      ),
    ];
  });
};

const mockSuccessfulPipeline = () => {
  loadTranscriptionAudio.mockResolvedValue({
    samples: [0, 1],
    sampleRate: 16000,
  });
  transcribeAudio.mockResolvedValue({
    rawTranscript: "hello",
    sanitizedTranscript: "hello",
    warnings: [],
    metadata: {},
  });
  postProcessTranscript.mockResolvedValue({
    transcript: "Hello there",
    warnings: [],
    metadata: {},
  });
  updateTranscription.mockImplementation((transcription: Transcription) =>
    Promise.resolve(transcription),
  );
  // vi.clearAllMocks() strips implementations, so these must be restored or
  // the toast helpers return undefined and their .then() chains reject.
  showPersistentToast.mockResolvedValue();
  showCompletionToast.mockResolvedValue();
  dismissToast.mockResolvedValue();
};

const resetState = () => setAppState(structuredClone(INITIAL_APP_STATE), true);

/**
 * Localized sentences the feedback module produces for the shared outcomes.
 * Hoisted so every assertion quotes one source instead of retyping copy; a
 * rewording then updates the constant alone.
 */
const ONLINE_QUOTA_FALLBACK_COPY =
  "Online styling failed because the provider reported a quota or billing issue. Your local style was applied instead.";
const PROVIDER_LIMIT_SAVED_COPY =
  "Styling failed because the provider request or usage limit was reached. The raw transcript is saved in History.";
const PROVIDER_LIMIT_SESSION_COPY =
  "Styling failed because the provider request or usage limit was reached. The raw transcript is available in this session, but was not saved in History.";
const PROVIDER_LIMIT_UNSAVED_COPY =
  "Styling failed because the provider request or usage limit was reached. The transcript could not be saved in History.";
const UNUSABLE_IMPORT_UNSAVED_COPY =
  "The online styling reply was unusable, and the transcript could not be saved in History.";
const FAST_STYLE_AUDIO_TAIL_COPY =
  "Fast styling left the last 42 characters of the audio unstyled. The unstyled ending is in History.";
const FAST_STYLE_NO_HISTORY_COPY =
  "Fast styling left the last 42 characters unstyled. The app did not save them in History.";

describe("retranscribeTranscription feedback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    resetState();
    mockSuccessfulPipeline();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    resetState();
  });

  it("marks a row in-flight, then success, then clears the check", async () => {
    seedTranscription("a");

    const done = retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });
    expect(getAppState().transcriptions.retranscribingIds).toEqual(["a"]);
    expect(showSnackbar).toHaveBeenCalledWith("Retranscribing audio clip", {
      duration: 2 * 60 * 1000,
    });
    expect(showPersistentToast).toHaveBeenCalledWith(
      "Retranscribing audio clip",
      2 * 60 * 1000,
    );

    await done;

    expect(getAppState().transcriptions.retranscribingIds).toEqual([]);
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "a",
    ]);
    expect(showSnackbar).toHaveBeenCalledWith("Retranscription complete", {
      mode: "success",
    });
    expect(showCompletionToast).toHaveBeenCalledWith(
      "Retranscription complete",
    );

    await vi.advanceTimersByTimeAsync(RETRANSCRIPTION_SUCCESS_VISIBLE_MS);
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
  });

  it("combines local-fallback and fast-style truncation feedback", async () => {
    seedTranscription("truncated-fast-style");
    postProcessTranscript.mockResolvedValueOnce({
      transcript: "Fast-styled transcript",
      warnings: [],
      metadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
        fastStyleTruncatedChars: 42,
      },
    });

    await retranscribeTranscription({
      transcriptionId: "truncated-fast-style",
    });

    const message = `${ONLINE_QUOTA_FALLBACK_COPY} ${FAST_STYLE_AUDIO_TAIL_COPY}`;
    expect(showSnackbar).toHaveBeenCalledWith(
      message,
      expect.objectContaining({
        mode: "info",
        action: expect.objectContaining({ label: "Fix" }),
      }),
    );
    expect(showCompletionToast).toHaveBeenCalledWith(
      message,
      8_000,
      "open_post_processing_settings",
    );
  });

  it("keeps both rows' feedback when a batch finishes two styled fallbacks", async () => {
    seedTranscription("a");
    seedTranscription("b");
    postProcessTranscript
      .mockResolvedValueOnce({
        transcript: "Styled transcript A",
        warnings: [],
        metadata: {
          postProcessFailed: false,
          postProcessFallback: true,
          postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
        },
      })
      .mockResolvedValueOnce({
        transcript: "Styled transcript B",
        warnings: [],
        metadata: {
          postProcessFailed: false,
          postProcessFallback: true,
          postProcessError: POST_PROCESS_ERROR_CATEGORY.rateLimit,
        },
      });

    await Promise.all([
      retranscribeTranscription({ transcriptionId: "a" }),
      retranscribeTranscription({ transcriptionId: "b" }),
    ]);

    const firstMessage = ONLINE_QUOTA_FALLBACK_COPY;
    const secondMessage =
      "Online styling failed because the provider rate limit was reached. Your local style was applied instead.";
    const completionCalls = showCompletionToast.mock
      .calls as unknown as readonly [string, number?, string?][];
    const mergedCall = completionCalls.find(([message]) =>
      message.includes(secondMessage),
    );
    expect(mergedCall?.[0]).toContain(firstMessage);
    expect(mergedCall?.[0]).toContain(secondMessage);
    expect(mergedCall?.[1]).toBe(8_000);
  });

  it("shows one sentence when every row in a batch reports the same outcome", async () => {
    seedTranscription("a");
    seedTranscription("b");
    const sameFallback = {
      transcript: "Styled transcript",
      warnings: [],
      metadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    };
    postProcessTranscript
      .mockResolvedValueOnce(sameFallback)
      .mockResolvedValueOnce(sameFallback);

    await Promise.all([
      retranscribeTranscription({ transcriptionId: "a" }),
      retranscribeTranscription({ transcriptionId: "b" }),
    ]);

    const sentence = ONLINE_QUOTA_FALLBACK_COPY;
    const completionCalls = showCompletionToast.mock
      .calls as unknown as readonly [string, number?, string?][];
    const mergedCall = completionCalls.find(([message]) =>
      message.includes(sentence),
    );
    // The identical sentence appears exactly once: a ten-row batch with one
    // shared outcome must not repeat it ten times in a single toast.
    expect(mergedCall?.[0]).toBe(sentence);
    expect(mergedCall?.[1]).toBe(8_000);
  });

  it("keeps the fuller sentence when one batch row's feedback is contained in another's", async () => {
    seedTranscription("a");
    seedTranscription("b");
    postProcessTranscript
      .mockResolvedValueOnce({
        transcript: "Styled transcript A",
        warnings: [],
        metadata: { fastStyleTruncatedChars: 42 },
      })
      .mockResolvedValueOnce({
        transcript: "Styled transcript B",
        warnings: [],
        metadata: {
          postProcessFailed: false,
          postProcessFallback: true,
          postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
          fastStyleTruncatedChars: 42,
        },
      });

    await Promise.all([
      retranscribeTranscription({ transcriptionId: "a" }),
      retranscribeTranscription({ transcriptionId: "b" }),
    ]);

    const completionCalls = showCompletionToast.mock
      .calls as unknown as readonly [string, number?, string?][];
    const mergedCall = completionCalls.find(([message]) =>
      message.includes(FAST_STYLE_AUDIO_TAIL_COPY),
    );
    // The truncation-only sentence is fully contained in the fallback row's
    // combined sentence, so the merged toast states it exactly once no matter
    // which row finishes first. Containment was only checked one way before,
    // and the other order produced "tail quota tail".
    expect(mergedCall?.[0]).toBe(
      `${ONLINE_QUOTA_FALLBACK_COPY} ${FAST_STYLE_AUDIO_TAIL_COPY}`,
    );
  });

  it("recovers cleanly on error so the row is enabled again", async () => {
    seedTranscription("a");
    loadTranscriptionAudio.mockRejectedValue(new Error("no audio"));

    await retranscribeTranscription({ transcriptionId: "a" });

    expect(getAppState().transcriptions.retranscribingIds).toEqual([]);
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
    expect(showErrorSnackbar).toHaveBeenCalledWith("no audio");
    expect(dismissToast).toHaveBeenCalled();
    expect(showCompletionToast).not.toHaveBeenCalled();
  });

  it("ignores a second submit for a row that is already in flight", async () => {
    seedTranscription("a");
    let release:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    loadTranscriptionAudio.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    const first = retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });
    const second = retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });
    await second;

    expect(loadTranscriptionAudio).toHaveBeenCalledTimes(1);
    expect(getAppState().transcriptions.retranscribingIds).toEqual(["a"]);

    release?.({ samples: [0], sampleRate: 16000 });
    await first;
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "a",
    ]);
  });

  it("reports whether the call actually started a run", async () => {
    seedTranscription("a");
    let release:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    loadTranscriptionAudio.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    const first = retranscribeTranscription({ transcriptionId: "a" });
    const second = retranscribeTranscription({ transcriptionId: "a" });
    // The row is still in flight, so the second call must report that it did
    // not start anything rather than leave its outcome unreadable.
    await expect(second).resolves.toEqual({ started: false, update: null });
    expect(loadTranscriptionAudio).toHaveBeenCalledTimes(1);

    release?.({ samples: [0], sampleRate: 16000 });
    await expect(first).resolves.toMatchObject({ started: true });
  });

  it("does not let one row's success timer clear another row or a newer run", async () => {
    seedTranscription("a");
    seedTranscription("b");

    let releaseA:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    let releaseB:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    loadTranscriptionAudio.mockImplementation((id: string) => {
      return new Promise((resolve) => {
        if (id === "a") releaseA = resolve;
        if (id === "b") releaseB = resolve;
      });
    });

    const runA = retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });
    const runB = retranscribeTranscription({
      transcriptionId: "b",
      languageCode: "en",
    });
    expect(getAppState().transcriptions.retranscribingIds).toEqual(["a", "b"]);
    expect(showPersistentToast).toHaveBeenCalledTimes(1);

    releaseA?.({ samples: [0], sampleRate: 16000 });
    await runA;
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "a",
    ]);
    expect(getAppState().transcriptions.retranscribingIds).toEqual(["b"]);
    expect(showCompletionToast).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(RETRANSCRIPTION_SUCCESS_VISIBLE_MS);
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
    expect(getAppState().transcriptions.retranscribingIds).toEqual(["b"]);

    releaseB?.({ samples: [0], sampleRate: 16000 });
    await runB;
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "b",
    ]);
    expect(showCompletionToast).toHaveBeenCalledTimes(1);
  });

  it("does not replace one concurrent retranscription error with another run's completion", async () => {
    seedTranscription("a");
    seedTranscription("b");

    let releaseA:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    loadTranscriptionAudio.mockImplementation((id: string) =>
      id === "a"
        ? new Promise((resolve) => {
            releaseA = resolve;
          })
        : Promise.reject(new Error("no audio")),
    );
    postProcessTranscript.mockResolvedValueOnce({
      transcript: "Locally styled transcript",
      warnings: [],
      metadata: {
        postProcessFailed: false,
        postProcessFallback: true,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      },
    });

    const runA = retranscribeTranscription({ transcriptionId: "a" });
    const runB = retranscribeTranscription({ transcriptionId: "b" });
    await runB;

    expect(showErrorSnackbar).toHaveBeenCalledWith("no audio");
    releaseA?.({ samples: [0, 1], sampleRate: 16000 });
    await runA;

    expect(showCompletionToast).not.toHaveBeenCalled();
    expect(showSnackbar).not.toHaveBeenCalledWith(
      expect.stringContaining("Online styling failed"),
      expect.anything(),
    );
    expect(dismissToast).toHaveBeenCalled();
  });

  it("does not let a stale success timer wipe a newer success on the same row", async () => {
    seedTranscription("a");

    await retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "a",
    ]);

    await retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "a",
    ]);

    await vi.advanceTimersByTimeAsync(RETRANSCRIPTION_SUCCESS_VISIBLE_MS - 1);
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "a",
    ]);

    await vi.advanceTimersByTimeAsync(1);
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
  });

  it("does not open the dialog for a row that is already retranscribing", () => {
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds.push("a");
    });

    openRetranscribeDialog("a");
    expect(getAppState().transcriptions.retranscribeDialogOpen).toBe(false);

    openRetranscribeDialog("b");
    expect(getAppState().transcriptions.retranscribeDialogOpen).toBe(true);
    expect(getAppState().transcriptions.retranscribeDialogTranscriptionId).toBe(
      "b",
    );
  });

  it("persists fresh durations and post-process model instead of stale ones", async () => {
    produceAppState((draft) => {
      draft.transcriptionById["a"] = {
        ...sampleTranscription("a"),
        transcriptionDurationMs: 99_000,
        postprocessDurationMs: 88_000,
        postProcessModel: "old-model",
      };
      draft.transcriptions.transcriptionIds = ["a"];
    });

    transcribeAudio.mockResolvedValue({
      rawTranscript: "hello",
      sanitizedTranscript: "hello",
      warnings: [],
      metadata: { transcriptionDurationMs: 120 },
    });
    postProcessTranscript.mockResolvedValue({
      transcript: "Hello there",
      warnings: [],
      metadata: {
        postprocessDurationMs: 45,
        postProcessModel: "openai/gpt-oss-20b",
      },
    });

    await retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcriptionDurationMs: 120,
        postprocessDurationMs: 45,
        postProcessModel: "openai/gpt-oss-20b",
      }),
      expect.any(Object),
    );
  });

  it("clears stale durations when the new run reports none", async () => {
    produceAppState((draft) => {
      draft.transcriptionById["a"] = {
        ...sampleTranscription("a"),
        transcriptionDurationMs: 99_000,
        postprocessDurationMs: 88_000,
      };
      draft.transcriptions.transcriptionIds = ["a"];
    });

    await retranscribeTranscription({
      transcriptionId: "a",
      languageCode: "en",
    });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcriptionDurationMs: null,
        postprocessDurationMs: null,
        postProcessModel: null,
      }),
      expect.any(Object),
    );
  });

  it("replaces the loading toast with the completion toast on success", async () => {
    seedTranscription("a");

    await retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);

    // The long-lived loading toast must be dismissed, not left to expire.
    expect(dismissToast).toHaveBeenCalledTimes(1);
    expect(showCompletionToast).toHaveBeenCalledWith(
      "Retranscription complete",
    );
  });

  it("still shows the completion toast when the dismiss fails", async () => {
    seedTranscription("a");
    // A failed dismiss round trip must not suppress the finished state.
    vi.mocked(dismissToast).mockRejectedValueOnce(new Error("pill offline"));

    await retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);

    expect(showCompletionToast).toHaveBeenCalledWith(
      "Retranscription complete",
    );
  });

  it("releases toast ownership after success so a stale run sends no dismiss", async () => {
    seedTranscription("a");

    let release:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    loadTranscriptionAudio.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const stale = retranscribeTranscription({ transcriptionId: "a" });

    // A newer run for the same row completes first and owns the toast.
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds = [];
    });
    await retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);
    dismissToast.mockClear();

    // The superseded run now settles. Success already released ownership, so
    // it must not fire another dismiss at the native pill.
    release?.({ samples: [0], sampleRate: 16000 });
    await stale;
    await vi.advanceTimersByTimeAsync(0);

    expect(dismissToast).not.toHaveBeenCalled();
  });

  it("leaves the newer run's state intact when a superseded run settles", async () => {
    seedTranscription("a");

    let releaseStale:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    let releaseNewer:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    loadTranscriptionAudio
      .mockReturnValueOnce(
        new Promise((resolve) => {
          releaseStale = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          releaseNewer = resolve;
        }),
      );

    const stale = retranscribeTranscription({ transcriptionId: "a" });
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds = [];
    });
    const newer = retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);

    // The superseded run settles while the newer run is still working. It must
    // not clear the newer run's in-flight marker, or the row would look idle
    // while a retranscription is genuinely still running.
    releaseStale?.({ samples: [0], sampleRate: 16000 });
    await stale;
    await vi.advanceTimersByTimeAsync(0);

    expect(getAppState().transcriptions.retranscribingIds).toContain("a");

    // The newer run still finishes normally and frees the row for reuse.
    releaseNewer?.({ samples: [0], sampleRate: 16000 });
    await newer;
    await vi.advanceTimersByTimeAsync(RETRANSCRIPTION_SUCCESS_VISIBLE_MS);

    expect(getAppState().transcriptions.retranscribingIds).not.toContain("a");
  });

  it("does not double-dismiss when a later run fails after a success", async () => {
    seedTranscription("a");
    await retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);
    dismissToast.mockClear();

    loadTranscriptionAudio.mockRejectedValueOnce(new Error("no audio"));
    await retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);

    // Exactly one dismiss for the failing run's own loading toast.
    expect(dismissToast).toHaveBeenCalledTimes(1);
  });

  it("dismisses the orphaned loading toast when a superseded run is the last in flight", async () => {
    seedTranscription("a");

    let release:
      ((value: { samples: number[]; sampleRate: number }) => void) | undefined;
    loadTranscriptionAudio.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const stale = retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);

    // A newer generation supersedes the first run but never finishes, so no
    // success path ever runs and nothing else can clear the loading toast.
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds = [];
    });
    transcribeAudio.mockReturnValueOnce(neverSettles());
    startIgnoredRun("a");
    await vi.advanceTimersByTimeAsync(0);
    produceAppState((draft) => {
      draft.transcriptions.retranscribingIds = [];
    });
    dismissToast.mockClear();
    showCompletionToast.mockClear();

    // The superseded run settles with nothing left in flight. It still owns the
    // long-lived loading toast, so it must dismiss it rather than return early.
    release?.({ samples: [0], sampleRate: 16000 });
    await stale;
    await vi.advanceTimersByTimeAsync(0);

    expect(dismissToast).toHaveBeenCalledTimes(1);
    expect(showCompletionToast).not.toHaveBeenCalled();
  });

  it("does not let a stale completion toast replace newer loading feedback", async () => {
    seedTranscription("a");
    seedTranscription("b");

    // Hold the dismiss round trip open so a newer batch can start first.
    let releaseDismiss: (() => void) | undefined;
    dismissToast.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseDismiss = () => resolve();
        }),
    );

    await retranscribeTranscription({ transcriptionId: "a" });
    await vi.advanceTimersByTimeAsync(0);

    // A newer run starts and shows its own loading toast while the previous
    // run's dismiss is still pending. It hangs, so it never completes itself.
    transcribeAudio.mockReturnValueOnce(neverSettles());
    startIgnoredRun("b");
    await vi.advanceTimersByTimeAsync(0);
    showCompletionToast.mockClear();

    // The earlier dismiss resolves last. Its completion toast is stale now and
    // must not overwrite the newer run's loading toast.
    releaseDismiss?.();
    await vi.advanceTimersByTimeAsync(0);

    expect(showCompletionToast).not.toHaveBeenCalled();
  });
});

describe("retranscribeTranscription persistence gate", () => {
  const seedGated = (ephemeralSessionActive: boolean) => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.userPrefs = createDefaultPreferences();
    state.local.ephemeralSessionActive = ephemeralSessionActive;
    const transcription = sampleTranscription("tx-gate");
    transcription.transcript = "original text";
    state.transcriptionById["tx-gate"] = transcription;
    setAppState(state, true);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    loadTranscriptionAudio.mockResolvedValue({
      samples: [0.1, 0.2],
      sampleRate: 16000,
    });
    updateTranscription.mockImplementation((payload: Transcription) =>
      Promise.resolve(payload),
    );
    transcribeAudio.mockResolvedValue({
      rawTranscript: "raw retranscribed",
      sanitizedTranscript: "raw retranscribed",
      warnings: [],
      metadata: {},
    });
    postProcessTranscript.mockResolvedValue({
      transcript: "retranscribed text",
      warnings: [],
      metadata: {},
    });
  });

  afterEach(() => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("persists the retranscribed payload when persistence is allowed", async () => {
    seedGated(false);

    await retranscribeTranscription({ transcriptionId: "tx-gate" });

    expect(updateTranscription).toHaveBeenCalledTimes(1);
    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "tx-gate",
        transcript: "retranscribed text",
        // The recording now has words, so it stops being a pending recovery and
        // retention counts it out of the window again.
        recoveryPending: null,
      }),
      expect.any(Object),
    );
    expect(getAppState().transcriptionById["tx-gate"]?.transcript).toBe(
      "retranscribed text",
    );
  });

  it("resolves the keyboard layout once for a retranscription", async () => {
    seedGated(false);
    invokeMock.mockResolvedValue("en-US");

    await retranscribeTranscription({
      transcriptionId: "tx-gate",
      languageCode: KEYBOARD_LAYOUT_LANGUAGE,
    });

    // `keyboard-layout` names the layout in use, and the transcription action
    // throws on it. The run resolves it once and hands the same code to the
    // transcription and to the styling.
    expect(invokeMock).toHaveBeenCalledWith("get_keyboard_language");
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ dictationLanguage: "en" }),
    );
    expect(postProcessTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ dictationLanguage: "en" }),
    );
  });

  it("updates memory only and skips the repo write during an ephemeral session", async () => {
    seedGated(true);

    await retranscribeTranscription({ transcriptionId: "tx-gate" });

    expect(updateTranscription).not.toHaveBeenCalled();
    expect(getAppState().transcriptionById["tx-gate"]?.transcript).toBe(
      "retranscribed text",
    );
  });

  it("does not promise History for a truncated run in an ephemeral session", async () => {
    seedGated(true);
    postProcessTranscript.mockResolvedValueOnce({
      transcript: "retranscribed text",
      warnings: [],
      metadata: { fastStyleTruncatedChars: 42 },
    });

    await retranscribeTranscription({ transcriptionId: "tx-gate" });

    const message = FAST_STYLE_NO_HISTORY_COPY;
    expect(updateTranscription).not.toHaveBeenCalled();
    expect(showSnackbar).toHaveBeenCalledWith(
      message,
      expect.objectContaining({ mode: "info" }),
    );
    expect(showCompletionToast).toHaveBeenCalledWith(message, 8_000);
  });

  it("does not claim a failed retranscription was saved during an ephemeral session", async () => {
    seedGated(true);
    postProcessTranscript.mockResolvedValueOnce({
      transcript: "raw retranscribed",
      warnings: [POST_PROCESS_ERROR_CATEGORY.providerLimit],
      metadata: {
        postProcessFailed: true,
        postProcessFallback: false,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      },
    });

    await retranscribeTranscription({ transcriptionId: "tx-gate" });

    expect(updateTranscription).not.toHaveBeenCalled();
    expect(showSnackbar).toHaveBeenCalledWith(
      PROVIDER_LIMIT_SESSION_COPY,
      expect.objectContaining({ mode: "error", action: undefined }),
    );
  });

  it("releases the read lease during provider calls and rejects a late result after clear", async () => {
    seedGated(false);
    const initialClearGeneration = getLocalDataClearGeneration();
    let finishTranscribe: (() => void) | undefined;
    transcribeAudio.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishTranscribe = () =>
            resolve({
              rawTranscript: "late raw transcript",
              sanitizedTranscript: "late raw transcript",
              warnings: [],
              metadata: {},
            });
        }),
    );

    const retranscribing = retranscribeTranscription({
      transcriptionId: "tx-gate",
    });
    await vi.waitFor(() => {
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
    });
    let releaseClear: (() => void) | undefined;
    const clearing = beginLocalDataClear().then((release) => {
      releaseClear = release;
      return release;
    });

    try {
      await vi.waitFor(
        () => {
          expect(releaseClear).toBeDefined();
        },
        { timeout: 1500 },
      );
      expect(isLocalDataClearRequested()).toBe(true);
      expect(getLocalDataClearGeneration()).toBe(initialClearGeneration + 1);

      finishTranscribe?.();
      await retranscribing;

      expect(updateTranscription).not.toHaveBeenCalled();
      expect(getAppState().transcriptionById["tx-gate"]?.transcript).toBe(
        "original text",
      );
      expect(showErrorSnackbar).not.toHaveBeenCalled();
    } finally {
      finishTranscribe?.();
      await retranscribing;
      if (!releaseClear) releaseClear = await clearing;
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  });
});

describe("retranscribeTranscription unstyled post-processing", () => {
  const POLISHED = "Polished summary of the call.";
  const RAW_ASR = "raw asr from this run";
  /** The category `recordPostProcessFailure` records for a 402. */
  const QUOTA_CATEGORY = "Quota or payment required (402)";
  /** Localized reason shown inside the shared styling-failure feedback. */
  const QUOTA_REASON = "the provider reported a quota or billing issue";
  const QUOTA_COPY =
    "Styling failed because the provider reported a quota or billing issue. The raw transcript is saved in History.";
  /** The reason recorded for an answer that parsed but failed validation. */
  const VALIDATION_WARNING =
    "Post-processing response validation failed: result is required";
  /** Localized copy for a reply that ran out of the model's output budget. */
  const TRUNCATED_COPY =
    "The incomplete styling reply was discarded at the model's output limit. The previous text was kept.";
  /** Localized copy for a reply that came back unreadable. */
  const UNREADABLE_COPY =
    "The unreadable styling reply was discarded, leaving the previous text in place.";
  const UNREADABLE_EMPTY_COPY =
    "The invalid styling reply was discarded, and the raw transcript was saved instead.";
  /** The sentence Local mode pushes when the dictation language is not English. */
  const LOCAL_LANGUAGE_COPY =
    "Local styling supports English only, so this dictation was left unchanged.";

  const seedStyledRow = (id: string, transcript: string) => {
    produceAppState((draft) => {
      draft.transcriptionById[id] = {
        ...sampleTranscription(id),
        transcript,
      };
      draft.transcriptions.transcriptionIds = [id];
    });
  };

  const mockUnstyledPostProcess = (
    metadata: PostProcessMetadata,
    warnings: string[] = [],
  ) => {
    transcribeAudio.mockResolvedValue({
      rawTranscript: RAW_ASR,
      sanitizedTranscript: RAW_ASR,
      warnings: [],
      metadata: {},
    });
    postProcessTranscript.mockResolvedValue({
      // The pipeline hands back the raw ASR whenever styling did not land.
      transcript: RAW_ASR,
      warnings,
      metadata,
    });
  };

  /** Every string the user was shown, joined for a substring check. */
  const shownToUser = () =>
    [
      ...showSnackbar.mock.calls.map(([message]) => String(message)),
      ...showErrorSnackbar.mock.calls.map(([message]) => String(message)),
    ].join(" ");

  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.clearAllMocks();
    resetState();
    mockSuccessfulPipeline();
    loadTranscriptionAudio.mockResolvedValue({
      samples: [0.1, 0.2],
      sampleRate: 16000,
    });
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.clearAllMocks();
    resetState();
  });

  it("keeps the polished transcript when the post-processing request failed", async () => {
    seedStyledRow("unstyled", POLISHED);
    mockUnstyledPostProcess(
      { postProcessFailed: true, postProcessError: QUOTA_CATEGORY },
      [QUOTA_CATEGORY],
    );

    await retranscribeTranscription({ transcriptionId: "unstyled" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        // The text already on the row is worth more than raw ASR, so it stays.
        transcript: POLISHED,
        rawTranscript: RAW_ASR,
        warnings: [QUOTA_CATEGORY],
        postProcessFailed: true,
      }),
      expect.any(Object),
    );
    expect(getAppState().transcriptionById["unstyled"]?.transcript).toBe(
      POLISHED,
    );
    // A failed request records the failure sentinel only. Nothing marks it as a
    // degraded answer too, because the two describe different failures and the
    // row must never claim both.
    expect(updateTranscription.mock.calls[0]?.[0]).toMatchObject({
      postProcessFallback: null,
    });
    // The error includes a localized cause and a link back to History. The
    // provider's category remains internal and is never shown verbatim.
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
    expect(showCompletionToast).not.toHaveBeenCalled();
    expect(showSnackbar).toHaveBeenCalledWith(
      QUOTA_COPY,
      expect.objectContaining({
        mode: "error",
        action: expect.objectContaining({ label: "Open history" }),
      }),
    );
    expect(showErrorSnackbar).not.toHaveBeenCalled();
    expect(shownToUser()).not.toContain(QUOTA_CATEGORY);
    expect(intlFormatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ defaultMessage: QUOTA_REASON }),
    );
    expect(console.error).toHaveBeenCalledWith(
      "Failed to retranscribe audio",
      QUOTA_CATEGORY,
    );
  });

  it("preserves the History action when failure and truncation feedback are combined", async () => {
    seedStyledRow("failed-truncated", POLISHED);
    mockUnstyledPostProcess(
      {
        postProcessFailed: true,
        postProcessFallback: false,
        postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
        fastStyleTruncatedChars: 42,
      },
      [POST_PROCESS_ERROR_CATEGORY.providerLimit],
    );

    await retranscribeTranscription({ transcriptionId: "failed-truncated" });

    expect(showSnackbar).toHaveBeenCalledWith(
      `${PROVIDER_LIMIT_SAVED_COPY} ${FAST_STYLE_AUDIO_TAIL_COPY}`,
      expect.objectContaining({
        mode: "error",
        action: expect.objectContaining({ label: "Open history" }),
      }),
    );
  });

  it("keeps the polished transcript when the response was cut off", async () => {
    seedStyledRow("truncated", POLISHED);
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [POST_PROCESS_TRUNCATED_WARNING],
    );

    await retranscribeTranscription({ transcriptionId: "truncated" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: POLISHED,
        rawTranscript: RAW_ASR,
        warnings: [POST_PROCESS_TRUNCATED_WARNING],
        // The provider answered, so the failure sentinel must stay false.
        postProcessFailed: false,
      }),
      expect.any(Object),
    );
    // The stored warning stays internal, while the informational feedback
    // distinguishes an unusable reply from a provider request failure.
    expect(showSnackbar).toHaveBeenCalledWith(
      TRUNCATED_COPY,
      expect.objectContaining({ mode: "info" }),
    );
    expect(showErrorSnackbar).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      "Failed to retranscribe audio",
      POST_PROCESS_TRUNCATED_WARNING,
    );
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
    expect(showCompletionToast).not.toHaveBeenCalled();

    // A failed run must free the row: the generation counter is released on
    // this path, so a second run starts clean instead of being read as stale.
    mockSuccessfulPipeline();
    await retranscribeTranscription({ transcriptionId: "truncated" });
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "truncated",
    ]);
    expect(showErrorSnackbar).not.toHaveBeenCalled();
  });

  it("keeps the polished transcript when the provider response cannot be parsed", async () => {
    seedStyledRow("unparseable", POLISHED);
    generateText.mockResolvedValueOnce({
      // Cut inside a code fence: the missing closing backticks leave residue no
      // repair candidate can clear, so the parse throws instead of recovering a
      // truncated fragment. The metadata that comes back is the point of this
      // test, so the real post-processing step produces it.
      text: '```json\n{"result": "Hello there, this is a very long dictation that ke',
      metadata: { postProcessingMode: "api" },
    });
    const { postProcessTranscript: runPostProcessing } = await vi.importActual<
      typeof import("./transcribe.actions")
    >("./transcribe.actions");
    const unparsed = await runPostProcessing({
      rawTranscript: RAW_ASR,
      toneId: null,
    });
    mockUnstyledPostProcess(unparsed.metadata, unparsed.warnings);

    await retranscribeTranscription({ transcriptionId: "unparseable" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        // The polished text stays, and this run's raw ASR is the only record of
        // what was actually said.
        transcript: POLISHED,
        rawTranscript: RAW_ASR,
        // The request came back, so the failure sentinel stays false.
        postProcessFailed: false,
      }),
      expect.any(Object),
    );
    expect(getAppState().transcriptionById["unparseable"]?.transcript).toBe(
      POLISHED,
    );
    // Unusable styling is not a finished retranscription. The informational
    // feedback names the outcome without exposing parser or validation details.
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
    expect(showCompletionToast).not.toHaveBeenCalled();
    expect(showSnackbar).toHaveBeenCalledWith(
      UNREADABLE_COPY,
      expect.objectContaining({ mode: "info" }),
    );
    expect(showErrorSnackbar).not.toHaveBeenCalled();
    expect(shownToUser()).not.toContain("Could not parse or repair");
    expect(shownToUser()).not.toContain(unparsed.warnings[0]);
    expect(console.error).toHaveBeenCalledWith(
      "Failed to retranscribe audio",
      unparsed.warnings[0],
    );
  });

  it("keeps the polished transcript when Local mode could not style the run", async () => {
    seedStyledRow("local-unsupported", POLISHED);
    // Local mode reports why it delivered the raw ASR and records no failure
    // sentinel, because no request left the machine.
    mockUnstyledPostProcess(
      {
        postProcessUnsupportedLocal: true,
        postProcessUnsupportedLocalReason: "language",
      },
      [LOCAL_LANGUAGE_COPY],
    );

    await retranscribeTranscription({ transcriptionId: "local-unsupported" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        // The row keeps the polished text it already had.
        transcript: POLISHED,
        rawTranscript: RAW_ASR,
        warnings: [LOCAL_LANGUAGE_COPY],
        // An unsupported local run is not a provider failure.
        postProcessFailed: null,
      }),
      expect.any(Object),
    );
    expect(
      getAppState().transcriptionById["local-unsupported"]?.transcript,
    ).toBe(POLISHED);
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([]);
    expect(showCompletionToast).not.toHaveBeenCalled();
    // The user is told why nothing changed, in the sentence the run already
    // localized, as information with a Fix action rather than the generic
    // failure copy: no request failed, the style was simply not applied.
    expect(showSnackbar).toHaveBeenCalledWith(LOCAL_LANGUAGE_COPY, {
      mode: "info",
      action: expect.objectContaining({ label: expect.any(String) }),
    });
    expect(showErrorSnackbar).not.toHaveBeenCalled();
  });

  it("falls back to the new raw ASR when the row was never styled", async () => {
    seedStyledRow("unstyled-empty", "");
    // A response that parses but fails schema validation is unusable for a
    // different reason than a cut-off one, and it always records that reason.
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [VALIDATION_WARNING],
    );

    await retranscribeTranscription({ transcriptionId: "unstyled-empty" });

    // There is no polished text to protect, so the raw ASR is strictly better
    // than leaving the row empty.
    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: RAW_ASR,
        rawTranscript: RAW_ASR,
        warnings: [VALIDATION_WARNING],
        postProcessFailed: false,
      }),
      expect.any(Object),
    );
    // The recorded reason is not shown. The toast describes the unusable reply,
    // without borrowing the cut-off copy or exposing schema details.
    expect(showSnackbar).toHaveBeenCalledWith(
      UNREADABLE_EMPTY_COPY,
      expect.objectContaining({ mode: "info" }),
    );
    expect(showErrorSnackbar).not.toHaveBeenCalled();
    expect(shownToUser()).not.toContain("validation failed");
    expect(shownToUser()).not.toContain(VALIDATION_WARNING);
    expect(console.error).toHaveBeenCalledWith(
      "Failed to retranscribe audio",
      VALIDATION_WARNING,
    );
  });

  it("uses raw ASR for a whitespace-only previous transcript", async () => {
    seedStyledRow("whitespace-only", "   ");
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [VALIDATION_WARNING],
    );

    await retranscribeTranscription({ transcriptionId: "whitespace-only" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: RAW_ASR,
        rawTranscript: RAW_ASR,
      }),
      expect.any(Object),
    );
    expect(showSnackbar).toHaveBeenCalledWith(
      UNREADABLE_EMPTY_COPY,
      expect.objectContaining({ mode: "info" }),
    );
  });

  it("routes the unstyled-run copy through the intl layer", async () => {
    seedStyledRow("localized", POLISHED);
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [POST_PROCESS_TRUNCATED_WARNING],
    );

    await retranscribeTranscription({ transcriptionId: "localized" });

    // The descriptor is what the action asked the intl layer for, and the
    // wrapper only records what it was given, so this fails the moment the
    // action stops calling `getIntl` and inlines the sentence instead. The
    // sentence itself cannot carry that proof: the real helper returns the
    // `defaultMessage` of an id-less descriptor unchanged, so a formatted
    // sentence and a hardcoded one are the same string.
    expect(intlFormatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ defaultMessage: TRUNCATED_COPY }),
    );
    expect(showSnackbar).toHaveBeenCalledWith(
      TRUNCATED_COPY,
      expect.objectContaining({ mode: "info" }),
    );

    // The other unusable-answer branch, through the same layer.
    seedStyledRow("localized-unreadable", POLISHED);
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [VALIDATION_WARNING],
    );

    await retranscribeTranscription({
      transcriptionId: "localized-unreadable",
    });

    expect(intlFormatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ defaultMessage: UNREADABLE_COPY }),
    );
    expect(showSnackbar).toHaveBeenCalledWith(
      UNREADABLE_COPY,
      expect.objectContaining({ mode: "info" }),
    );
  });

  it("tells a cut-off reply apart from an unreadable one", async () => {
    seedStyledRow("truncated-vs-unreadable", POLISHED);
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [POST_PROCESS_TRUNCATED_WARNING],
    );

    await retranscribeTranscription({
      transcriptionId: "truncated-vs-unreadable",
    });

    seedStyledRow("unreadable", POLISHED);
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [VALIDATION_WARNING],
    );

    await retranscribeTranscription({ transcriptionId: "unreadable" });

    const shown = showSnackbar.mock.calls
      .map(([message]) => String(message))
      .filter((message) => [TRUNCATED_COPY, UNREADABLE_COPY].includes(message));
    expect(shown).toEqual([TRUNCATED_COPY, UNREADABLE_COPY]);
  });

  it("replaces the transcript and reports success when styling worked", async () => {
    seedStyledRow("styled", POLISHED);
    postProcessTranscript.mockResolvedValue({
      transcript: "Freshly styled summary.",
      warnings: [],
      metadata: { postProcessFailed: false, postProcessFallback: false },
    });

    await retranscribeTranscription({ transcriptionId: "styled" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: "Freshly styled summary.",
        postProcessFailed: false,
      }),
      expect.any(Object),
    );
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "styled",
    ]);
    expect(showCompletionToast).toHaveBeenCalledWith(
      "Retranscription complete",
    );
    expect(showErrorSnackbar).not.toHaveBeenCalled();
  });

  it("keeps the locally styled text when the provider failed but the local style ran", async () => {
    // `postProcessFallback` marks two different runs, and only one of them left
    // the row without styling: a request that failed while the deterministic
    // local style produced real styled text. Reading the flag on its own threw
    // that text away and kept the row's previous text, even though this run's
    // text was the only polished answer available.
    class Cerebras402 extends Error {
      status = 402;
      constructor() {
        super("402 status code (no body)");
        this.name = "CerebrasProviderError";
      }
    }
    generateText.mockRejectedValueOnce(new Cerebras402());
    // This case is about a provider failure, so it must reach the provider:
    // short dictations in a prose style are styled locally by default.
    produceAppState((draft) => {
      draft.settings.fastStyleShortDictationsEnabled = false;
    });
    const { postProcessTranscript: runPostProcessing } = await vi.importActual<
      typeof import("./transcribe.actions")
    >("./transcribe.actions");
    const degraded = await runPostProcessing({
      rawTranscript: "um so I went to the store",
      toneId: "default",
    });
    // The metadata that comes back is the point of this test, so the real
    // post-processing step produces it rather than a hand-written stand-in.
    expect(degraded.metadata.postProcessFallback).toBe(true);
    expect(degraded.metadata.postProcessFailed).toBe(false);
    expect(degraded.metadata.postProcessError).toContain("402");
    expect(degraded.transcript.toLowerCase()).not.toContain("um");

    seedStyledRow("degraded", POLISHED);
    postProcessTranscript.mockResolvedValue(degraded);

    await retranscribeTranscription({ transcriptionId: "degraded" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: degraded.transcript,
        // Still recorded as a degraded run, so History can say the local style
        // was used instead of the provider.
        postProcessFallback: true,
        postProcessFailed: false,
      }),
      expect.any(Object),
    );
    expect(getAppState().transcriptionById["degraded"]?.transcript).toBe(
      degraded.transcript,
    );
    expect(showErrorSnackbar).not.toHaveBeenCalled();
    const fallbackMessage = ONLINE_QUOTA_FALLBACK_COPY;
    expect(showSnackbar).toHaveBeenCalledWith(
      fallbackMessage,
      expect.objectContaining({
        mode: "info",
        action: expect.objectContaining({ label: "Fix" }),
      }),
    );
    expect(showCompletionToast).toHaveBeenCalledWith(
      fallbackMessage,
      4000,
      "open_post_processing_settings",
    );
    expect(getAppState().transcriptions.retranscriptionSuccessIds).toEqual([
      "degraded",
    ]);
  });

  it("retranscribes the same History row once after the third partial-edit failure", async () => {
    vi.useFakeTimers();
    const random = pinJitterToMaximum();
    try {
      const row = {
        ...sampleTranscription("partial-chain"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 2,
        postProcessEditAutoRetryUsed: null,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      transcribeAudio.mockResolvedValue({
        rawTranscript: RAW_ASR,
        sanitizedTranscript: RAW_ASR,
        warnings: [],
        metadata: {},
      });
      postProcessTranscript
        .mockResolvedValueOnce({
          transcript: RAW_ASR,
          warnings: ["one edit could not be applied"],
          metadata: {
            postProcessFailed: false,
            postProcessFallback: true,
            postProcessEditFailed: true,
            postProcessEditFailureCount: 3,
          },
        })
        .mockResolvedValueOnce({
          transcript: RAW_ASR,
          warnings: ["another edit could not be applied"],
          metadata: {
            postProcessFailed: false,
            postProcessFallback: true,
            postProcessEditFailed: true,
            postProcessEditFailureCount: 4,
          },
        });

      await retranscribeTranscriptionWithRecovery({
        transcriptionId: row.id,
        toneId: "custom-tone",
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(updateTranscription).toHaveBeenCalledTimes(2);
      expect(getAppState().transcriptionById[row.id]).toMatchObject({
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryClaimCount: 3,
      });

      // The pinned jitter maximum is 999ms, one tick under the one-second cap.
      // The automatic pass uses the same row id and therefore produces a third
      // repository update, not a new create call.
      await vi.advanceTimersByTimeAsync(998);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(transcribeAudio).toHaveBeenCalledTimes(2);
      expect(updateTranscription).toHaveBeenCalledTimes(3);
      expect(updateTranscription.mock.calls[2]?.[0]).toMatchObject({
        id: row.id,
        postProcessEditFailureCount: 4,
        postProcessEditAutoRetryUsed: true,
        // The claim count stays at the value the claim was written for, which
        // is what keeps the delivered-and-failed row from reading as a claim
        // that never reported back.
        postProcessEditRetryClaimCount: 3,
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not let a manual retry race the automatic recovery pass", async () => {
    vi.useFakeTimers();
    const random = pinJitterToMaximum();
    try {
      const row = {
        ...sampleTranscription("automatic-ownership"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 2,
        postProcessEditAutoRetryUsed: null,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      transcribeAudio.mockResolvedValue({
        rawTranscript: RAW_ASR,
        sanitizedTranscript: RAW_ASR,
        warnings: [],
        metadata: {},
      });
      postProcessTranscript
        .mockResolvedValueOnce({
          transcript: RAW_ASR,
          warnings: ["one edit could not be applied"],
          metadata: {
            postProcessFailed: false,
            postProcessFallback: true,
            postProcessEditFailed: true,
            postProcessEditFailureCount: 3,
          },
        })
        .mockResolvedValueOnce({
          transcript: "Fully styled audio",
          warnings: [],
          metadata: { postProcessFailed: false },
        });

      await retranscribeTranscriptionWithRecovery({
        transcriptionId: row.id,
      });
      await retranscribeTranscriptionWithRecovery({
        transcriptionId: row.id,
      });

      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(transcribeAudio).toHaveBeenCalledTimes(2);
      expect(updateTranscription).toHaveBeenCalledTimes(3);
      expect(updateTranscription.mock.calls[2]?.[0]).toMatchObject({
        id: row.id,
        transcript: "Fully styled audio",
      });
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("schedules imported-audio recovery after storing the durable row", async () => {
    vi.useFakeTimers();
    const random = pinJitterToMaximum();
    try {
      const row = {
        ...sampleTranscription("imported-partial"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: null,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      importAudioFileMock.mockResolvedValue({
        samples: [0.1, 0.2],
        sampleRate: 16000,
      });
      transcribeAudio.mockResolvedValue({
        rawTranscript: RAW_ASR,
        sanitizedTranscript: RAW_ASR,
        warnings: [],
        metadata: {},
      });
      postProcessTranscript
        .mockResolvedValueOnce({
          transcript: RAW_ASR,
          warnings: ["one edit could not be applied"],
          metadata: {
            postProcessFailed: false,
            postProcessFallback: true,
            postProcessEditFailed: true,
            postProcessEditFailureCount: 3,
          },
        })
        // The delivered pass fails again, which is what a higher count
        // records: the claim is spent by its own outcome, not by a settle.
        .mockResolvedValueOnce({
          transcript: RAW_ASR,
          warnings: ["another edit could not be applied"],
          metadata: {
            postProcessFailed: false,
            postProcessFallback: true,
            postProcessEditFailed: true,
            postProcessEditFailureCount: 4,
          },
        });
      storeTranscriptionMock.mockResolvedValue({
        transcription: row,
        wordCount: 4,
      });
      updateTranscription.mockImplementation((payload: Transcription) =>
        Promise.resolve(payload),
      );

      await expect(
        importAudioFile({ toneId: "custom-tone", languageCode: "en" }),
      ).resolves.toBe(true);
      await vi.advanceTimersByTimeAsync(0);

      expect(storeTranscriptionMock).toHaveBeenCalledTimes(1);
      expect(updateTranscription).toHaveBeenCalledWith(
        expect.objectContaining({
          id: row.id,
          postProcessEditAutoRetryUsed: true,
          postProcessEditRetryToneId: "custom-tone",
          postProcessEditRetryLanguageCode: "en",
        }),
      );

      await vi.advanceTimersByTimeAsync(1_000);
      expect(transcribeAudio).toHaveBeenCalledTimes(2);
      expect(storeTranscriptionMock).toHaveBeenCalledTimes(1);
      expect(updateTranscription).toHaveBeenCalledTimes(2);
      expect(updateTranscription).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: row.id,
          postProcessEditFailureCount: 4,
        }),
        expect.any(Object),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("resumes the automatic pass a previous process claimed and never ran", async () => {
    vi.useFakeTimers();
    try {
      const row = {
        ...sampleTranscription("interrupted-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryToneId: "",
        postProcessEditRetryLanguageCode: "",
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      // The pass runs against the row the claim names, so History is updated
      // rather than appended to.
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      expect(updateTranscription).toHaveBeenCalledWith(
        expect.objectContaining({ id: row.id, transcript: "Hello there" }),
        expect.any(Object),
      );
      // The claim recorded no tone and no language override, so the pass keeps
      // the recorded "none" and resolves the saved preference once, up front.
      // Every stage reads that one code, so a language switch mid-pass cannot
      // split the transcription from the styling.
      const [asrInput] = transcribeAudio.mock.calls[0] ?? [];
      expect(asrInput?.dictationLanguage).toBe("en");
      expect(postProcessTranscript).toHaveBeenCalledWith(
        expect.objectContaining({
          toneId: null,
          dictationLanguage: asrInput?.dictationLanguage,
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumes the automatic pass with the style and language the claim recorded", async () => {
    vi.useFakeTimers();
    try {
      const row = {
        ...sampleTranscription("recorded-context"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryToneId: "custom-tone",
        postProcessEditRetryLanguageCode: "fr",
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      // The pass restyles under the claim's own selections, not whatever the
      // user has selected by the time the resume runs.
      expect(postProcessTranscript).toHaveBeenCalledWith(
        expect.objectContaining({
          toneId: "custom-tone",
          dictationLanguage: "fr",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumes a claim written at a later failure count", async () => {
    vi.useFakeTimers();
    try {
      // A claim can land past the first failure after the threshold, for
      // instance when the marker write failed earlier in the chain. Its
      // recorded claim count is what makes it deliverable after a restart.
      const row = {
        ...sampleTranscription("late-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 4,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryClaimCount: 4,
        postProcessEditRetryToneId: "",
        postProcessEditRetryLanguageCode: "",
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      expect(updateTranscription).toHaveBeenCalledWith(
        expect.objectContaining({ id: row.id }),
        expect.any(Object),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not resume a claim whose pass already ran and failed", async () => {
    vi.useFakeTimers();
    try {
      // The count has moved past the claim's recorded value, which is how a
      // delivered pass that failed styling says it reported back.
      const row = {
        ...sampleTranscription("spent-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 4,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryClaimCount: 3,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      expect(transcribeAudio).not.toHaveBeenCalled();
      expect(updateTranscription).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not start a second resumed pass after the History exit reset", async () => {
    vi.useFakeTimers();
    try {
      const row = {
        ...sampleTranscription("remount-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryToneId: "",
        postProcessEditRetryLanguageCode: "",
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      // The first resumed pass reaches the provider and stays in flight.
      transcribeAudio.mockImplementationOnce(neverSettles);

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      // Leaving History clears the in-flight markers from app state, but the
      // pass keeps running behind it.
      produceAppState((draft) => {
        Object.assign(draft.transcriptions, INITIAL_TRANSCRIPTIONS_STATE);
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      // Returning to History must not start a second pass for the same claim
      // while the first is still running.
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("discards a recovery page returned after a completed local-data clear", async () => {
    let resolvePage!: (rows: Transcription[]) => void;
    listTranscriptions.mockReturnValueOnce(
      new Promise<Transcription[]>((resolve) => {
        resolvePage = resolve;
      }),
    );
    resumeAllInterruptedPostProcessEditRetries();
    const release = await beginLocalDataClear();
    localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    release();
    resolvePage([sampleTranscription("stale-scan")]);
    await vi.waitFor(() => expect(listTranscriptions).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(getAppState().transcriptionById["stale-scan"]).toBeUndefined();
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it("does not replace a newer in-memory row with a recovery scan snapshot", async () => {
    const stale = sampleTranscription("scan-existing");
    const current = { ...stale, transcript: "newer edit" };
    produceAppState((draft) => {
      draft.transcriptionById[current.id] = current;
    });
    listTranscriptions.mockResolvedValueOnce([stale]);
    resumeAllInterruptedPostProcessEditRetries();
    await vi.waitFor(() => expect(listTranscriptions).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(getAppState().transcriptionById[current.id]?.transcript).toBe(
      "newer edit",
    );
  });

  it("delivers an interrupted claim that sits beyond the first History page", async () => {
    vi.useFakeTimers();
    try {
      const claimed = {
        ...sampleTranscription("old-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryToneId: "",
        postProcessEditRetryLanguageCode: "",
      };
      // The newest hundred rows carry no claim, so the claim only appears on
      // the second page an explicit scan has to walk.
      listTranscriptions.mockImplementation((params?: { offset?: number }) =>
        (params?.offset ?? 0) === 0
          ? Array.from({ length: 100 }, (_, index) =>
              sampleTranscription(`filler-${index}`),
            )
          : [claimed],
      );

      resumeAllInterruptedPostProcessEditRetries();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      expect(listTranscriptions).toHaveBeenCalledTimes(2);
      expect(listTranscriptions).toHaveBeenNthCalledWith(2, {
        limit: 100,
        offset: 100,
      });
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      expect(updateTranscription).toHaveBeenCalledWith(
        expect.objectContaining({ id: claimed.id }),
        expect.any(Object),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("records the attempt without running when the claim lost its style context", async () => {
    vi.useFakeTimers();
    try {
      // A claim written before the context columns existed cannot say which
      // tone or language its pass was owed under.
      const row = {
        ...sampleTranscription("context-free-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      // Restyling with the currently selected style would write a different
      // style over the raw transcript, so the claim is settled without a run.
      expect(transcribeAudio).not.toHaveBeenCalled();
      expect(updateTranscription).toHaveBeenCalledWith(
        expect.objectContaining({ id: row.id, postProcessFailed: true }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles a claim whose recorded context is gone by the back-off", async () => {
    vi.useFakeTimers();
    const random = pinJitterToMaximum();
    try {
      const row = {
        ...sampleTranscription("context-lost-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 2,
        postProcessEditAutoRetryUsed: null,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      transcribeAudio.mockResolvedValue({
        rawTranscript: RAW_ASR,
        sanitizedTranscript: RAW_ASR,
        warnings: [],
        metadata: {},
      });
      postProcessTranscript.mockResolvedValue({
        transcript: RAW_ASR,
        warnings: ["one edit could not be applied"],
        metadata: {
          postProcessFailed: false,
          postProcessFallback: true,
          postProcessEditFailed: true,
          postProcessEditFailureCount: 3,
        },
      });

      // A third failure claims the row with the run's style context recorded.
      await retranscribeTranscriptionWithRecovery({
        transcriptionId: row.id,
      });
      await vi.advanceTimersByTimeAsync(0);

      // The claimed row then reads back without its recorded context, which
      // is the state a claim written before the context columns existed is
      // stuck in: the columns never carry a value to restore.
      const claimed = getAppState().transcriptionById[row.id];
      if (!claimed) throw new Error("claim must be registered in state");
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = {
          ...claimed,
          postProcessEditRetryToneId: null,
          postProcessEditRetryLanguageCode: null,
        };
      });

      // The delivery must not restyle under whatever is selected by then. It
      // settles the claim instead, so the raw transcript survives and no
      // later launch delivers the same claim again.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      expect(updateTranscription).toHaveBeenCalledTimes(3);
      expect(updateTranscription.mock.calls[2]?.[0]).toMatchObject({
        id: row.id,
        postProcessFailed: true,
      });
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("leaves a claimed row alone once its pass has reported back", async () => {
    vi.useFakeTimers();
    try {
      const row = {
        ...sampleTranscription("claim-reported"),
        postProcessEditFailed: true,
        // The pass that claimed this row already failed again, which is what a
        // higher count records. Resuming it here would be a second pass.
        postProcessEditFailureCount: 4,
        postProcessEditAutoRetryUsed: true,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      expect(transcribeAudio).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("records an interrupted attempt that never reached post-processing", async () => {
    vi.useFakeTimers();
    try {
      const row = {
        ...sampleTranscription("interrupted-audio"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryToneId: "",
        postProcessEditRetryLanguageCode: "",
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      // The audio itself is gone, so the pass fails before post-processing has
      // anything to write. Without the record below, every later launch would
      // deliver the same claim again.
      loadTranscriptionAudio.mockRejectedValueOnce(new Error("no audio"));

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      expect(transcribeAudio).not.toHaveBeenCalled();
      expect(updateTranscription).toHaveBeenCalledWith(
        expect.objectContaining({ id: row.id, postProcessFailed: true }),
      );
      expect(getAppState().transcriptionById[row.id]?.postProcessFailed).toBe(
        true,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not deliver a claim whose attempt is already recorded", async () => {
    vi.useFakeTimers();
    try {
      const row = {
        ...sampleTranscription("attempt-recorded"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessFailed: true,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      expect(transcribeAudio).not.toHaveBeenCalled();
      expect(updateTranscription).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not record a failure while another caller's pass is in flight", async () => {
    vi.useFakeTimers();
    let failLoad: ((error: Error) => void) | undefined;
    try {
      const row = {
        ...sampleTranscription("duplicate-resume"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 3,
        postProcessEditAutoRetryUsed: true,
        postProcessEditRetryToneId: "",
        postProcessEditRetryLanguageCode: "",
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      // The first resume starts a pass that stays in flight, which is the
      // window a second surface loading the same claimed row lands in. The
      // load runs under a write lease, so teardown rejects it to release the
      // lease; a lease left held would stall every later clear-gated test.
      loadTranscriptionAudio.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            failLoad = (error) => reject(error);
          }),
      );

      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);
      resumeInterruptedPostProcessEditRetries([row]);
      await vi.advanceTimersByTimeAsync(0);

      // Only the first caller started a pass. The second must not mark the
      // row failed while that pass is still running: if the app quits in that
      // window the claim reads as delivered and the pass is lost for good.
      expect(loadTranscriptionAudio).toHaveBeenCalledTimes(1);
      expect(updateTranscription).not.toHaveBeenCalledWith(
        expect.objectContaining({ postProcessFailed: true }),
      );
    } finally {
      failLoad?.(new Error("test teardown"));
      vi.useRealTimers();
    }
  });

  it("does not record a failure for a claim the scheduler is still waiting on", async () => {
    vi.useFakeTimers();
    const random = pinJitterToMaximum();
    try {
      const row = {
        ...sampleTranscription("scheduler-owned-claim"),
        postProcessEditFailed: true,
        postProcessEditFailureCount: 2,
        postProcessEditAutoRetryUsed: null,
      };
      produceAppState((draft) => {
        draft.transcriptionById[row.id] = row;
        draft.transcriptions.transcriptionIds = [row.id];
      });
      transcribeAudio.mockResolvedValue({
        rawTranscript: RAW_ASR,
        sanitizedTranscript: RAW_ASR,
        warnings: [],
        metadata: {},
      });
      postProcessTranscript.mockResolvedValue({
        transcript: RAW_ASR,
        warnings: ["one edit could not be applied"],
        metadata: {
          postProcessFailed: false,
          postProcessFallback: true,
          postProcessEditFailed: true,
          postProcessEditFailureCount: 3,
        },
      });

      // A third failure claims the row and enters its back-off wait.
      await retranscribeTranscriptionWithRecovery({
        transcriptionId: row.id,
      });
      await vi.advanceTimersByTimeAsync(0);

      // The claim is durable but the pass has not run. A History refresh
      // must not spend it while the scheduler owns the row.
      const claimed = getAppState().transcriptionById[row.id];
      if (!claimed) throw new Error("claim must be registered in state");
      resumeInterruptedPostProcessEditRetries([claimed]);
      await vi.advanceTimersByTimeAsync(0);
      expect(updateTranscription).not.toHaveBeenCalledWith(
        expect.objectContaining({ postProcessFailed: true }),
      );

      // The scheduler still owns the row and delivers after the wait.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(transcribeAudio).toHaveBeenCalledTimes(2);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("still keeps the polished transcript when a reply came back unusable", async () => {
    // The other run that sets the same flag: the request succeeded and the
    // answer was dropped, so the text this run holds is raw ASR and the row must
    // keep what it already had.
    seedStyledRow("unusable-answer", POLISHED);
    mockUnstyledPostProcess(
      { postProcessFailed: false, postProcessFallback: true },
      [VALIDATION_WARNING],
    );

    await retranscribeTranscription({ transcriptionId: "unusable-answer" });

    expect(updateTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        transcript: POLISHED,
        rawTranscript: RAW_ASR,
        postProcessFallback: true,
      }),
      expect.any(Object),
    );
    expect(showSnackbar).toHaveBeenCalledWith(
      UNREADABLE_COPY,
      expect.objectContaining({ mode: "info" }),
    );
  });
});

describe("importAudioFile post-processing feedback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetState();
    importAudioFileMock.mockResolvedValue({
      samples: [0.1, 0.2],
      sampleRate: 16000,
    });
    transcribeAudio.mockResolvedValue({
      rawTranscript: "um imported audio",
      sanitizedTranscript: "um imported audio",
      warnings: [],
      metadata: {},
    });
    storeTranscription.mockResolvedValue({
      transcription: sampleTranscription("imported"),
    });
  });

  const setPostProcessResult = (
    metadata: PostProcessMetadata,
    warnings: string[] = [],
  ) => {
    postProcessTranscript.mockResolvedValue({
      transcript: "Imported transcript",
      warnings,
      metadata,
    });
  };

  it("explains a provider failure and offers settings after local styling", async () => {
    setPostProcessResult({
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
    });

    await expect(runImportAudioFile({ toneId: "default" })).resolves.toBe(true);

    expect(showSnackbar).toHaveBeenCalledWith(
      ONLINE_QUOTA_FALLBACK_COPY,
      expect.objectContaining({
        mode: "info",
        action: expect.objectContaining({ label: "Fix" }),
      }),
    );
  });

  it("combines local-fallback and fast-style truncation feedback", async () => {
    setPostProcessResult({
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.quotaOrPayment,
      fastStyleTruncatedChars: 42,
    });

    await expect(runImportAudioFile({ toneId: "default" })).resolves.toBe(true);

    expect(showSnackbar).toHaveBeenCalledWith(
      `${ONLINE_QUOTA_FALLBACK_COPY} ${FAST_STYLE_AUDIO_TAIL_COPY}`,
      expect.objectContaining({
        mode: "info",
        action: expect.objectContaining({ label: "Fix" }),
      }),
    );
  });

  it("preserves the History action when failure and truncation feedback are combined", async () => {
    setPostProcessResult({
      postProcessFailed: true,
      postProcessFallback: false,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
      fastStyleTruncatedChars: 42,
    });

    await runImportAudioFile({ toneId: "default" });

    expect(showSnackbar).toHaveBeenCalledWith(
      `${PROVIDER_LIMIT_SAVED_COPY} ${FAST_STYLE_AUDIO_TAIL_COPY}`,
      expect.objectContaining({
        mode: "error",
        action: expect.objectContaining({ label: "Open history" }),
      }),
    );
  });

  it("warns when imported fast styling leaves the audio tail unstyled", async () => {
    setPostProcessResult({ fastStyleTruncatedChars: 42 });

    await expect(runImportAudioFile({ toneId: "default" })).resolves.toBe(true);

    expect(showSnackbar).toHaveBeenCalledWith(
      FAST_STYLE_AUDIO_TAIL_COPY,
      expect.objectContaining({ mode: "info", action: undefined }),
    );
  });

  it("reports a complete styling failure and offers History", async () => {
    setPostProcessResult({
      postProcessFailed: true,
      postProcessFallback: false,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });

    await runImportAudioFile({ toneId: "default" });

    expect(showSnackbar).toHaveBeenCalledWith(
      PROVIDER_LIMIT_SAVED_COPY,
      expect.objectContaining({
        mode: "error",
        action: expect.objectContaining({ label: "Open history" }),
      }),
    );
  });

  it("says the transcript is gone when the store rejected a failed import", async () => {
    setPostProcessResult({
      postProcessFailed: true,
      postProcessFallback: false,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });
    // Persistence is allowed here, so the rejected row is not replaced by an
    // incognito memory record and the transcript exists nowhere: promising it
    // for "this session" would send the user looking for a row that is gone.
    storeTranscription.mockResolvedValue({ transcription: null });

    await runImportAudioFile({ toneId: "default" });

    expect(showSnackbar).toHaveBeenCalledWith(
      PROVIDER_LIMIT_UNSAVED_COPY,
      expect.objectContaining({ mode: "error", action: undefined }),
    );
  });

  it("says the transcript is gone when the store rejected a fallback import", async () => {
    setPostProcessResult({
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });
    storeTranscription.mockResolvedValue({ transcription: null });

    await runImportAudioFile({ toneId: "default" });

    // Persistence was allowed and the write still produced no row, so the
    // locally styled text exists nowhere and "applied instead" must not run.
    expect(showSnackbar).toHaveBeenCalledWith(
      PROVIDER_LIMIT_UNSAVED_COPY,
      expect.objectContaining({ mode: "error", action: undefined }),
    );
  });

  it("leaves no session row when a local-data clear blocks the memory write", async () => {
    setPostProcessResult({
      postProcessFailed: true,
      postProcessFallback: false,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });
    const state = structuredClone(INITIAL_APP_STATE);
    state.userPrefs = createDefaultPreferences();
    state.userPrefs.incognitoModeEnabled = true;
    setAppState(state, true);
    storeTranscription.mockResolvedValue({ transcription: null, wordCount: 0 });

    let releaseClear: (() => void) | undefined;
    const clearing = beginLocalDataClear().then((release) => {
      releaseClear = release;
      return release;
    });

    try {
      await vi.waitFor(
        () => {
          expect(releaseClear).toBeDefined();
        },
        { timeout: 1500 },
      );

      await runImportAudioFile({ toneId: "default" });

      // The clear owns the write gate, so the memory row is never created,
      // the list stays empty, and the wording cannot claim the transcript
      // for this session.
      expect(getAppState().transcriptions.transcriptionIds).toEqual([]);
      expect(showSnackbar).toHaveBeenCalledWith(
        PROVIDER_LIMIT_UNSAVED_COPY,
        expect.objectContaining({ mode: "error", action: undefined }),
      );
    } finally {
      if (!releaseClear) releaseClear = await clearing;
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  });

  it("lists the incognito import memory record where History renders", async () => {
    setPostProcessResult({});
    const state = structuredClone(INITIAL_APP_STATE);
    state.userPrefs = createDefaultPreferences();
    state.userPrefs.incognitoModeEnabled = true;
    setAppState(state, true);
    storeTranscription.mockResolvedValue({ transcription: null, wordCount: 0 });

    await runImportAudioFile({ toneId: "default" });

    // The History page and the recent list render from transcriptionIds, so
    // the memory record must appear there for the session-availability
    // wording to point at text the user can actually find.
    const after = getAppState();
    const [id] = after.transcriptions.transcriptionIds;
    expect(id).toBeTypeOf("string");
    expect(after.transcriptionById[id]?.transcript).toBe("Imported transcript");
  });

  it("does not promise History for a failed import in incognito mode", async () => {
    setPostProcessResult({
      postProcessFailed: true,
      postProcessFallback: false,
      postProcessError: POST_PROCESS_ERROR_CATEGORY.providerLimit,
    });
    const state = structuredClone(INITIAL_APP_STATE);
    state.userPrefs = createDefaultPreferences();
    state.userPrefs.incognitoModeEnabled = true;
    setAppState(state, true);
    storeTranscription.mockResolvedValue({ transcription: null, wordCount: 0 });

    await runImportAudioFile({ toneId: "default" });

    // The incognito import still records a memory row, so the session wording
    // stays true while History stays out of it.
    expect(showSnackbar).toHaveBeenCalledWith(
      PROVIDER_LIMIT_SESSION_COPY,
      expect.objectContaining({ mode: "error", action: undefined }),
    );
  });

  it("says the transcript is gone when the store rejected an unusable import reply", async () => {
    setPostProcessResult({
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: null,
    });
    storeTranscription.mockResolvedValue({ transcription: null });

    await runImportAudioFile({ toneId: "default" });

    expect(showSnackbar).toHaveBeenCalledWith(
      UNUSABLE_IMPORT_UNSAVED_COPY,
      expect.objectContaining({ mode: "info", action: undefined }),
    );
  });

  it("does not promise History for truncated imported audio in incognito mode", async () => {
    setPostProcessResult({ fastStyleTruncatedChars: 42 });
    const state = structuredClone(INITIAL_APP_STATE);
    state.userPrefs = createDefaultPreferences();
    state.userPrefs.incognitoModeEnabled = true;
    setAppState(state, true);
    storeTranscription.mockResolvedValue({ transcription: null, wordCount: 0 });

    await expect(runImportAudioFile({ toneId: "default" })).resolves.toBe(true);

    expect(showSnackbar).toHaveBeenCalledWith(
      FAST_STYLE_NO_HISTORY_COPY,
      expect.objectContaining({ mode: "info", action: undefined }),
    );
  });

  it("does not promise History for an unusable imported reply in incognito mode", async () => {
    setPostProcessResult({
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: null,
    });
    const state = structuredClone(INITIAL_APP_STATE);
    state.userPrefs = createDefaultPreferences();
    state.userPrefs.incognitoModeEnabled = true;
    setAppState(state, true);
    storeTranscription.mockResolvedValue({ transcription: null, wordCount: 0 });

    await runImportAudioFile({ toneId: "default" });

    expect(showSnackbar).toHaveBeenCalledWith(
      "The online styling reply was unusable. The original transcript is available in this session, but was not saved in History.",
      expect.objectContaining({ mode: "info", action: undefined }),
    );
  });

  it("uses the original transcript when an online reply is unusable", async () => {
    setPostProcessResult({
      postProcessFailed: false,
      postProcessFallback: true,
      postProcessError: null,
    });

    await runImportAudioFile({ toneId: "default" });

    expect(showSnackbar).toHaveBeenCalledWith(
      "The original transcript was saved because the online styling reply was unusable.",
      expect.objectContaining({ mode: "info" }),
    );
    expect(showSnackbar.mock.calls.at(-1)?.[0]).not.toContain("local style");
  });
});

describe("the unstyled retranscription guard", () => {
  it.each([
    ["a provider failure", { postProcessFailed: true }],
    ["an edit failure", { postProcessEditFailed: true }],
    ["an unsupported Local result", { postProcessUnsupportedLocal: true }],
    ["a fallback with no error", { postProcessFallback: true }],
  ])("treats %s as unstyled", (_label, metadata) => {
    expect(isUnstyledPostProcess(metadata)).toBe(true);
  });

  it("treats a fallback that recorded an error as styled", () => {
    expect(
      isUnstyledPostProcess({
        postProcessFallback: true,
        postProcessError: "x",
      }),
    ).toBe(false);
  });

  it("keeps the stored transcript when the run was unstyled", () => {
    const previous = {
      ...sampleTranscription("row-1"),
      transcript: "Polished text.",
    };
    expect(resolveRetranscribedText(previous, "raw asr", true)).toBe(
      "Polished text.",
    );
  });

  it("takes the new transcript when the run was styled", () => {
    const previous = {
      ...sampleTranscription("row-2"),
      transcript: "Old text.",
    };
    expect(resolveRetranscribedText(previous, "new text", false)).toBe(
      "new text",
    );
  });

  it("replaces raw text from a run that never styled it", () => {
    // The old take was in the wrong language, so it was stored raw. Keeping it
    // would throw away the correction the retranscription just produced.
    const previous = {
      ...sampleTranscription("row-4"),
      transcript: "falscher sprache text",
      postProcessMode: "none" as const,
    };
    expect(resolveRetranscribedText(previous, "corrected text", true)).toBe(
      "corrected text",
    );
  });

  it("keeps a saved correction on a row that never styled its run", () => {
    // `saveCorrectedTranscript` rewrites the text and leaves the mode alone, so
    // the correction on a raw row still reads as mode `none`. Replacing it with
    // the new ASR would throw the person's edit away.
    const previous = {
      ...sampleTranscription("row-7"),
      transcript: "Alpha beta, corrected by hand.",
      sanitizedTranscript: "alpha beta corrected by voice",
      postProcessMode: "none" as const,
    };
    expect(resolveRetranscribedText(previous, "raw asr", true)).toBe(
      "Alpha beta, corrected by hand.",
    );
  });

  it("replaces raw text that matches the run's own sanitized output", () => {
    const previous = {
      ...sampleTranscription("row-8"),
      transcript: "unstyled text",
      sanitizedTranscript: "unstyled text",
      postProcessMode: "none" as const,
    };
    expect(resolveRetranscribedText(previous, "corrected text", true)).toBe(
      "corrected text",
    );
  });

  it("replaces raw text from a run whose styling failed", () => {
    const previous = {
      ...sampleTranscription("row-5"),
      transcript: "unstyled text",
      postProcessFailed: true,
    };
    expect(resolveRetranscribedText(previous, "corrected text", true)).toBe(
      "corrected text",
    );
  });

  it("keeps styled text from a run that fell back and recorded the error", () => {
    const previous = {
      ...sampleTranscription("row-6"),
      transcript: "Styled fallback text.",
      postProcessMode: "fast" as const,
      postProcessFallback: true,
      postProcessError: "rate-limited",
    };
    expect(resolveRetranscribedText(previous, "raw asr", true)).toBe(
      "Styled fallback text.",
    );
  });

  it("takes the new transcript when the row held only blanks", () => {
    const previous = { ...sampleTranscription("row-3"), transcript: "   " };
    expect(resolveRetranscribedText(previous, "raw asr", true)).toBe("raw asr");
  });

  it("keeps the baseline when a retry retains the manual correction", () => {
    const previous = {
      ...sampleTranscription("row-9"),
      transcript: "Hello.",
      sanitizedTranscript: "hello",
      postProcessMode: "none" as const,
    };
    expect(resolveRetranscribedBaseline(previous, "Hello.", true)).toBe(
      "hello",
    );
  });

  it("keeps a manual correction across repeated unstyled retries", () => {
    const previous = {
      ...sampleTranscription("row-10"),
      transcript: "Hello.",
      sanitizedTranscript: "hello",
      postProcessMode: "none" as const,
    };
    const afterFirst = {
      ...previous,
      transcript: resolveRetranscribedText(previous, "Hello.", true),
      sanitizedTranscript: resolveRetranscribedBaseline(
        previous,
        "Hello.",
        true,
      ),
    };
    expect(afterFirst.transcript).toBe("Hello.");
    expect(afterFirst.sanitizedTranscript).toBe("hello");
    expect(resolveRetranscribedText(afterFirst, "Hello there.", true)).toBe(
      "Hello.",
    );
  });

  it("takes the new baseline when the row takes the new text", () => {
    const previous = {
      ...sampleTranscription("row-11"),
      transcript: "unstyled text",
      sanitizedTranscript: "unstyled text",
      postProcessMode: "none" as const,
    };
    expect(resolveRetranscribedBaseline(previous, "corrected text", true)).toBe(
      "corrected text",
    );
  });
});
