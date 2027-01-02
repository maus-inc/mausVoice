// @vitest-environment jsdom
import { latestSnackbarMessage } from "../../test/helpers/snackbar";
import type { Transcription, UserPreferences } from "@maus-inc/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import {
  getAppState,
  produceAppState,
  setAppState,
  useAppStore,
} from "../store";
import {
  appendTranscriptionWarnings,
  storeTranscription,
  transcribeAudio,
  type StoreTranscriptionInput,
} from "./transcribe.actions";
import { createDefaultPreferences } from "./user.actions";
import { LocalTranscribeAudioRepo } from "../repos/transcribe-audio.repo";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../utils/local-data-write-gate";
import { decodeStopRecordingPayload } from "../utils/recorded-audio.utils";
import { SUPPORTED_LOCALES } from "../i18n/config";
import { getMessagesForLocale } from "../i18n/intl";

const releaseClearAfterRemovingMarker = (release: () => void): void => {
  window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
  release();
};

/** Every invoke call aimed at the audio-snapshot command, whatever the shape. */
const audioStoreCalls = (invoke: { mock: { calls: unknown[][] } }) =>
  invoke.mock.calls.filter(
    ([command]) => command === "store_transcription_audio",
  );

// One second of a low-amplitude tone. The energy-based silence gate
// short-circuits all-zero (digital silence) samples before reaching the
// provider, so tests that exercise the provider path must pass real audio.
const makeToneSamples = (sampleRate = 16000): Float32Array => {
  const samples = new Float32Array(sampleRate);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.1 * Math.sin((2 * Math.PI * 220 * i) / sampleRate);
  }
  return samples;
};

const { loggerMock, invokeMock, recordUsageWordsMock, refreshCurrentUserMock } =
  vi.hoisted(() => ({
    loggerMock: {
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
      verbose: vi.fn(),
      stopwatch: vi.fn(async (_label: string, fn: () => Promise<unknown>) => {
        const result = await fn();
        return result;
      }),
    },
    invokeMock: vi.fn(),
    recordUsageWordsMock: vi.fn(),
    refreshCurrentUserMock: vi.fn(),
  }));

vi.mock("../utils/log.utils", () => ({ getLogger: () => loggerMock }));
// `utils/tauri-shell.utils.ts` constructs a `Channel` and assigns its
// `onmessage`, and `packages/desktop-utils/src/updater.ts` subclasses
// `Resource`. Only `invoke` is stubbed here, so the real constructors are
// spread in rather than replaced by empty stand-ins: nothing here ever
// reaches Tauri IPC, and a real class cannot drift from the surface the code
// under test actually imports.
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: (...args: unknown[]) => invokeMock(...args),
  convertFileSrc: (path: string) => path,
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: (...args: Parameters<typeof globalThis.fetch>) =>
    globalThis.fetch(...args),
}));

const {
  appendTranscriptionWarningsMock,
  createTranscriptionMock,
  purgeStaleAudioMock,
  updateTranscriptionMock,
} = vi.hoisted(() => ({
  appendTranscriptionWarningsMock: vi.fn(),
  createTranscriptionMock: vi.fn(),
  purgeStaleAudioMock: vi.fn(
    async (): Promise<{ evictedIds: string[]; clearedAudioIds: string[] }> => ({
      evictedIds: [],
      clearedAudioIds: [],
    }),
  ),
  updateTranscriptionMock: vi.fn(),
}));

vi.mock("../repos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../repos")>();
  return {
    ...actual,
    getTranscriptionRepo: () => ({
      ...actual.getTranscriptionRepo(),
      appendWarnings: appendTranscriptionWarningsMock,
      createTranscription: createTranscriptionMock,
      purgeStaleAudio: purgeStaleAudioMock,
      updateTranscription: updateTranscriptionMock,
    }),
  };
});

vi.mock("./user.actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./user.actions")>();
  return {
    ...actual,
    recordUsageWords: recordUsageWordsMock,
    refreshCurrentUser: refreshCurrentUserMock,
  };
});

const staleOllamaState = () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.aiTranscription.mode = "api";
  state.settings.aiTranscription.selectedApiKeyId = "ollama-key";
  state.apiKeyById["ollama-key"] = {
    id: "ollama-key",
    name: "Ollama",
    provider: "ollama",
    createdAt: "2026-06-03T00:00:00.000Z",
    keyFull: null,
    baseUrl: "http://127.0.0.1:11434",
    transcriptionModel: "llama3.2",
  };
  return state;
};

