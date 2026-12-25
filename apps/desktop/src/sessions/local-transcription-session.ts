import type { UnlistenFn } from "@tauri-apps/api/event";
import { transcribeAudio } from "../actions/transcribe.actions";
import type { SettingsTranscriptionState } from "../state/settings.state";
import { getAppState } from "../store";
import { concreteLanguageOrUndefined } from "../utils/language.utils";
import {
  RecordingSessionOptions,
  StopRecordingResponse,
  TranscriptionSession,
  TranscriptionSessionResult,
} from "../types/transcription-session.types";
import {
  isGpuPreferredTranscriptionDevice,
  normalizeLocalWhisperModel,
} from "../utils/local-transcription.utils";
import { getLocalTranscriptionSidecarManager } from "../sidecars";
import { getLogger } from "../utils/log.utils";
import {
  buildLocalizedTranscriptionPrompt,
  collectDictionaryEntries,
} from "../utils/prompt.utils";
import { loadMyEffectiveDictationLanguage } from "../utils/user.utils";
import {
  listenToAudioChunks,
  matchesAudioChunkAdmission,
  type AudioChunkAdmission,
} from "./audio-chunk-events";
import {
  createAudioChunkStartupBuffer,
  type AudioChunkStartupBuffer,
} from "../utils/audio-chunk-startup-buffer";
import {
  createActionPretranscriber,
  LOCAL_PRETRANSCRIPTION,
  logPretranscription,
} from "./batch-transcription-session";
import type { PauseChunkedPretranscriber } from "./pause-chunked-pretranscriber";
import { SessionAbortScope } from "./session-abort-scope";
import { readableRecording } from "./whole-recording.utils";

// Bounds the startup buffer's memory. The capture rate is unknown when the
// buffer starts, so the cap is in samples: 30 s at 48 kHz, longer at lower
// rates (90 s at 16 kHz). Past it the sidecar is far from ready, so buffering
// stops and finalize batch-transcribes the full recording instead.
const MAX_STARTUP_BUFFER_SECONDS = 30;
/** The rate the sample cap is budgeted at before the real rate is known. */
const ASSUMED_STARTUP_SAMPLE_RATE = 48_000;

type LocalSessionContext = {
  prompt: string;
  hallucinationFilterEnabled: boolean;
  /** The language this recording was started in, not the one live at stop. */
  dictationLanguage: string | null;
};

/**
 * Local transcription without a live streaming session.
 *
 * The sidecar's streaming endpoint only buffers appended samples; it decodes
 * the whole buffer when the session is finalized, and it never reports interim
 * text. Keeping one open for the recording therefore bought no overlap: it
 * inferred the entire recording at stop, which is exactly what the span path
 * already does incrementally, so the same audio was inferred twice whenever a
 * span was cut. One owner per recording now: the pretranscriber, with a
 * single whole-recording request when it has nothing usable.
 *
 * One instance serves one recording: `createTranscriptionSession` builds a
 * fresh session per dictation.
 */
type PretranscriberAttach = {
  sampleRate: number;
  scope: SessionAbortScope;
  hallucinationFilterEnabled: boolean;
  dictationLanguage: string | undefined;
};

export class LocalTranscriptionSession implements TranscriptionSession {
  private unlisten: UnlistenFn | null = null;
  private pretranscriber: PauseChunkedPretranscriber | null = null;
  private context: LocalSessionContext | null = null;
  /** Per recording, not per session instance: `onRecordingStart` re-arms it. */
  private abortScope = new SessionAbortScope();
  private startupWarnings: string[] = [];
  /**
   * Tauri does not replay `audio_chunk`, so anything captured between the
   * early subscribe and a usable pretranscriber is held here and replayed in
   * order with its absolute index.
   */
  private readonly startupBuffer: AudioChunkStartupBuffer =
    createAudioChunkStartupBuffer(
      (dropped) => {
        this.startupBufferOverflowed = true;
        getLogger().warning(
          `[local-session] startup audio buffer overflowed; dropped ${dropped} samples`,
        );
      },
      MAX_STARTUP_BUFFER_SECONDS,
      ASSUMED_STARTUP_SAMPLE_RATE,
    );
  private startupBufferOverflowed = false;
  /** The take has begun finalizing, so nothing may attach to it any more. */
  private finalizeStarted = false;
  /**
   * A start has installed its listener but has not re-armed the scope yet.
   *
   * In that window `this.abortScope` still identifies the previous take, so an
   * identity check alone would let the previous take's download touch this
   * take's listener and buffer.
   */
  private startPending = false;

