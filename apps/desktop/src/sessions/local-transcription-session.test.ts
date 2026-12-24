import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";
import { createDefaultPreferences } from "../actions/user.actions";
import {
  isGpuPreferredTranscriptionDevice,
  normalizeLocalWhisperModel,
} from "../utils/local-transcription.utils";
import type { AudioChunkAdmission } from "./audio-chunk-events";
import { LocalTranscriptionSession } from "./local-transcription-session";

const mocks = vi.hoisted(() => ({
  transcribeAudio: vi.fn(),
  getModelStatus: vi.fn(),
  downloadModel: vi.fn(),
  unlisten: vi.fn(),
  listen: vi.fn(),
  order: [] as string[],
  loggerWarning: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("../actions/transcribe.actions", () => ({
  transcribeAudio: mocks.transcribeAudio,
}));
vi.mock("../sidecars", () => ({
  getLocalTranscriptionSidecarManager: () => ({
    getModelStatus: mocks.getModelStatus,
    downloadModel: mocks.downloadModel,
  }),
}));
vi.mock("../utils/user.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/user.utils")>()),
  loadMyEffectiveDictationLanguage: vi.fn(async () => "en"),
}));
vi.mock("../utils/prompt.utils", () => ({
  collectDictionaryEntries: () => [],
  buildLocalizedTranscriptionPrompt: () => "mausvoice",
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: mocks.loggerWarning,
    error: vi.fn(),
    verbose: vi.fn(),
  }),
}));

const RATE = 1_000;
const MODEL = "base";
const ADMISSION = { ownerId: "local-dictation", generation: 2 };
const makeSession = () => new LocalTranscriptionSession(() => ADMISSION);

/** Speech-like noise at ~0.4 RMS, or near-silence, with a unique seed. */
const segment = (seconds: number, speech: boolean, seed: number) => {
  const samples = new Float32Array(Math.round(RATE * seconds));
  for (let index = 0; index < samples.length; index += 1) {
    const phase = Math.sin(index * 0.7 + seed);
    samples[index] = speech ? 0.4 * phase : 0.0005 * phase;
  }
  return samples;
};

const join = (...parts: Float32Array[]) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
};

/** Longer than the 24 s local minimum, so at least one span is cut. */
const recording = join(
  segment(30, true, 1),
  segment(0.6, false, 2),
  segment(30, true, 3),
  segment(0.6, false, 4),
  segment(10, true, 5),
);

const chunkListener = () => {
  const handler = mocks.listen.mock.calls.at(-1)?.[1] as
    | ((event: {
        payload: {
          samples: number[];
          offset: number | null;
        } & Partial<AudioChunkAdmission>;
      }) => void)
    | undefined;
  if (!handler) throw new Error("no audio_chunk listener was registered");
  return (
    samples: number[],
    offset: number | null,
    admission: AudioChunkAdmission | null = ADMISSION,
  ) => handler({ payload: { samples, offset, ...admission } });
};

/** Streams `audio` in 100-sample frames, the way the recorder emits it. */
const streamRecording = (audio: Float32Array, from = 0) => {
  const emit = chunkListener();
  for (let offset = from; offset < audio.length; offset += 100) {
    emit(Array.from(audio.subarray(offset, offset + 100)), offset);
  }
};

const spanResult = (samples: Float32Array) => ({
  rawTranscript: `raw ${samples.length}`,
  sanitizedTranscript: `span of ${samples.length}`,
  metadata: { modelSize: MODEL, transcriptionDurationMs: 100 },
  warnings: [],
});

/** Samples handed to the provider, in request order. */
const requestedAudio = (): number[] =>
  mocks.transcribeAudio.mock.calls.map(
    (call) => (call[0] as { samples: Float32Array }).samples.length,
  );

let modelStatus: { downloaded: boolean; valid: boolean; checked: boolean };