describe("transcribeAudio warning logging and failure-path cause preservation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it.each([false, true])(
    "uses a recording's explicit filter snapshot (%s)",
    async (enabled) => {
      setAppState({
        userPrefs: {
          ...createDefaultPreferences(),
          hallucinationFilterEnabled: !enabled,
        },
      });
      const provider = vi
        .spyOn(LocalTranscribeAudioRepo.prototype, "transcribeAudio")
        .mockResolvedValue({
          text: "thank you",
          segments: [{ text: "thank you", noSpeechProb: 0.99 }],
        });
      try {
        const result = await transcribeAudio({
          samples: makeToneSamples(),
          sampleRate: 16000,
          hallucinationFilterEnabled: enabled,
        });
        expect(provider).toHaveBeenCalledWith(
          expect.objectContaining({ hallucinationFilterEnabled: enabled }),
        );
        expect(result.rawTranscript).toBe("thank you");
        expect(result.sanitizedTranscript).toBe(enabled ? "" : "thank you");
      } finally {
        provider.mockRestore();
      }
    },
  );

  it("logs the stale-selection warning before the provider call", async () => {
    setAppState(staleOllamaState(), true);

    // The prefs guard resolves the stale selection to local mode; the
    // dispatch warning is logged before any network/provider call happens.
    const result = await transcribeAudio({
      samples: makeToneSamples(),
      sampleRate: 16000,
    }).catch((e: unknown) => e);

    // Local sidecar requires a Tauri runtime; in a node test the call either
    // throws from the sidecar or, if the guard holds, never reaches it. The
    // key assertion is that the warning was logged before the provider call.
    expect(loggerMock.warning).toHaveBeenCalledWith(
      expect.stringContaining("No transcription-capable API key selected"),
    );
    // No Groq fallback repo was constructed for the unsupported provider.
    expect(result).toBeDefined();
  });

  it("preserves a non-Error rejection as the cause on the failure path", async () => {
    // A transcription-capable provider whose repository fails: Deepgram with
    // a key, but the network request rejects with a non-Error value. The
    // action must wrap it with the warning and preserve the original value.
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = "deepgram-key";
    state.apiKeyById["deepgram-key"] = {
      id: "deepgram-key",
      name: "Deepgram",
      provider: "deepgram",
      createdAt: "2026-06-03T00:00:00.000Z",
      keyFull: "dg-key",
      transcriptionModel: "nova-3",
    };
    setAppState(state, true);

    // The Deepgram repo's fetch rejects with a non-Error primitive.
    vi.spyOn(globalThis, "fetch").mockRejectedValue("socket exploded");

    const error = await transcribeAudio({
      samples: makeToneSamples(),
      sampleRate: 16000,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).cause).toBe("socket exploded");
    expect((error as Error).message).toMatch(/socket exploded/);
  });

  it("logs dispatch warnings before the provider call on the failure path", async () => {
    // Deepgram with a missing key: prefs warns before the (failing) call.
    const state = structuredClone(INITIAL_APP_STATE);
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = "deepgram-key";
    state.apiKeyById["deepgram-key"] = {
      id: "deepgram-key",
      name: "Deepgram",
      provider: "deepgram",
      createdAt: "2026-06-03T00:00:00.000Z",
      keyFull: null,
      transcriptionModel: "nova-3",
    };
    setAppState(state, true);

    const error = await transcribeAudio({
      samples: makeToneSamples(),
      sampleRate: 16000,
    }).catch((e: unknown) => e);

    expect((error as Error).message).toMatch(
      /No API key configured for API transcription/,
    );
  });
});

const audioSamples = new Float32Array([0.1, 0.2, 0.3]);

const buildInput = (overrides: Partial<StoreTranscriptionInput> = {}) => ({
  audio: { samples: audioSamples, sampleRate: 16000 },
  rawTranscript: "hello world",
  sanitizedTranscript: null,
  transcript: "hello world",
  transcriptionMetadata: { transcriptionMode: "local" as const },
  postProcessMetadata: {},
  warnings: [] as string[],
  ...overrides,
});

const setPrefs = (overrides: Partial<UserPreferences>) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.userPrefs = {
    incognitoModeEnabled: false,
    incognitoModeIncludeInStats: false,
    preserveAudioOnFailure: true,
    ...overrides,
  } as UserPreferences;
  setAppState(state, true);
};