  constructor(
    private readonly getAdmission: () => AudioChunkAdmission | null,
    private readonly activationOrigin = false,
  ) {}

  // Capture emits chunks as soon as the microphone opens and Tauri does not
  // replay events, so subscribe before recording starts and buffer until the
  // pretranscriber exists. Otherwise the opening words never reach it.
  //
  // Only the subscription belongs here. The caller holds the microphone shut
  // across this hook, so any model work awaited in it delays `start_recording`
  // and the pill stays idle while the user speaks into nothing. A first-run
  // download is the worst case, but the check alone is an IPC round trip in
  // front of every recording. The warm runs in `onRecordingStart`, after the
  // microphone is open and the chunks are already buffering.
  async onBeforeRecordingStart(): Promise<void> {
    this.cleanup();
    // The hook owns the first scope, so a listener it installs belongs to an
    // identifiable take rather than to whatever `cleanup` left behind.
    this.abortScope = new SessionAbortScope();
    this.startPending = true;
    try {
      await this.startListening(this.abortScope);
    } catch (error) {
      getLogger().warning(
        `[local-session] early audio subscription failed (${this.toErrorMessage(error)})`,
      );
    }
  }

  async onRecordingStart(
    sampleRate: number,
    _signal?: AbortSignal,
    options?: RecordingSessionOptions,
  ): Promise<void> {
    // Re-arm the abort scope for this recording without releasing the early
    // audio listener: `resetForRecording` calls `cleanup`, which would drop the
    // subscription and the startup buffer holding the words captured so far.
    this.abortScope.abort();
    const scope = new SessionAbortScope();
    this.abortScope = scope;
    this.startPending = false;
    this.startupWarnings = [];

    try {
      const state = getAppState();
      const dictationLanguage = await loadMyEffectiveDictationLanguage(state);
      const prompt = buildLocalizedTranscriptionPrompt({
        entries: collectDictionaryEntries(state),
        dictationLanguage,
        state,
      });
      // Snapshot before anything below can fail, so the whole-recording
      // fallback records the same filter choice and prompt the spans would
      // have used rather than a preference the user may have changed since.
      this.context = {
        prompt,
        hallucinationFilterEnabled:
          state.userPrefs?.hallucinationFilterEnabled !== false,
        // The caller's value is what the take recorded in; the effective
        // language read above is the fallback for a caller that has none.
        dictationLanguage: options?.dictationLanguage ?? dictationLanguage,
      };
      const { hallucinationFilterEnabled } = this.context;

      // Subscribe before the model work. The microphone is already open here,
      // so chunks emitted while the warm runs land in the startup buffer and
      // are replayed into the pretranscriber once the warm settles. The early
      // hook normally owns this subscription; this covers a hook that failed.
      //
      // The language read above awaits the keyboard layout, so this take may
      // have ended while it ran. Subscribing then would hold a listener no
      // cleanup owns, so ownership is re-checked first.
      if (!this.unlisten && !this.scopeRetired(scope)) {
        await this.startListening(scope);
      }
      // One IPC round trip decides whether live spans can attach now. A
      // missing model is a download that can take minutes, and the activation
      // gate defers a stop until this callback returns, so the download runs
      // detached from it. The final transcript does not wait on it either: the
      // request path ensures the same model at stop and reuses the running job.
      const attach = {
        sampleRate,
        scope,
        hallucinationFilterEnabled,
        dictationLanguage: concreteLanguageOrUndefined(
          this.context.dictationLanguage,
        ),
      };
      const status = await this.readModelStatus(state.settings.aiTranscription);
      if (status.downloaded) {
        this.attachPretranscriber(attach);
        return;
      }
      void this.downloadThenAttach(state.settings.aiTranscription, attach);
    } catch (error) {
      if (this.dropVoidOutcome(scope, "while it started")) {
        return;
      }
      // The buffered startup audio is dropped, because there is no span path
      // left to replay it into.
      this.reportStartFailure(error);
    }
  }

  /**
   * True once this take's outcome must not touch the session any more.
   *
   * The warning list, the stream and the log line belong to the take that owns
   * the session now. A take stops owning them when a later start takes over,
   * which starts as soon as its listener is installed rather than when its
   * scope is armed, and when its own scope was aborted outside finalization.
   */
  private dropVoidOutcome(scope: SessionAbortScope, reason: string): boolean {
    if (scope !== this.abortScope || this.startPending) {
      getLogger().info(
        `[local-session] a later take replaced this one ${reason}; ignoring the outcome`,
      );
      return true;
    }
    if (scope.isAborted && !this.finalizeStarted) {
      getLogger().info(
        `[local-session] this take already ended ${reason}; ignoring the outcome`,
      );
      return true;
    }
    return false;
  }