const setFilter = (enabled: boolean) => {
  setAppState({
    userPrefs: {
      ...createDefaultPreferences(),
      hallucinationFilterEnabled: enabled,
    },
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.order.length = 0;
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  setFilter(true);
  modelStatus = { downloaded: true, valid: true, checked: true };
  mocks.listen.mockImplementation(async () => {
    mocks.order.push("listen");
    return mocks.unlisten;
  });
  mocks.getModelStatus.mockImplementation(async () => {
    mocks.order.push("getModelStatus");
    return modelStatus;
  });
  mocks.downloadModel.mockImplementation(async () => {
    mocks.order.push("downloadModel");
    return { downloaded: true, valid: true, checked: true };
  });
  mocks.transcribeAudio.mockImplementation(async ({ samples }) => {
    mocks.order.push("transcribe");
    return spanResult(samples);
  });
});

describe("LocalTranscriptionSession pretranscription wiring", () => {
  it("does not recreate startup resources after finalize races model warmup", async () => {
    let resolveModelStatus!: (status: {
      downloaded: boolean;
      valid: boolean;
      checked: boolean;
    }) => void;
    mocks.getModelStatus.mockReturnValue(
      new Promise((resolve) => {
        resolveModelStatus = resolve;
      }),
    );
    let resolveTranscription!: (result: ReturnType<typeof spanResult>) => void;
    mocks.transcribeAudio.mockReturnValue(
      new Promise((resolve) => {
        resolveTranscription = resolve;
      }),
    );
    const session = makeSession();
    const starting = session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.getModelStatus).toHaveBeenCalledOnce());

    const finalizing = session.finalize({
      samples: recording,
      sampleRate: RATE,
    });
    await vi.waitFor(() =>
      expect(mocks.transcribeAudio).toHaveBeenCalledOnce(),
    );
    resolveModelStatus({ downloaded: true, valid: true, checked: true });
    await starting;
    expect(mocks.listen).toHaveBeenCalledTimes(1);

    resolveTranscription(spanResult(recording));
    const result = await finalizing;
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
    expect(result.rawTranscript).toBe(`raw ${recording.length}`);
  });

  it("listens for audio chunks on start and unlistens on cleanup", async () => {
    const session = makeSession();
    await session.onRecordingStart(RATE);
    expect(mocks.listen).toHaveBeenCalledWith(
      "audio_chunk",
      expect.any(Function),
    );
    expect(mocks.unlisten).not.toHaveBeenCalled();

    session.cleanup();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });

  it("subscribes before microphone start without waiting for model I/O", async () => {
    const session = makeSession();
    await session.onBeforeRecordingStart();

    expect(mocks.order).toEqual(["listen"]);
    expect(mocks.getModelStatus).not.toHaveBeenCalled();
    expect(mocks.downloadModel).not.toHaveBeenCalled();
  });

  it("keeps Stop independent of a stalled model download", async () => {
    modelStatus = { downloaded: false, valid: false, checked: false };
    let resolveDownload!: () => void;
    mocks.downloadModel.mockReturnValue(
      new Promise((resolve) => {
        resolveDownload = () =>
          resolve({ downloaded: true, valid: true, checked: true });
      }),
    );
    const session = makeSession();
    await session.onBeforeRecordingStart();
    await session.onRecordingStart(RATE);

    expect(mocks.getModelStatus).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(mocks.downloadModel).toHaveBeenCalledOnce());
    const result = await session.finalize({
      samples: recording,
      sampleRate: RATE,
    });
    expect(result.rawTranscript).toBe(`raw ${recording.length}`);
    expect(mocks.transcribeAudio).toHaveBeenCalledOnce();

    // A late download belongs to the invalidated start and must not create a
    // pretranscriber or attach startup audio after finalization.
    resolveDownload();
    await Promise.resolve();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });

  it("warms and downloads only after capture is allowed to start", async () => {
    modelStatus = { downloaded: false, valid: false, checked: false };
    const session = makeSession();
    await session.onBeforeRecordingStart();
    expect(mocks.getModelStatus).not.toHaveBeenCalled();

    await session.onRecordingStart(RATE);
    const settings = INITIAL_APP_STATE.settings.aiTranscription;
    expect(mocks.getModelStatus).toHaveBeenCalledWith({
      model: normalizeLocalWhisperModel(settings.modelSize),
      preferGpu: isGpuPreferredTranscriptionDevice(settings.device),
      validate: false,
    });
    await vi.waitFor(() => expect(mocks.downloadModel).toHaveBeenCalledOnce());
    expect(mocks.order.slice(0, 3)).toEqual([
      "listen",
      "getModelStatus",
      "downloadModel",
    ]);
    session.cleanup();
  });

  it("drops a chunk with no offset instead of treating it as sample zero", async () => {
    // `offset === null` is how the stream reports that it is no longer
    // contiguous. Anchoring it at 0 instead would align the whole stream
    // against a guess. `dictation-recording-intake` drops the same chunk.
    const session = makeSession();
    await session.onBeforeRecordingStart();
    mocks.loggerWarning.mockClear();

    const emit = chunkListener();
    emit([0.1, 0.2, 0.3], null);

    expect(mocks.loggerWarning).toHaveBeenCalledWith(
      expect.stringContaining("no sample offset"),
    );
    // Nothing was transcribed off the back of it.
    expect(mocks.transcribeAudio).not.toHaveBeenCalled();
  });

  it("does not turn a user discard into a failure when startup had warned", async () => {
    // A warm failure records a startup warning, and a cancel during finalize
    // then returned that warning alongside a null transcript.
    // `handleEmptyTranscriptionResult` reads exactly that pair as a failure:
    // "Transcription failed. Your recording is saved so you can retry." plus a
    // junk history row, for a dictation the user threw away on purpose.
    mocks.getModelStatus.mockImplementation(async () => {
      throw new Error("sidecar offline");
    });
    const session = makeSession();
    await session.onRecordingStart(RATE);
    session.cleanup();

    const result = await session.finalize({
      samples: new Float32Array([0.1, 0.2]),
      sampleRate: RATE,
    });

    expect(result.rawTranscript).toBeNull();
    expect(result.warnings).toEqual([]);
  });

  it("ignores queued audio before admission and from another recording", async () => {
    let admission: AudioChunkAdmission | null = null;
    const session = new LocalTranscriptionSession(() => admission);
    await session.onBeforeRecordingStart();
    const emit = chunkListener();
    emit([0.9], 0);
    admission = ADMISSION;
    emit([0.9], 0, { ...ADMISSION, generation: 1 });
    emit([0.9], 0, { ...ADMISSION, ownerId: "other-window" });
    emit([0.9], 0, null);
    emit(Array.from(recording.subarray(0, 100)), 0);

    await session.onRecordingStart(RATE);
    streamRecording(recording, 100);
    await session.finalize({ samples: recording, sampleRate: RATE });

    // An old offset-zero chunk would poison continuity and force a full retry.
    const lengths = requestedAudio();
    expect(lengths.length).toBeGreaterThan(1);
    expect(lengths).not.toContain(recording.length);
    expect(lengths.reduce((sum, length) => sum + length, 0)).toBe(
      recording.length,
    );
  });

  it("transcribes each span once and never the whole recording", async () => {
    const session = makeSession();
    await session.onRecordingStart(RATE);
    streamRecording(recording);

    const result = await session.finalize({
      samples: recording,
      sampleRate: RATE,
    });
    const lengths = requestedAudio();

    expect(result.rawTranscript).toBe(
      lengths.map((length) => `span of ${length}`).join(" "),
    );
    expect(result.metadata.transcriptionMode).toBe("local");
    expect(result.metadata.transcriptionPrompt).toBe("mausvoice");
    // The spans tile the recording exactly once: one inference pass, no
    // second pass over the same audio.
    expect(lengths.length).toBeGreaterThan(1);
    expect(lengths.reduce((sum, length) => sum + length, 0)).toBe(
      recording.length,
    );
    expect(lengths).not.toContain(recording.length);
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });

  it("transcribes the whole recording when no span was cut", async () => {
    const short = join(segment(10, true, 1), segment(10, true, 2));
    const session = makeSession();
    await session.onRecordingStart(RATE);
    streamRecording(short);

    const result = await session.finalize({ samples: short, sampleRate: RATE });

    expect(requestedAudio()).toEqual([short.length]);
    expect(result.rawTranscript).toBe(`raw ${short.length}`);
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
  });

  it("delivers the filtered text when a voice-activated take falls back to the whole recording", async () => {
    const short = join(segment(10, true, 1), segment(10, true, 2));
    const session = new LocalTranscriptionSession(() => ADMISSION, true);
    await session.onRecordingStart(RATE);
    streamRecording(short);

    const result = await session.finalize({ samples: short, sampleRate: RATE });

    expect(requestedAudio()).toEqual([short.length]);
    expect(result.rawTranscript).toBe(`span of ${short.length}`);
  });

  it("keeps a recording's filter snapshot for every span and the whole recording", async () => {
    setFilter(false);
    const session = makeSession();
    await session.onRecordingStart(RATE);
    streamRecording(recording);
    // The user re-enables the filter while still speaking.
    setFilter(true);

    await session.finalize({ samples: recording, sampleRate: RATE });
    expect(mocks.transcribeAudio).toHaveBeenCalled();
    for (const [input] of mocks.transcribeAudio.mock.calls)
      expect(input.hallucinationFilterEnabled).toBe(false);
  });

  it("keeps the language the recording was started in for every request", async () => {
    // The whole-recording fallback runs after the pill was freed, so reading the
    // store there would use whatever language the next recording selected.
    const session = makeSession();
    await session.onRecordingStart(RATE, undefined, {
      dictationLanguage: "fr",
    });
    streamRecording(recording);

    await session.finalize({ samples: recording, sampleRate: RATE });

    expect(mocks.transcribeAudio).toHaveBeenCalled();
    for (const [input] of mocks.transcribeAudio.mock.calls)
      expect(input.dictationLanguage).toBe("fr");
  });

  it("keeps an empty filtered span instead of reviving dropped segments", async () => {
    mocks.transcribeAudio.mockResolvedValue({
      rawTranscript: "   ",
      sanitizedTranscript: "",
      metadata: {},
      warnings: [],
    });
    const session = makeSession();
    await session.onRecordingStart(RATE);
    streamRecording(recording);

    const result = await session.finalize({
      samples: recording,
      sampleRate: RATE,
    });

    expect(result.rawTranscript).toBeNull();
  });

  it("spends no further request when a cancel lands mid-finalize", async () => {
    const session = makeSession();
    await session.onRecordingStart(RATE);
    streamRecording(recording);

    // Placeholder for the resolver the tail promise's executor assigns
    // immediately below.
    let releaseTail = () => {};
    const tailInFlight = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    // The committed spans answer immediately; the tail parks so the cancel
    // below lands while the last span request is still open.
    let requests = 0;
    mocks.transcribeAudio.mockImplementation(async ({ samples }) => {
      requests += 1;
      if (requests < 3) return spanResult(samples);
      await tailInFlight;
      return spanResult(samples);
    });

    const pending = session.finalize({ samples: recording, sampleRate: RATE });
    await vi.waitFor(() => expect(requests).toBe(3));
    session.cleanup();
    releaseTail();

    const result = await pending;
    expect(result.rawTranscript).toBeNull();
    expect(mocks.transcribeAudio).toHaveBeenCalledTimes(3);
    expect(requestedAudio()).not.toContain(recording.length);
  });

  it("aborts the in-flight request when the outer bound cancels the session", async () => {
    const session = makeSession();
    await session.onRecordingStart(RATE);

    // Short enough that no span is cut, so finalize takes the whole-recording
    // path, which is the request the outer bound has to cancel.
    const short = segment(5, true, 9);
    let observedSignal: AbortSignal | undefined;
    mocks.transcribeAudio.mockImplementation(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          observedSignal = signal;
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );

    const pending = session.finalize({ samples: short, sampleRate: RATE });
    await vi.waitFor(() => expect(observedSignal).toBeDefined());

    session.cancel();
    // The abort is what reaches the sidecar: the request rejects, its cleanup
    // sends DELETE, and the server signals the native inference to stop.
    expect(observedSignal?.aborted).toBe(true);

    const result = await pending;
    expect(result.rawTranscript).toBeNull();
  });

  it("aborts a committed span when the outer bound cancels the session", async () => {
    const session = makeSession();
    await session.onRecordingStart(RATE);
    streamRecording(recording);

    let spanSignal: AbortSignal | undefined;
    let spanStarted = false;
    mocks.transcribeAudio.mockImplementation(({ samples, signal }) => {
      if (!spanStarted) {
        spanStarted = true;
        spanSignal = signal;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        });
      }
      return Promise.resolve(spanResult(samples));
    });

    const pending = session.finalize({ samples: recording, sampleRate: RATE });
    await vi.waitFor(() => expect(spanStarted).toBe(true));

    session.cancel();
    // Disposing the pretranscriber is what reaches a span that `finish` is
    // still awaiting; aborting only the session scope leaves it running.
    expect(spanSignal?.aborted).toBe(true);

    const result = await pending;
    expect(result.rawTranscript).toBeNull();
  });

  it("keeps recording when the audio_chunk listener fails to attach", async () => {
    mocks.listen.mockRejectedValueOnce(new Error("no event permission"));
    const session = makeSession();
    await expect(session.onRecordingStart(RATE)).resolves.toBeUndefined();

    const result = await session.finalize({
      samples: recording,
      sampleRate: RATE,
    });

    expect(result.rawTranscript).toBe(`raw ${recording.length}`);
    expect(requestedAudio()).toEqual([recording.length]);
  });
});