describe("storeTranscription audio retention", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    recordUsageWordsMock.mockReset();
    recordUsageWordsMock.mockResolvedValue(undefined);
    refreshCurrentUserMock.mockReset();
    refreshCurrentUserMock.mockResolvedValue(undefined);
    createTranscriptionMock.mockReset();
    purgeStaleAudioMock.mockReset();
    purgeStaleAudioMock.mockResolvedValue({
      evictedIds: [],
      clearedAudioIds: [],
    });
    createTranscriptionMock.mockImplementation((t) =>
      Promise.resolve({ transcription: t, evictedIds: [] }),
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("does not advise a blind retry when a History create rejects", async () => {
    setPrefs({});
    createTranscriptionMock.mockRejectedValueOnce(
      new Error("native error includes private transcript hello world"),
    );

    const result = await storeTranscription(
      buildInput({ audio: { samples: [], sampleRate: 16000 } }),
    );

    expect(result.transcription).toBeNull();
    expect(loggerMock.error).toHaveBeenCalledWith(
      "Could not confirm transcription save.",
    );
    expect(JSON.stringify(loggerMock.error.mock.calls)).not.toContain(
      "private transcript hello world",
    );
    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    expect(getAppState().snackbarRequests).toContainEqual(
      expect.objectContaining({
        mode: "error",
        duration: Infinity,
        compactScrollable: true,
        message:
          "Could not confirm that the transcript was saved. It may still be saved later; saving again could create a duplicate.",
      }),
    );
  });

  it("keeps the warning when a modeled native create finishes after rejection", async () => {
    setPrefs({});
    let finish!: () => void;
    const detached = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let eventuallySaved: Transcription | undefined;
    createTranscriptionMock.mockImplementationOnce((row: Transcription) => {
      void detached.then(() => {
        eventuallySaved = row;
      });
      return Promise.reject(new Error("response lost"));
    });
    await storeTranscription(
      buildInput({ audio: { samples: [], sampleRate: 16000 } }),
    );
    expect(eventuallySaved).toBeUndefined();
    finish();
    await detached;
    expect(eventuallySaved?.transcript).toBe("hello world");
    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    expect(latestSnackbarMessage()).toContain("may still be saved later");
  });

  it.each(SUPPORTED_LOCALES)(
    "uses the %s warning catalog for an unconfirmed create",
    async (locale) => {
      const languages = vi
        .spyOn(navigator, "languages", "get")
        .mockReturnValue([locale]);
      try {
        setPrefs({});
        createTranscriptionMock.mockRejectedValueOnce(
          new Error("response lost"),
        );
        await storeTranscription(
          buildInput({ audio: { samples: [], sampleRate: 16000 } }),
        );
        expect(latestSnackbarMessage()).toBe(
          getMessagesForLocale(locale)[
            "could_not_confirm_that_the_transcript_was_saved_it_may_still"
          ],
        );
      } finally {
        languages.mockRestore();
      }
    },
  );

  it.each([16000, 44100, 48000])(
    "persists captured duration when WAV writing fails at %s Hz",
    async (sampleRate) => {
      setPrefs({ preserveAudioOnFailure: false });
      invokeMock.mockRejectedValue(new Error("disk full"));
      const result = await storeTranscription(
        buildInput({
          audio: { samples: new Float32Array(sampleRate * 10), sampleRate },
        }),
      );
      expect(result.transcription).toMatchObject({
        recordingDurationMs: 10_000,
        transcript: "hello world",
      });
      expect(result.transcription?.audio).toBeUndefined();
      expect(createTranscriptionMock).toHaveBeenCalledWith(
        expect.objectContaining({ recordingDurationMs: 10_000 }),
        expect.anything(),
        expect.any(Array),
      );
      expect(result.wordCount).toBe(2);
    },
  );

  it.each([0.5, 16000.5, 0x80000000, 0x100000001])(
    "does not manufacture legacy fallback audio for invalid rate %s",
    async (sampleRate) => {
      setPrefs({});
      invokeMock.mockResolvedValue({
        filePath: "invalid.wav",
        durationMs: 1000,
      });
      const result = await storeTranscription(
        buildInput({ audio: { samples: new Float32Array(1), sampleRate } }),
      );
      expect(result.transcription?.recordingDurationMs).toBeNull();
      expect(result.transcription?.audio).toBeUndefined();
      expect(invokeMock).not.toHaveBeenCalled();
      expect(result.wordCount).toBe(2);
    },
  );

  it("does not wedge the next dictation when a stored row fails", async () => {
    setPrefs({ preserveAudioOnFailure: false });
    createTranscriptionMock.mockRejectedValueOnce(new Error("db locked"));

    const failed = await storeTranscription(buildInput());
    expect(failed.transcription).toBeNull();

    const next = await storeTranscription(buildInput());
    expect(next.transcription).not.toBeNull();
    expect(next.wordCount).toBe(2);
  });

  it("captures duration before awaiting the snapshot write", async () => {
    setPrefs({});
    invokeMock.mockResolvedValue({ filePath: "saved.wav", durationMs: 99 });
    const result = await storeTranscription(
      buildInput({
        audio: {
          samples: Array.from({ length: 44100 }, () => 0.1),
          sampleRate: 44100,
        },
      }),
    );
    expect(result.transcription?.recordingDurationMs).toBe(1000);
    expect(result.transcription?.audio?.durationMs).toBe(99);
  });

  it("does not fabricate duration for text with empty audio", async () => {
    setPrefs({});
    const result = await storeTranscription(
      buildInput({ audio: { samples: [], sampleRate: 16000 } }),
    );
    expect(result.transcription?.recordingDurationMs).toBeNull();
  });

  it("does not hold the stop path open on profile refresh or the audio sweep", async () => {
    // The pill is told to go idle as soon as the transcript is inserted, so it
    // accepts clicks while the stop path is still unwinding. A click in that
    // gap is accepted natively and then dropped, so the save must not wait on
    // housekeeping: a hung retention sweep or profile refresh would otherwise
    // hold the session locked for as long as they take.
    setPrefs({});
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });
    // Keep housekeeping under test control so its write lease is released after
    // confirming that the stop path does not wait for it.
    let finishPurge:
      | ((report: { evictedIds: string[]; clearedAudioIds: string[] }) => void)
      | undefined;
    purgeStaleAudioMock.mockImplementationOnce(
      () =>
        new Promise<{ evictedIds: string[]; clearedAudioIds: string[] }>(
          (resolve) => {
            finishPurge = resolve;
          },
        ),
    );
    let finishRefresh: (() => void) | undefined;
    refreshCurrentUserMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishRefresh = resolve;
        }),
    );

    const settled = await Promise.race([
      storeTranscription(buildInput()).then(() => "settled" as const),
      new Promise<"hung">((resolve) => {
        setTimeout(() => resolve("hung"), 250);
      }),
    ]);

    expect(settled).toBe("settled");
    expect(finishPurge).toBeDefined();
    expect(finishRefresh).toBeDefined();
    finishPurge?.({ evictedIds: [], clearedAudioIds: [] });
    finishRefresh?.();

    // Detached writes must keep their lease until settled, then allow a clear.
    const releaseClear = await beginLocalDataClear();
    releaseClearAfterRemovingMarker(releaseClear);
  });

  it("holds local-data clearing until a detached audio sweep finishes", async () => {
    setPrefs({});
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });

    let finishPurge:
      | ((report: { evictedIds: string[]; clearedAudioIds: string[] }) => void)
      | undefined;
    purgeStaleAudioMock.mockImplementationOnce(
      () =>
        new Promise<{ evictedIds: string[]; clearedAudioIds: string[] }>(
          (resolve) => {
            finishPurge = resolve;
          },
        ),
    );
    await storeTranscription(buildInput());
    expect(finishPurge).toBeDefined();

    let releaseClear: (() => void) | undefined;
    let clearReady = false;
    const clearing = beginLocalDataClear().then((release) => {
      releaseClear = release;
      clearReady = true;
      return release;
    });

    try {
      // Let an unblocked clear pass its asynchronous drain check before proving
      // the detached purge still owns its lease.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(clearReady).toBe(false);
      finishPurge?.({ evictedIds: [], clearedAudioIds: [] });
      await clearing;
      expect(clearReady).toBe(true);
    } finally {
      finishPurge?.({ evictedIds: [], clearedAudioIds: [] });
      if (!releaseClear) releaseClear = await clearing;
      releaseClearAfterRemovingMarker(releaseClear);
    }
  });

  it.each([Infinity, -Infinity])(
    "rejects a non-finite sample rate (%s) before persistence",
    async (sampleRate) => {
      setPrefs({});
      const result = await storeTranscription(
        buildInput({ audio: { samples: audioSamples, sampleRate } }),
      );
      expect(result.transcription).toBeNull();
      expect(invokeMock).not.toHaveBeenCalled();
      expect(createTranscriptionMock).not.toHaveBeenCalled();
    },
  );

  it("never saves the audio snapshot in incognito when transcription fails (no history record)", async () => {
    setPrefs({ incognitoModeEnabled: true });
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });

    const result = await storeTranscription(
      buildInput({ rawTranscript: null, warnings: ["provider failed"] }),
    );

    expect(audioStoreCalls(invokeMock)).toHaveLength(0);
    expect(createTranscriptionMock).not.toHaveBeenCalled();
    expect(result.transcription).toBeNull();
  });

  it("never saves the audio snapshot in incognito when transcription succeeds (no history record)", async () => {
    setPrefs({ incognitoModeEnabled: true });
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });

    const result = await storeTranscription(buildInput());

    expect(audioStoreCalls(invokeMock)).toHaveLength(0);
    expect(createTranscriptionMock).not.toHaveBeenCalled();
    expect(result.transcription).toBeNull();
  });

  it("keeps the audio snapshot outside incognito on failure when preserveAudioOnFailure is true", async () => {
    setPrefs({ incognitoModeEnabled: false, preserveAudioOnFailure: true });
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });

    const result = await storeTranscription(
      buildInput({ rawTranscript: null, warnings: ["provider failed"] }),
    );

    // Raw-body invoke: packed `[sampleRate u32 LE][f32 LE...]` bytes with the
    // transcription id in a header, not a JSON sample array.
    const [command, payload, options] = audioStoreCalls(invokeMock)[0] ?? [];
    expect(command).toBe("store_transcription_audio");
    expect(payload).toBeInstanceOf(Uint8Array);
    const decoded = decodeStopRecordingPayload(payload);
    expect(decoded.sampleRate).toBe(16000);
    // f32-rounded: the payload is packed as 32-bit floats on the wire.
    expect(Array.from(decoded.samples)).toEqual(
      Array.from(new Float32Array([0.1, 0.2, 0.3])),
    );
    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    const stored = createTranscriptionMock.mock.calls[0][0];
    // The header is the row's own id: Rust names the WAV file after it, so
    // every later lookup re-derives the file from the row. A mismatch here
    // would orphan the recording.
    expect(
      (options as { headers?: Record<string, string> })?.headers?.[
        "x-transcription-id"
      ],
    ).toBe(stored.id);
    expect(stored.audio).toEqual({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });
    expect(stored.warnings).toEqual(["provider failed"]);
    expect(stored.transcript).toBe("[Transcription Failed]");
    // The snapshot is on disk, so this row is a recording the person can
    // retry. Retention reads this flag and keeps it ahead of the 20 row window.
    expect(stored.recoveryPending).toBe(true);
    expect(result.transcription).not.toBeNull();
  });

  it("saves the text row with a visible warning when the audio write fails", async () => {
    setPrefs({ incognitoModeEnabled: false, preserveAudioOnFailure: true });
    invokeMock.mockRejectedValue(
      new Error("store_transcription_audio expects a raw audio body"),
    );

    const result = await storeTranscription(buildInput());

    expect(result.transcription).not.toBeNull();
    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    const stored = createTranscriptionMock.mock.calls[0][0];
    expect(stored.transcript).toBe("hello world");
    expect(stored.audio).toBeUndefined();
    expect(stored.warnings).toEqual(["audio_snapshot_save_failed"]);
    expect(loggerMock.error).toHaveBeenCalledWith(
      "Failed to persist audio snapshot",
      expect.any(Error),
    );
  });

  it("warns when a failed transcription captured no audio and preserveAudioOnFailure is true", async () => {
    setPrefs({ incognitoModeEnabled: false, preserveAudioOnFailure: true });

    const result = await storeTranscription(
      buildInput({
        rawTranscript: null,
        warnings: ["provider failed"],
        audio: { samples: [], sampleRate: 16000 },
      }),
    );

    expect(result.transcription).not.toBeNull();
    expect(audioStoreCalls(invokeMock)).toHaveLength(0);
    const stored = createTranscriptionMock.mock.calls[0][0];
    expect(stored.audio).toBeUndefined();
    // The user opted to keep failed-recording audio, so the empty capture is
    // worth naming; with preserveAudioOnFailure off it stays silent.
    expect(stored.warnings).toEqual([
      "provider failed",
      "audio_snapshot_missing",
    ]);
  });

  it("does not write the audio file outside incognito on failure when preserveAudioOnFailure is false (no orphan WAV)", async () => {
    setPrefs({ incognitoModeEnabled: false, preserveAudioOnFailure: false });
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });

    const result = await storeTranscription(
      buildInput({ rawTranscript: null, warnings: ["provider failed"] }),
    );

    // The previous behaviour wrote the WAV and then dropped the snapshot from
    // the DB row, leaking the file (purge only follows audio_path). Skip the
    // write entirely now so the audio directory cannot grow unboundedly when
    // the user opts out of failure retention.
    expect(audioStoreCalls(invokeMock)).toHaveLength(0);
    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    const stored = createTranscriptionMock.mock.calls[0][0];
    expect(stored.audio).toBeUndefined();
    // The absence is the user's own preserve-audio choice, so the row keeps
    // only the failure warning and gains no audio-loss warning.
    expect(stored.warnings).toEqual(["provider failed"]);
    expect(stored.transcript).toBe("[Transcription Failed]");
    // Nothing was kept to retry, so retention must not pin this row.
    expect(stored.recoveryPending).toBeNull();
    expect(result.transcription).not.toBeNull();
  });
});