  /**
   * True once this scope no longer identifies the take that owns the session.
   *
   * A scope is retired when a later start arms its own, and when `cleanup`
   * aborts the take outside finalization. The start hook checks this without
   * the replacement log line, because installing a listener after the take
   * ended is silent work rather than a superseded outcome.
   */
  private scopeRetired(scope: SessionAbortScope): boolean {
    return (
      scope !== this.abortScope || (scope.isAborted && !this.finalizeStarted)
    );
  }

  /**
   * Downloads a missing model, then attaches live spans.
   *
   * Runs detached from `onRecordingStart` because the activation gate defers a
   * stop until that callback returns, and a first-run download can take
   * minutes. Each decision re-checks ownership first: a take that ended, began
   * finalizing, or was replaced by a later take gets no pretranscriber.
   */
  private async downloadThenAttach(
    settings: SettingsTranscriptionState,
    input: PretranscriberAttach,
  ): Promise<void> {
    // A rejection value is `unknown`, so the outcome is tracked by a flag. A
    // falsy rejection must still count as a failure, or the pretranscriber
    // would attach to a model that never arrived.
    let failed = false;
    let failure: unknown;
    try {
      await this.downloadModel(settings);
    } catch (error) {
      failed = true;
      failure = error;
    }
    if (this.dropVoidOutcome(input.scope, "while the model downloaded")) {
      return;
    }
    if (failed) {
      this.reportStartFailure(failure);
      return;
    }
    this.attachPretranscriber(input);
  }

  /**
   * Attaches live spans for the take that owns the scope, or does nothing.
   *
   * The checks run at the effect, not at the start of the function, because a
   * model read, a download or a replayed buffer can all hand ownership to
   * another take in between.
   */
  private attachPretranscriber(input: PretranscriberAttach): void {
    try {
      if (this.dropVoidOutcome(input.scope, "while the model warmed")) {
        return;
      }
      if (this.finalizeStarted) {
        // Attaching a pretranscriber now would issue spans for a take nobody
        // waits for.
        getLogger().info(
          "[local-session] recording ended while the model warmed; skipping pretranscription",
        );
        this.releaseStream();
        return;
      }

      const pretranscriber = createActionPretranscriber(input.sampleRate, {
        config: LOCAL_PRETRANSCRIPTION,
        hallucinationFilterEnabled: input.hallucinationFilterEnabled,
        // Spans of a take that outlived the pill are still being requested after
        // it was freed, so they carry the recording's language as well.
        dictationLanguage: input.dictationLanguage,
        selectText: (result) => result.sanitizedTranscript,
      });
      this.pretranscriber = pretranscriber;
      // Tauri does not replay audio_chunk events, so anything captured before
      // the pretranscriber existed is held in the startup buffer. Once the
      // buffer has overflowed the opening words are already gone, so the
      // spans can no longer cover the recording and the whole-recording
      // request has to be used instead.
      if (this.startupBufferOverflowed) {
        throw new Error(
          "startup audio outgrew the buffer before the pretranscriber was ready",
        );
      }
      const buffered = this.startupBuffer.pendingSampleCount();
      if (buffered > 0) {
        getLogger().info(
          `[local-session] flushing ${buffered} samples captured during startup`,
        );
      }
      // Replays in order, each chunk with its absolute sample index, which is
      // what the pretranscriber needs to align the live stream with the final
      // recording.
      this.startupBuffer.setSink((chunk, offset) =>
        pretranscriber.push(chunk, offset),
      );
      this.startupBuffer.replay();
      this.startupBuffer.setSink(null);
      this.startupBufferOverflowed = false;
    } catch (error) {
      this.reportStartFailure(error);
    }
  }

  /**
   * Records that this take has no live spans and transcribes the whole
   * recording instead.
   *
   * Releases only the stream: the abort scope has to stay live for the
   * whole-recording request at stop, and the start-time context has to survive
   * so the fallback records the same filter choice and prompt rather than
   * rereading a preference the user may have changed since.
   */
  private reportStartFailure(error: unknown): void {
    const message = this.toErrorMessage(error);
    this.startupWarnings.push(
      `Local pretranscription unavailable, transcribing the whole recording (${message})`,
    );
    getLogger().warning(
      `[local-session] start failed, transcribing the whole recording (${message})`,
    );
    this.releaseStream();
  }

