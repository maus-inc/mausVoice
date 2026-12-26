import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";
import { createDefaultPreferences } from "../actions/user.actions";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";

type DictationLanguage = Awaited<
  ReturnType<typeof loadMyEffectiveDictationLanguage>
>;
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
  pretranscriberRates: [] as number[],
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("../actions/transcribe.actions", () => ({
  transcribeAudio: mocks.transcribeAudio,
}));
vi.mock("./batch-transcription-session", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("./batch-transcription-session")>();
  return {
    ...original,
    createActionPretranscriber: (rate: number, options: never) => {
      mocks.pretranscriberRates.push(rate);
      return original.createActionPretranscriber(rate, options);
    },
  };
});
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
  mocks.pretranscriberRates.length = 0;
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

  it("prepares the model after it listens, so the first chunks are not lost", async () => {
    const session = makeSession();
    await session.onRecordingStart(RATE);
    const settings = INITIAL_APP_STATE.settings.aiTranscription;

    expect(mocks.getModelStatus).toHaveBeenCalledWith({
      model: normalizeLocalWhisperModel(settings.modelSize),
      preferGpu: isGpuPreferredTranscriptionDevice(settings.device),
      validate: false,
    });
    expect(mocks.downloadModel).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(mocks.order).toEqual(["listen", "getModelStatus"]),
    );
  });

  it("downloads a missing model while the user is still speaking", async () => {
    modelStatus = { downloaded: false, valid: false, checked: false };
    const session = makeSession();
    await session.onRecordingStart(RATE);

    await vi.waitFor(() =>
      expect(mocks.downloadModel).toHaveBeenCalledTimes(1),
    );
    expect(mocks.order).toEqual(["listen", "getModelStatus", "downloadModel"]);
  });

  it("returns before a first-run download settles, so a stop is not held behind it", async () => {
    // The activation gate defers a stop until the start callback returns. A
    // download awaited inside it kept the microphone open after the user let
    // go, so the callback returns while the download runs on, and the live
    // spans attach when it finishes.
    modelStatus = { downloaded: false, valid: false, checked: false };
    let releaseDownload: () => void = () => {};
    mocks.downloadModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseDownload = () =>
            resolve({ downloaded: true, valid: true, checked: true });
        }),
    );
    const session = makeSession();
    const starting = session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.downloadModel).toHaveBeenCalled());

    await expect(
      Promise.race([
        starting.then(() => "started" as const),
        new Promise<"held">((resolve) => {
          setTimeout(() => resolve("held"), 50);
        }),
      ]),
    ).resolves.toBe("started");
    expect(mocks.pretranscriberRates).toEqual([]);

    releaseDownload();
    await vi.waitFor(() => expect(mocks.pretranscriberRates).toEqual([RATE]));
  });

  it("subscribes without touching the model before the microphone opens", async () => {
    // The caller holds the microphone shut across this hook. Model work here
    // would sit in front of `start_recording`, so the pill would stay idle
    // while the user spoke into nothing, and a first-run download would make
    // the hotkey look dead for the whole of it. Only the subscription runs.
    const session = makeSession();
    await session.onBeforeRecordingStart();

    expect(mocks.order).toEqual(["listen"]);
    expect(mocks.getModelStatus).not.toHaveBeenCalled();
    expect(mocks.downloadModel).not.toHaveBeenCalled();
  });

  it("does not subscribe for a take that ended during the language read", async () => {
    // The language read awaits the keyboard layout. A cancel that lands in that
    // window has already released the hook's listener, so subscribing now would
    // hold a subscription no cleanup owns for the rest of the session.
    const session = makeSession();
    await session.onBeforeRecordingStart();
    expect(mocks.listen).toHaveBeenCalledTimes(1);

    let releaseLanguage: () => void = () => {};
    vi.mocked(loadMyEffectiveDictationLanguage).mockImplementationOnce(
      () =>
        new Promise<DictationLanguage>((resolve) => {
          releaseLanguage = () => resolve("en");
        }),
    );
    const starting = session.onRecordingStart(RATE);
    await vi.waitFor(() =>
      expect(loadMyEffectiveDictationLanguage).toHaveBeenCalled(),
    );

    session.cleanup();
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);

    releaseLanguage();
    await starting;

    expect(mocks.listen).toHaveBeenCalledTimes(1);
    expect(mocks.unlisten).toHaveBeenCalledTimes(1);
    expect(mocks.pretranscriberRates).toEqual([]);
  });

  it("drops a subscription that finishes after the take ended", async () => {
    const session = makeSession();
    const dropped = vi.fn();
    let releaseListen: (unlisten: () => void) => void = () => {};
    mocks.listen.mockImplementationOnce(
      () =>
        new Promise<() => void>((resolve) => {
          releaseListen = resolve;
        }),
    );
    const hook = session.onBeforeRecordingStart();
    await vi.waitFor(() => expect(mocks.listen).toHaveBeenCalled());

    session.cleanup();
    releaseListen(dropped);
    await hook;

    expect(dropped).toHaveBeenCalledTimes(1);
    expect(mocks.unlisten).not.toHaveBeenCalled();
  });

  it("treats a falsy download rejection as a failure", async () => {
    // The rejection value is `unknown`, and a rejected promise with no reason
    // is still a failed download. Attaching anyway would build a pretranscriber
    // over a model that never arrived.
    modelStatus = { downloaded: false, valid: false, checked: false };
    mocks.downloadModel.mockRejectedValueOnce(undefined);
    const session = makeSession();
    await session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.loggerWarning).toHaveBeenCalled());

    expect(mocks.pretranscriberRates).toEqual([]);
    expect(mocks.loggerWarning.mock.calls[0][0]).toContain(
      "transcribing the whole recording",
    );
  });

  it("ignores a superseded take's start failure instead of reporting it on the replacement", async () => {
    // `readModelStatus` is awaited inside `onRecordingStart`. A later take can
    // re-arm the scope while it is in flight, and reporting that failure then
    // would append the warning to the replacement's list and release the
    // stream the replacement now owns.
    let rejectStatus: (error: Error) => void = () => {};
    mocks.getModelStatus.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectStatus = reject;
        }),
    );
    const session = makeSession();
    const first = session.onRecordingStart(RATE);
    await vi.waitFor(() =>
      expect(mocks.getModelStatus).toHaveBeenCalledTimes(1),
    );

    await session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.pretranscriberRates).toEqual([RATE]));
    mocks.loggerWarning.mockClear();
    mocks.unlisten.mockClear();

    rejectStatus(new Error("status failed after replacement"));
    await first;

    expect(mocks.loggerWarning).not.toHaveBeenCalled();
    expect(mocks.unlisten).not.toHaveBeenCalled();
  });

  it("ignores a superseded take's download failure instead of tearing down its replacement", async () => {
    // The download runs detached, so it can reject after the next take armed
    // its own scope. Reporting that failure on the shared session would append
    // a warning to the replacement's list and release the stream the
    // replacement now owns, dropping its startup buffer.
    modelStatus = { downloaded: false, valid: false, checked: false };
    let rejectDownload: (error: Error) => void = () => {};
    mocks.downloadModel.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDownload = reject;
        }),
    );
    const session = makeSession();
    await session.onRecordingStart(RATE);
    await vi.waitFor(() =>
      expect(mocks.downloadModel).toHaveBeenCalledTimes(1),
    );

    modelStatus = { downloaded: true, valid: true, checked: true };
    await session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.pretranscriberRates).toEqual([RATE]));
    mocks.loggerWarning.mockClear();
    mocks.unlisten.mockClear();

    rejectDownload(new Error("download failed after replacement"));
    // Let the rejected promise settle before judging what it touched.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.loggerWarning).not.toHaveBeenCalled();
    expect(mocks.unlisten).not.toHaveBeenCalled();
    expect(mocks.pretranscriberRates).toEqual([RATE]);
  });

  it("leaves the next take's listener alone when an aborted take's download settles in its early window", async () => {
    // `cleanup` aborts a take's scope but leaves it identifying that take, and
    // the next start installs its listener before it arms a scope of its own.
    // An outcome judged on identity alone would report a failure into the new
    // take's window and release the listener and buffer it just installed.
    modelStatus = { downloaded: false, valid: false, checked: false };
    let rejectDownload: (error: Error) => void = () => {};
    mocks.downloadModel.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDownload = reject;
        }),
    );
    const session = makeSession();
    await session.onRecordingStart(RATE);
    await vi.waitFor(() =>
      expect(mocks.downloadModel).toHaveBeenCalledTimes(1),
    );

    session.cleanup();
    mocks.unlisten.mockClear();
    mocks.loggerWarning.mockClear();
    await session.onBeforeRecordingStart();
    expect(mocks.listen).toHaveBeenCalledTimes(2);

    rejectDownload(new Error("download failed after the take was discarded"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.unlisten).not.toHaveBeenCalled();
    expect(mocks.loggerWarning).not.toHaveBeenCalled();
  });

  it("reports a download failure that lands during finalization in the returned warnings", async () => {
    // The download runs detached from the start, so it can fail while the take
    // is already finalizing. The user still needs to know the take falls back
    // to whole-recording transcription.
    modelStatus = { downloaded: false, valid: false, checked: false };
    let rejectDownload: (error: Error) => void = () => {};
    mocks.downloadModel.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDownload = reject;
        }),
    );
    let finishTranscription: (value: unknown) => void = () => {};
    mocks.transcribeAudio.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishTranscription = resolve;
        }),
    );
    const session = makeSession();
    const audio = segment(1, true, 7);
    await session.onRecordingStart(RATE);
    streamRecording(audio);
    await vi.waitFor(() =>
      expect(mocks.downloadModel).toHaveBeenCalledTimes(1),
    );

    const finalizing = session.finalize({ samples: audio, sampleRate: RATE });
    await vi.waitFor(() =>
      expect(mocks.transcribeAudio).toHaveBeenCalledTimes(1),
    );

    rejectDownload(new Error("download failed during finalization"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    finishTranscription(spanResult(audio));
    const result = await finalizing;
    expect(result.warnings).toEqual([
      expect.stringContaining("Local pretranscription unavailable"),
    ]);
  });

  it("does not build a pretranscriber for a recording that ended during the warm", async () => {
    // A stop can land while the model warms. Finalize has already cleaned the
    // session up, so attaching a pretranscriber here would leave one alive for
    // a take nobody will read.
    let releaseWarm: () => void = () => {};
    mocks.getModelStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseWarm = () => resolve(modelStatus);
        }),
    );
    const session = makeSession();
    const starting = session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.getModelStatus).toHaveBeenCalled());
    session.cleanup();
    releaseWarm();
    await starting;

    await vi.waitFor(() => expect(mocks.unlisten).toHaveBeenCalled());
    expect(mocks.transcribeAudio).not.toHaveBeenCalled();
    expect(mocks.pretranscriberRates).toEqual([]);
  });

  it("does not attach a pretranscriber to a take that began finalizing during the warm", async () => {
    // The warm can outlast the press, and the stop that ends the take starts
    // its own transcription. A pretranscriber built after that point would cut
    // spans nobody reads, so the buffered audio must reach only the request the
    // finalize already made.
    let releaseWarm: () => void = () => {};
    mocks.getModelStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseWarm = () => resolve(modelStatus);
        }),
    );
    mocks.transcribeAudio.mockImplementationOnce(() => new Promise(() => {}));
    const session = makeSession();
    const starting = session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.getModelStatus).toHaveBeenCalled());
    streamRecording(recording);
    void session.finalize({ samples: recording, sampleRate: RATE });
    releaseWarm();
    await starting;

    await vi.waitFor(() =>
      expect(requestedAudio()).toEqual([recording.length]),
    );
    expect(mocks.pretranscriberRates).toEqual([]);
  });

  it("leaves a later take's pretranscriber alone when an earlier warm outlives it", async () => {
    // The session is shared across takes. A warm that was still running when the
    // next take armed its own scope must not attach a pretranscriber built from
    // the earlier take's rate, prompt or language, and must not release the
    // stream the later take now owns.
    let releaseFirstWarm: () => void = () => {};
    mocks.getModelStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFirstWarm = () => resolve(modelStatus);
        }),
    );
    const session = makeSession();
    const firstTake = session.onRecordingStart(RATE);
    await vi.waitFor(() => expect(mocks.getModelStatus).toHaveBeenCalled());

    await session.onBeforeRecordingStart();
    await session.onRecordingStart(RATE * 2);

    releaseFirstWarm();
    await firstTake;

    await vi.waitFor(() =>
      expect(mocks.pretranscriberRates).toEqual([RATE * 2]),
    );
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