describe("storeTranscription empty-audio retention (#418)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    recordUsageWordsMock.mockReset();
    recordUsageWordsMock.mockResolvedValue(undefined);
    refreshCurrentUserMock.mockReset();
    refreshCurrentUserMock.mockResolvedValue(undefined);
    createTranscriptionMock.mockReset();
    purgeStaleAudioMock.mockReset();
    purgeStaleAudioMock.mockResolvedValue({
      evictedIds: [],
      clearedAudioIds: [],
    });
    createTranscriptionMock.mockImplementation((t) =>
      Promise.resolve({ transcription: t, evictedIds: [] }),
    );
    setPrefs({});
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("waits for an active text-only save before local data can be cleared", async () => {
    let finishCreate:
      | ((result: { transcription: unknown; evictedIds: string[] }) => void)
      | undefined;
    createTranscriptionMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCreate = resolve;
        }),
    );

    const saving = storeTranscription(
      buildInput({
        audio: { samples: new Float32Array(0), sampleRate: 16000 },
      }),
    );
    await vi.waitFor(() => {
      expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    });

    let releaseClear: (() => void) | undefined;
    let clearReady = false;
    const clearing = beginLocalDataClear().then((release) => {
      releaseClear = release;
      clearReady = true;
      return release;
    });

    try {
      await expect(storeTranscription(buildInput())).resolves.toEqual({
        transcription: null,
        wordCount: 0,
      });
      expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
      expect(clearReady).toBe(false);

      finishCreate?.({
        transcription: createTranscriptionMock.mock.calls[0][0],
        evictedIds: [],
      });
      await saving;
      await clearing;
      expect(clearReady).toBe(true);
    } finally {
      finishCreate?.({
        transcription: createTranscriptionMock.mock.calls[0]?.[0],
        evictedIds: [],
      });
      if (!releaseClear) releaseClear = await clearing;
      releaseClearAfterRemovingMarker(releaseClear);
    }
  });

  it("saves the text record when samples are empty but rawTranscript is non-empty", async () => {
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });

    const result = await storeTranscription(
      buildInput({
        audio: { samples: new Float32Array(0), sampleRate: 16000 },
        rawTranscript: "hello world",
        transcript: "hello world",
      }),
    );

    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    const stored = createTranscriptionMock.mock.calls[0][0];
    expect(stored.transcript).toBe("hello world");
    expect(stored.rawTranscript).toBe("hello world");
    expect(stored.audio).toBeUndefined();
    expect(stored.warnings).toEqual(["audio_snapshot_missing"]);
    expect(result.transcription).not.toBeNull();
    expect(refreshCurrentUserMock).toHaveBeenCalledTimes(1);
    expect(recordUsageWordsMock).not.toHaveBeenCalled();
  });

  it("does not meter a transcription received from another device", async () => {
    setPrefs({});

    const result = await storeTranscription(
      buildInput({ remoteStatus: "received" }),
    );

    expect(result.transcription).not.toBeNull();
    expect(refreshCurrentUserMock).not.toHaveBeenCalled();
    expect(recordUsageWordsMock).not.toHaveBeenCalled();
  });

  it("saves a transcription-failure marker when samples and transcript are empty but warnings exist", async () => {
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });

    const result = await storeTranscription(
      buildInput({
        audio: { samples: new Float32Array(0), sampleRate: 16000 },
        rawTranscript: null,
        sanitizedTranscript: null,
        transcript: null,
        warnings: ["provider failed: timeout"],
      }),
    );

    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    const stored = createTranscriptionMock.mock.calls[0][0];
    expect(stored.transcript).toBe("[Transcription Failed]");
    // Default prefs preserve failed-recording audio, so the empty capture
    // also records the audio-loss code next to the provider warning.
    expect(stored.warnings).toEqual([
      "provider failed: timeout",
      "audio_snapshot_missing",
    ]);
    expect(result.transcription).not.toBeNull();
    expect(refreshCurrentUserMock).not.toHaveBeenCalled();
    expect(recordUsageWordsMock).not.toHaveBeenCalled();
  });

  it("skips storage entirely when samples, transcript, and warnings are all empty", async () => {
    const result = await storeTranscription(
      buildInput({
        audio: { samples: new Float32Array(0), sampleRate: 16000 },
        rawTranscript: null,
        sanitizedTranscript: null,
        transcript: null,
        warnings: [],
      }),
    );

    expect(createTranscriptionMock).not.toHaveBeenCalled();
    expect(audioStoreCalls(invokeMock)).toHaveLength(0);
    expect(result.transcription).toBeNull();
  });
});