  async finalize(
    audio: StopRecordingResponse,
  ): Promise<TranscriptionSessionResult> {
    this.finalizeStarted = true;
    // A live reference, not a copy: a download that fails after this point is
    // this take's to report, and each return spreads the list as it stands
    // then. Only a later `onRecordingStart` swaps in a new array, and a later
    // start voids this take's outcomes before it can push another warning.
    const warnings = this.startupWarnings;
    // A user-initiated discard must not come back looking like a failure.
    // `handleEmptyTranscriptionResult` treats a null transcript *with* warnings
    // as a transcription failure: it shows "Transcription failed. Your recording
    // is saved so you can retry." and stores a junk history row for a dictation
    // the user threw away on purpose. `startupWarnings` is non-empty whenever
    // the model warm failed or the startup buffer overflowed, so a cancel
    // during finalize reproduced that for no reason the user caused.
    // `BatchTranscriptionSession` returns exactly this on its abort path.
    const discarded = (): TranscriptionSessionResult => ({
      rawTranscript: null,
      metadata: {},
      warnings: [],
    });
    const pretranscriber = this.pretranscriber;

    try {
      const pretranscribed = await this.finishPretranscription(audio, warnings);
      // A cancelled finalize discards whatever the spans produced. The check
      // sits before the return so a span that settled after the abort does not
      // resurrect a result the user already gave up on.
      if (pretranscriber?.isDisposed || this.abortScope.isAborted) {
        return discarded();
      }
      if (pretranscribed) return pretranscribed;
      return await this.transcribeWholeRecording(audio, warnings, discarded);
    } finally {
      this.cleanup();
    }
  }

  cancel(): void {
    getLogger().info(
      "[local-session] finalize cancelled by the outer bound; aborting the request and pretranscription spans",
    );
    // `finalize` owns teardown in its `finally`. Disposing the pretranscriber
    // aborts span requests that are queued or in flight, so the next recording
    // does not queue behind native inference for a finalize nobody waits for.
    // The whole-recording path is covered by the abort scope, which rejects the
    // sidecar request and triggers the session DELETE.
    this.pretranscriber?.dispose();
    this.abortScope.abort();
  }

  cleanup(): void {
    this.abortScope.abort();
    // Retiring the identity, not only aborting it, is what lets every later
    // outcome tell this take from the one that replaced it: an aborted scope
    // that is still `this.abortScope` reads as current to an identity check.
    this.abortScope = new SessionAbortScope();
    this.abortScope.abort();
    this.finalizeStarted = false;
    getLogger().info(
      `[local-session] cleanup (hasUnlisten=${Boolean(this.unlisten)}, hasPretranscriber=${Boolean(this.pretranscriber)})`,
    );
    this.releaseStream();
    this.context = null;
  }

  private releaseStream(): void {
    this.unlisten?.();
    this.unlisten = null;
    this.pretranscriber?.dispose();
    this.pretranscriber = null;
    this.startupBuffer.reset();
    this.startupBufferOverflowed = false;
  }

  supportsStreaming(): boolean {
    return false;
  }

  setInterimResultCallback(): void {}

  /**
   * Long recordings are transcribed span by span at natural pauses while the
   * user speaks; only the tail after the last pause is left at stop. Returns
   * null (transcribe the whole recording) when no span was cut or the spans
   * cannot be trusted.
   */
  private async finishPretranscription(
    audio: StopRecordingResponse,
    warnings: string[],
  ): Promise<TranscriptionSessionResult | null> {
    const pretranscriber = this.pretranscriber;
    if (!pretranscriber || pretranscriber.chunkCount === 0) return null;
    const started = performance.now();
    const result = await pretranscriber.finish(audio);
    if (!result) {
      getLogger().warning(
        "[local-session] pretranscription unusable, transcribing the whole recording",
      );
      return null;
    }
    logPretranscription("local-session", result, performance.now() - started);
    return {
      rawTranscript: result.text.trim() || null,
      metadata: {
        ...result.metadata,
        transcriptionMode: "local",
        transcriptionPrompt: this.context?.prompt ?? null,
      },
      warnings: [...warnings, ...result.warnings],
    };
  }

  private async startListening(scope: SessionAbortScope): Promise<void> {
    const unlisten = await listenToAudioChunks((samples, offset, admission) => {
      const expected = this.getAdmission();
      // Admission is published before native start; earlier chunks belong to another recording.
      if (
        expected &&
        admission &&
        matchesAudioChunkAdmission(expected, admission)
      ) {
        this.handleAudioChunk(samples, offset);
      }
    });
    // The subscription itself awaits, so the take can end while it is being
    // made. Dropping the fresh listener keeps chunks for a take nobody waits
    // for out of the buffer, and stops it clobbering the live listener.
    if (this.scopeRetired(scope)) {
      unlisten();
      return;
    }
    this.unlisten?.();
    this.unlisten = unlisten;
  }