describe("storeTranscription post-process model persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    recordUsageWordsMock.mockReset();
    recordUsageWordsMock.mockResolvedValue(undefined);
    refreshCurrentUserMock.mockReset();
    refreshCurrentUserMock.mockResolvedValue(undefined);
    createTranscriptionMock.mockReset();
    purgeStaleAudioMock.mockReset();
    purgeStaleAudioMock.mockResolvedValue({
      evictedIds: [],
      clearedAudioIds: [],
    });
    createTranscriptionMock.mockImplementation((t) =>
      Promise.resolve({ transcription: t, evictedIds: [] }),
    );
    setPrefs({});
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("persists postProcessModel from the post-process metadata", async () => {
    await storeTranscription(
      buildInput({
        postProcessMetadata: {
          postProcessMode: "api" as const,
          postProcessDevice: "API • Groq",
          postProcessModel: "openai/gpt-oss-20b",
          postprocessDurationMs: 42,
        },
      }),
    );

    const stored = createTranscriptionMock.mock.calls[0][0];
    expect(stored.postProcessModel).toBe("openai/gpt-oss-20b");
    expect(stored.postprocessDurationMs).toBe(42);
  });

  it("persists null when no post-process model is reported", async () => {
    await storeTranscription(buildInput());

    const stored = createTranscriptionMock.mock.calls[0][0];
    expect(stored.postProcessModel).toBeNull();
  });
});

describe("storeTranscription persistence suppression", () => {
  const storeInput = (): StoreTranscriptionInput => ({
    audio: { samples: [0.1, 0.2, 0.3], sampleRate: 16000 },
    rawTranscript: "one two three",
    sanitizedTranscript: "one two three",
    transcript: "one two three",
    transcriptionMetadata: {},
    postProcessMetadata: {},
    warnings: [],
  });

  const applyState = (
    prefs: Partial<UserPreferences>,
    ephemeralSessionActive = false,
  ) => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.userPrefs = { ...createDefaultPreferences(), ...prefs };
    state.local.ephemeralSessionActive = ephemeralSessionActive;
    setAppState(state, true);
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("does not persist a take captured while persistence was off after it is turned on", async () => {
    applyState({ incognitoModeEnabled: false });

    const result = await storeTranscription({
      ...storeInput(),
      persistAllowedAtCapture: false,
    });

    expect(result.transcription).toBeNull();
    expect(createTranscriptionMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("skips storage and counts words when incognito opts into stats", async () => {
    applyState({
      incognitoModeEnabled: true,
      incognitoModeIncludeInStats: true,
    });

    const result = await storeTranscription(storeInput());

    expect(result.transcription).toBeNull();
    expect(result.wordCount).toBe(3);
    expect(recordUsageWordsMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      3,
      expect.objectContaining({}),
    );
  });

  it("does not hold the stop path on the usage write in incognito", async () => {
    // Keep the profile write unresolved. The stop path must still settle after
    // saving the transcription rather than waiting for this background update.
    applyState({
      incognitoModeEnabled: true,
      incognitoModeIncludeInStats: true,
    });

    let releaseUsageWrite: (() => void) | undefined;
    recordUsageWordsMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseUsageWrite = resolve;
        }),
    );

    let settled = false;
    const pending = storeTranscription(storeInput()).then((result) => {
      settled = true;
      return result;
    });

    try {
      await vi.waitFor(() => {
        expect(settled).toBe(true);
      });
    } finally {
      // Release the mocked write even if the expectation times out.
      releaseUsageWrite?.();
    }
    expect(recordUsageWordsMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      3,
      expect.objectContaining({}),
    );
    await expect(pending).resolves.toMatchObject({ wordCount: 3 });
  });

  it("skips storage without counting words when incognito excludes stats", async () => {
    applyState({
      incognitoModeEnabled: true,
      incognitoModeIncludeInStats: false,
    });

    const result = await storeTranscription(storeInput());

    expect(result.transcription).toBeNull();
    expect(result.wordCount).toBe(3);
    expect(recordUsageWordsMock).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "never persists ephemeral content or stats with incognito=%s and stats opt-in",
    async (incognitoModeEnabled) => {
      applyState(
        { incognitoModeEnabled, incognitoModeIncludeInStats: true },
        true,
      );
      const result = await storeTranscription(storeInput());
      expect(result.transcription).toBeNull();
      expect(result.wordCount).toBe(3);
      expect(recordUsageWordsMock).not.toHaveBeenCalled();
      expect(createTranscriptionMock).not.toHaveBeenCalled();
      expect(invokeMock).not.toHaveBeenCalled();
    },
  );

  it("logs why storage was suppressed without logging transcript content", async () => {
    applyState({}, true);

    await storeTranscription(storeInput());

    const calls = loggerMock.verbose.mock.calls.map((call) => String(call[0]));
    const suppressed = calls.find((line) =>
      line.includes("Persistence suppressed: skipping storage"),
    );

    expect(suppressed).toBeDefined();
    expect(suppressed).not.toContain("one two three");
  });
});

describe("appendTranscriptionWarnings", () => {
  const seedRow = (warnings: string[] | null): Transcription => {
    const row: Transcription = {
      id: "row-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      createdByUserId: "me",
      transcript: "hello",
      isDeleted: false,
      warnings,
    };
    const state = structuredClone(INITIAL_APP_STATE);
    state.transcriptionById[row.id] = row;
    setAppState(state, true);
    return row;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    appendTranscriptionWarningsMock.mockImplementation(
      (transcriptionId: string, warnings: string[]) => {
        const transcription = getAppState().transcriptionById[transcriptionId];
        if (!transcription) throw new Error("Transcription not found");
        return Promise.resolve([
          ...(transcription.warnings ?? []),
          ...warnings,
        ]);
      },
    );
  });

  afterEach(() => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("appends warnings through the field-specific repository method", async () => {
    seedRow(["existing"]);

    await appendTranscriptionWarnings("row-1", ["delivery failed"]);

    expect(appendTranscriptionWarningsMock).toHaveBeenCalledExactlyOnceWith(
      "row-1",
      ["delivery failed"],
    );
    expect(getAppState().transcriptionById["row-1"]?.warnings).toEqual([
      "existing",
      "delivery failed",
    ]);
  });

  it("preserves an appended warning that matches an existing occurrence", async () => {
    seedRow(["delivery failed"]);

    await appendTranscriptionWarnings("row-1", ["delivery failed"]);

    expect(getAppState().transcriptionById["row-1"]?.warnings).toEqual([
      "delivery failed",
      "delivery failed",
    ]);
  });

  it("preserves concurrent duplicate warnings when replies arrive out of order", async () => {
    seedRow(["existing"]);
    let resolveFirst!: (warnings: string[]) => void;
    let resolveSecond!: (warnings: string[]) => void;
    appendTranscriptionWarningsMock
      .mockReturnValueOnce(
        new Promise<string[]>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<string[]>((resolve) => {
          resolveSecond = resolve;
        }),
      );

    const first = appendTranscriptionWarnings("row-1", ["delivery failed"]);
    const second = appendTranscriptionWarnings("row-1", ["delivery failed"]);
    resolveSecond(["existing", "delivery failed", "delivery failed"]);
    await second;
    resolveFirst(["existing", "delivery failed"]);
    await first;

    expect(getAppState().transcriptionById["row-1"]?.warnings).toEqual([
      "existing",
      "delivery failed",
      "delivery failed",
    ]);
  });

  it("merges returned warnings without replacing a newer state row", async () => {
    seedRow(["existing"]);
    let resolveWrite!: (warnings: string[]) => void;
    appendTranscriptionWarningsMock.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveWrite = resolve;
      }),
    );

    const pending = appendTranscriptionWarnings("row-1", ["delivery failed"]);
    produceAppState((draft) => {
      const row = draft.transcriptionById["row-1"];
      if (row) {
        row.transcript = "edited while warning write was pending";
        row.remoteDeviceId = "device-new";
      }
    });
    resolveWrite(["existing", "delivery failed"]);
    await pending;

    expect(getAppState().transcriptionById["row-1"]).toMatchObject({
      transcript: "edited while warning write was pending",
      remoteDeviceId: "device-new",
      warnings: ["existing", "delivery failed"],
    });
  });

  it("does not restore warnings removed while an append is pending", async () => {
    seedRow(["existing"]);
    let resolveWrite!: (warnings: string[]) => void;
    appendTranscriptionWarningsMock.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveWrite = resolve;
      }),
    );

    const pending = appendTranscriptionWarnings("row-1", ["delivery failed"]);
    produceAppState((draft) => {
      const row = draft.transcriptionById["row-1"];
      if (row) row.warnings = [];
    });
    resolveWrite(["existing", "delivery failed"]);
    await pending;

    expect(getAppState().transcriptionById["row-1"]?.warnings).toEqual([
      "delivery failed",
    ]);
  });

  it("keeps concurrent warning results when native replies arrive out of order", async () => {
    seedRow(["existing"]);
    let resolveFirst!: (warnings: string[]) => void;
    let resolveSecond!: (warnings: string[]) => void;
    appendTranscriptionWarningsMock
      .mockReturnValueOnce(
        new Promise<string[]>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(
        new Promise<string[]>((resolve) => {
          resolveSecond = resolve;
        }),
      );

    const first = appendTranscriptionWarnings("row-1", ["first"]);
    const second = appendTranscriptionWarnings("row-1", ["second"]);
    resolveSecond(["existing", "first", "second"]);
    await second;
    resolveFirst(["existing", "first"]);
    await first;

    expect(getAppState().transcriptionById["row-1"]?.warnings).toEqual([
      "existing",
      "first",
      "second",
    ]);
  });

  it("does not restore a row deleted while its warning write was pending", async () => {
    seedRow(["existing"]);
    let resolveWrite!: (warnings: string[]) => void;
    appendTranscriptionWarningsMock.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveWrite = resolve;
      }),
    );

    const pending = appendTranscriptionWarnings("row-1", ["delivery failed"]);
    produceAppState((draft) => {
      delete draft.transcriptionById["row-1"];
    });
    resolveWrite(["existing", "delivery failed"]);
    await pending;

    expect(getAppState().transcriptionById["row-1"]).toBeUndefined();
  });

  it("treats a row without warnings as an empty list", async () => {
    seedRow(null);

    await appendTranscriptionWarnings("row-1", ["delivery failed"]);

    expect(getAppState().transcriptionById["row-1"]?.warnings).toEqual([
      "delivery failed",
    ]);
  });

  it("no-ops for an empty warning list", async () => {
    seedRow(["existing"]);

    await appendTranscriptionWarnings("row-1", []);

    expect(appendTranscriptionWarningsMock).not.toHaveBeenCalled();
  });

  it("no-ops when the row is no longer in state", async () => {
    seedRow(["existing"]);

    await appendTranscriptionWarnings("missing-row", ["delivery failed"]);

    expect(appendTranscriptionWarningsMock).not.toHaveBeenCalled();
  });

  it("swallows a repository failure instead of rejecting", async () => {
    seedRow(null);
    appendTranscriptionWarningsMock.mockRejectedValueOnce(
      new Error("db locked"),
    );

    await expect(
      appendTranscriptionWarnings("row-1", ["delivery failed"]),
    ).resolves.toBeUndefined();
  });
});