  /**
   * The single `audio_chunk` registration for this session. Chunks go to the
   * pretranscriber once it exists, and into the startup buffer before that, so
   * the words captured while the sidecar was still loading are not lost.
   */
  private handleAudioChunk(samples: number[], offset: number | null): void {
    if (!samples.length) return;
    // A null offset is how the stream says it is no longer contiguous:
    // `PauseChunkedPretranscriber.push` disables pretranscription for the
    // recording, and `dictation-recording-intake` drops the chunk. Coercing it
    // to 0 anchored `streamStart` at the first sample on a guess, so a stream
    // whose opening chunk had no offset was aligned against the final recording
    // instead of being rejected. Same decision as the intake path, same wording.
    if (offset === null) {
      getLogger().warning(
        "[local-session] Dropped audio_chunk with no sample offset; the recording stream is no longer contiguous",
      );
      return;
    }
    if (this.pretranscriber) {
      this.pretranscriber.push(samples, offset);
      return;
    }
    this.startupBuffer.push(samples, offset);
  }

  private async transcribeWholeRecording(
    audio: StopRecordingResponse,
    warnings: string[],
    discarded: () => TranscriptionSessionResult,
  ): Promise<TranscriptionSessionResult> {
    const payload = readableRecording(audio);
    if (!payload) {
      getLogger().warning(
        `[local-session] skipping transcription (rate=${audio.sampleRate}, samples=${audio.samples?.length ?? 0})`,
      );
      return {
        rawTranscript: null,
        metadata: {
          transcriptionMode: "local",
          transcriptionPrompt: this.context?.prompt ?? null,
        },
        warnings: [...warnings],
      };
    }

    getLogger().info(
      `[local-session] transcribing the whole recording (${payload.samples.length} samples at ${payload.rate}Hz)`,
    );
    try {
      const result = await transcribeAudio({
        samples: payload.samples,
        sampleRate: payload.rate,
        hallucinationFilterEnabled: this.context?.hallucinationFilterEnabled,
        // The fallback runs after the pill was freed, so it cannot ask the
        // store: the take carries the language it was recorded in.
        dictationLanguage: concreteLanguageOrUndefined(
          this.context?.dictationLanguage,
        ),
        signal: this.abortScope.signal,
      });
      getLogger().info(
        `[local-session] transcription complete (${result.rawTranscript.length} chars)`,
      );

      return {
        // The pretranscription path selects `sanitizedTranscript`, the
        // hallucination-filtered text, for its spans. A voice-activated take
        // that falls back to the whole recording must deliver the same field so
        // the text does not change with the path. The constructor value is the
        // activation origin for the whole session; the saved context is null
        // when startup failed before it was stored. Phrase removal happens
        // later, in the dictation side effects, not here.
        rawTranscript: this.activationOrigin
          ? result.sanitizedTranscript
          : result.rawTranscript,
        metadata: result.metadata,
        warnings: [...warnings, ...result.warnings],
      };
    } catch (error) {
      // A discard aborts the request on purpose, so it returns nothing rather
      // than surfacing an error the user did not cause.
      if (this.abortScope.isAborted) {
        getLogger().info(
          "[local-session] transcription cancelled: the dictation was discarded",
        );
        return discarded();
      }
      throw error;
    }
  }

  /**
   * Mirrors the readiness check the sidecar performs before any request, so a
   * missing model is downloaded while the user is still speaking. The presence
   * check skips validation on purpose: validating loads a full whisper context,
   * and doing that on every recording start loaded the model once to validate
   * and again to infer. The inference path validates once and now reuses that
   * context.
   *
   * The read and the download are separate calls because only the read is
   * short enough to sit inside a start callback the activation gate waits on.
   */
  private async readModelStatus(
    settings: SettingsTranscriptionState,
  ): Promise<{ downloaded: boolean }> {
    const manager = getLocalTranscriptionSidecarManager();
    const model = normalizeLocalWhisperModel(settings.modelSize);
    const preferGpu = isGpuPreferredTranscriptionDevice(settings.device);
    return manager.getModelStatus({ model, preferGpu, validate: false });
  }

  private async downloadModel(
    settings: SettingsTranscriptionState,
  ): Promise<void> {
    const manager = getLocalTranscriptionSidecarManager();
    await manager.downloadModel({
      model: normalizeLocalWhisperModel(settings.modelSize),
      preferGpu: isGpuPreferredTranscriptionDevice(settings.device),
    });
  }

  private toErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }
}