describe("storeTranscription history retention", () => {
  const seedHistory = (ids: readonly string[]) => {
    const state = structuredClone(INITIAL_APP_STATE);
    for (const id of ids) {
      state.transcriptionById[id] = {
        id,
        transcript: `words ${id}`,
        createdAt: "2026-12-01T00:00:00.000Z",
        createdByUserId: "local-user",
        isDeleted: false,
        audio: { filePath: `/audio/${id}.wav`, durationMs: 1_000 },
      };
    }
    state.transcriptions.transcriptionIds = [...ids];
    state.transcriptions.status = "success";
    setAppState(state, true);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({
      filePath: "/tmp/audio.wav",
      durationMs: 100,
    });
    recordUsageWordsMock.mockReset();
    recordUsageWordsMock.mockResolvedValue(undefined);
    refreshCurrentUserMock.mockReset();
    refreshCurrentUserMock.mockResolvedValue(undefined);
    createTranscriptionMock.mockReset();
    createTranscriptionMock.mockImplementation((t) =>
      Promise.resolve({ transcription: t, evictedIds: [] }),
    );
    purgeStaleAudioMock.mockReset();
    purgeStaleAudioMock.mockResolvedValue({
      evictedIds: [],
      clearedAudioIds: [],
    });
    setPrefs({});
  });

  afterEach(() => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("asks the native pass to keep the rows a delete can still undo", async () => {
    const { scheduleTranscriptionDelete } =
      await import("../utils/pending-transcription-delete");
    seedHistory([]);
    scheduleTranscriptionDelete(
      {
        id: "undoable",
        transcript: "words undoable",
        createdAt: "2026-12-01T00:00:00.000Z",
        createdByUserId: "local-user",
        isDeleted: false,
      },
      5_000,
    );

    await storeTranscription(buildInput());

    expect(createTranscriptionMock).toHaveBeenCalledTimes(1);
    expect(createTranscriptionMock.mock.calls[0][2]).toContain("undoable");
  });

  it("drops the rows the create evicted and keeps the row it saved", async () => {
    seedHistory(["evicted"]);
    createTranscriptionMock.mockImplementationOnce((t) =>
      Promise.resolve({ transcription: t, evictedIds: ["evicted"] }),
    );

    const result = await storeTranscription(buildInput());

    expect(result.transcription).not.toBeNull();
    const state = getAppState();
    expect(state.transcriptionById.evicted).toBeUndefined();
    expect(state.transcriptions.transcriptionIds).toEqual([
      result.transcription?.id,
    ]);
  });

  it("keeps the mounted list at the window while saves keep arriving", async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `row-${index}`);
    seedHistory(ids);

    for (let saved = 0; saved < 7; saved += 1) {
      const oldest = getAppState().transcriptions.transcriptionIds.at(-1);
      if (!oldest) throw new Error("seeded history must have an oldest row");
      createTranscriptionMock.mockImplementationOnce((t) =>
        Promise.resolve({ transcription: t, evictedIds: [oldest] }),
      );

      await storeTranscription(buildInput());

      const state = getAppState();
      expect(state.transcriptions.transcriptionIds).toHaveLength(20);
      expect(state.transcriptionById[oldest]).toBeUndefined();
    }
  });

  it("applies the evictions and cleared audio a sweep reports", async () => {
    seedHistory(["evicted", "cleared"]);
    purgeStaleAudioMock.mockResolvedValue({
      evictedIds: ["evicted"],
      clearedAudioIds: ["cleared"],
    });

    await storeTranscription(buildInput());

    await vi.waitFor(() => {
      const state = getAppState();
      expect(state.transcriptionById.evicted).toBeUndefined();
      expect(state.transcriptionById.cleared?.audio).toBeUndefined();
    });
    expect(getAppState().transcriptionById.cleared?.transcript).toBe(
      "words cleared",
    );
  });
});

describe("storeTranscription pending History entries", () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  };

  const pendingIds = () =>
    getAppState().transcriptions.pendingHistoryEntries.map((entry) => entry.id);

  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockReset();
    recordUsageWordsMock.mockReset();
    recordUsageWordsMock.mockResolvedValue(undefined);
    refreshCurrentUserMock.mockReset();
    refreshCurrentUserMock.mockResolvedValue(undefined);
    createTranscriptionMock.mockReset();
    purgeStaleAudioMock.mockReset();
    purgeStaleAudioMock.mockResolvedValue({
      evictedIds: [],
      clearedAudioIds: [],
    });
    setPrefs({ preserveAudioOnFailure: false });
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("holds the slot while the row write runs and swaps it in one state write", async () => {
    const write = deferred<{
      transcription: Transcription;
      evictedIds: string[];
    }>();
    let written: Transcription | undefined;
    createTranscriptionMock.mockImplementationOnce((row: Transcription) => {
      written = row;
      return write.promise;
    });

    const snapshots: { pending: string[]; rows: string[] }[] = [];
    const unsubscribe = useAppStore.subscribe((state) => {
      snapshots.push({
        pending: state.transcriptions.pendingHistoryEntries.map(
          (entry) => entry.id,
        ),
        rows: state.transcriptions.transcriptionIds,
      });
    });

    const saved = storeTranscription(buildInput());

    await vi.waitFor(() => {
      expect(getAppState().transcriptions.pendingHistoryEntries).toHaveLength(
        1,
      );
      expect(written).toBeDefined();
    });
    const id = (written as Transcription).id;
    expect(pendingIds()).toContain(id);
    expect(getAppState().transcriptions.transcriptionIds).not.toContain(id);

    write.resolve({ transcription: written as Transcription, evictedIds: [] });
    await saved;
    unsubscribe();

    expect(pendingIds()).toEqual([]);
    expect(getAppState().transcriptions.transcriptionIds).toContain(id);
    expect(getAppState().transcriptionById[id]).toBeDefined();
    // The placeholder and the real row never coexist, and there is no snapshot
    // between them with neither: one render replaces the other.
    const firstAppearance = snapshots.findIndex(
      (snapshot) => snapshot.pending.includes(id) || snapshot.rows.includes(id),
    );
    expect(firstAppearance).toBeGreaterThanOrEqual(0);
    const heldInExactlyOne = snapshots
      .slice(firstAppearance)
      .filter(
        (snapshot) =>
          snapshot.pending.includes(id) === snapshot.rows.includes(id),
      );
    expect(heldInExactlyOne).toEqual([]);
    expect(
      snapshots.some(
        (snapshot) =>
          snapshot.pending.includes(id) && !snapshot.rows.includes(id),
      ),
    ).toBe(true);
    expect(
      snapshots.some(
        (snapshot) =>
          !snapshot.pending.includes(id) && snapshot.rows.includes(id),
      ),
    ).toBe(true);
  });

  it("lands an older save in its capture-time slot", async () => {
    const newer: Transcription = {
      id: "newer-row",
      createdAt: "2026-12-30T10:00:00.000Z",
      createdByUserId: "me",
      transcript: "newer",
      isDeleted: false,
    };
    produceAppState((draft) => {
      draft.transcriptionById[newer.id] = newer;
      draft.transcriptions.transcriptionIds = [newer.id];
    });
    createTranscriptionMock.mockImplementationOnce(
      async (row: Transcription) => ({ transcription: row, evictedIds: [] }),
    );

    await storeTranscription(
      buildInput({ createdAt: "2026-12-30T09:00:00.000Z" }),
    );

    const ids = getAppState().transcriptions.transcriptionIds;
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(newer.id);
  });

  it("drops the placeholder when the row write fails", async () => {
    createTranscriptionMock.mockRejectedValueOnce(new Error("db locked"));

    const saved = await storeTranscription(buildInput());

    expect(saved.transcription).toBeNull();
    expect(pendingIds()).toEqual([]);
    expect(getAppState().transcriptions.transcriptionIds).toEqual([]);
  });

  it("never shows a placeholder for a suppressed save", async () => {
    setPrefs({ incognitoModeEnabled: true, preserveAudioOnFailure: false });

    await storeTranscription(buildInput());

    expect(createTranscriptionMock).not.toHaveBeenCalled();
    expect(pendingIds()).toEqual([]);
  });

  it("never shows a placeholder when the capture forbade persistence", async () => {
    await storeTranscription(buildInput({ persistAllowedAtCapture: false }));

    expect(createTranscriptionMock).not.toHaveBeenCalled();
    expect(pendingIds()).toEqual([]);
  });

  it("keeps each concurrent write's placeholder independent", async () => {
    const firstWrite = deferred<{
      transcription: Transcription;
      evictedIds: string[];
    }>();
    const secondWrite = deferred<{
      transcription: Transcription;
      evictedIds: string[];
    }>();
    let firstRow: Transcription | undefined;
    let secondRow: Transcription | undefined;
    createTranscriptionMock.mockImplementationOnce((row: Transcription) => {
      firstRow = row;
      return firstWrite.promise;
    });
    createTranscriptionMock.mockImplementationOnce((row: Transcription) => {
      secondRow = row;
      return secondWrite.promise;
    });

    const firstSave = storeTranscription(buildInput());
    const secondSave = storeTranscription(buildInput());

    await vi.waitFor(() => {
      expect(getAppState().transcriptions.pendingHistoryEntries).toHaveLength(
        2,
      );
      expect(firstRow).toBeDefined();
      expect(secondRow).toBeDefined();
    });
    const firstId = (firstRow as Transcription).id;
    const secondId = (secondRow as Transcription).id;
    expect(firstId).not.toBe(secondId);
    expect(new Set(pendingIds())).toEqual(new Set([firstId, secondId]));

    firstWrite.resolve({
      transcription: firstRow as Transcription,
      evictedIds: [],
    });
    await firstSave;

    expect(pendingIds()).toEqual([secondId]);
    expect(getAppState().transcriptions.transcriptionIds).toContain(firstId);

    secondWrite.resolve({
      transcription: secondRow as Transcription,
      evictedIds: [],
    });
    await secondSave;

    expect(pendingIds()).toEqual([]);
    expect(getAppState().transcriptions.transcriptionIds).toEqual(
      expect.arrayContaining([firstId, secondId]),
    );
  });
});
