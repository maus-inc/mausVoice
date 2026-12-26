import { MAX_TRANSCRIPT_CHARACTERS } from "../sessions/streaming-session.utils";
import { Nullable } from "@maus-inc/types";
import { batchAsync } from "@maus-inc/utilities";
import {
  aldeaTranscribeAudio,
  assemblyaiTranscribeAudio,
  azureTranscribeAudio,
  type CustomFetch,
  deepgramTranscribeAudio,
  elevenlabsTranscribeAudio,
  geminiTranscribeAudio,
  GeminiTranscriptionModel,
  GEMINI_LIVE_TRANSCRIPTION_MODEL,
  GEMINI_TRANSCRIPTION_MODELS,
  isGeminiTranscribeModel,
  gladiaTranscribeAudio,
  type GladiaCustomizations,
  groqTranscribeAudio,
  normalizeGladiaModel,
  normalizeAssemblyAISpeechModel,
  openaiTranscribeAudio,
  OpenAITranscriptionModel,
  openrouterTranscribeAudio,
  TranscriptionModel,
  xaiTranscribeAudio,
} from "@maus-inc/voice-ai";
import { getAppState } from "../store";
import { DEFAULT_MODEL_SIZE, TranscriptionMode } from "../types/ai.types";
import { AudioSamples } from "../types/audio.types";
import { withAbortSignal } from "../utils/abort-signal.utils";
import { buildSpeechUploadWav } from "../utils/audio.utils";
import { analyzeSilence } from "../utils/audio-energy.utils";
import { getLocalTranscriptionSidecarManager } from "../sidecars";
import {
  getTranscriptionSidecarDeviceId,
  isGpuPreferredTranscriptionDevice,
  type LocalWhisperModel,
  normalizeLocalWhisperModel,
} from "../utils/local-transcription.utils";
import { getLogger } from "../utils/log.utils";
import { toSpeechmaticsLanguageCode } from "../utils/speechmatics.utils";
import { openaiCompatibleTranscribeAudio } from "../utils/openai-compatible-transcribe.utils";
import {
  gateSilentSegments,
  markSilentSegmentAudio,
  toTranscriptionSegments,
  type TranscriptionSegment,
} from "../utils/hallucination.utils";
import {
  createOpenAICompatibleFetch,
  secureFetch,
} from "../utils/secure-fetch.utils";
import { speachesTranscribeAudio } from "../utils/speaches.utils";
import {
  mergeTranscriptions,
  splitAudioTranscription,
} from "../utils/transcribe.utils";
import { BaseRepo } from "./base.repo";

type TranscriptionOptionsPayload = {
  model: LocalWhisperModel;
  preferGpu: boolean;
  deviceId?: string;
};

type TranscribeAudioMetadata = {
  inferenceDevice?: Nullable<string>;
  modelSize?: Nullable<string>;
  transcriptionMode?: Nullable<TranscriptionMode>;
};

type RepoTranscribeAudioInput = {
  samples: AudioSamples;
  sampleRate: number;
  prompt?: Nullable<string>;
  language?: string;
  /**
   * When false, the probability-gated silence handling is skipped entirely so
   * the raw provider transcript is preserved EXACTLY, for both single- and
   * multi-chunk audio. Defaults to true when omitted.
   */
  hallucinationFilterEnabled?: boolean;
  /**
   * Cancels in-flight and not-yet-started provider requests. Honored by every
   * provider that runs batch dictation (where pretranscription happens).
   *
   * Gladia is the exception, and it is an exception for the DICTATION path too, not only for
   * retranscription: `gladia` resolves to `GladiaTranscribeAudioRepo` in
   * `getTranscribeAudioRepo`, which is the provider every dictation uses. An earlier version of
   * this comment called the upload "used only for retranscription", which made the gap read as
   * narrow; it is not. `GladiaTranscribeAudioArgs` (`packages/voice-ai/src/gladia.utils.ts:26`)
   * carries no signal and the SDK owns its transport, so an upload already in flight cannot be
   * called off — cancellation takes effect only before the request is issued. The batch job the
   * upload creates is still deleted in a `finally` (`:950`), so cancelling leaves no remote job
   * behind, only the bytes already sent.
   */
  signal?: AbortSignal;
};

export type TranscribeAudioOutput = {
  text: string;
  metadata?: Nullable<TranscribeAudioMetadata>;
  warnings?: string[];
  /** Verbose Whisper segments (with `no_speech_prob`) when the provider returns them. */
  segments?: TranscriptionSegment[];
};

export type TranscribeSegmentInput = {
  samples: Float32Array;
  sampleRate: number;
  prompt?: Nullable<string>;
  language?: string;
  hallucinationFilterEnabled?: boolean;
  signal?: AbortSignal;
};

export type LocalTranscriptionSegment = {
  text: string;
  noSpeechProb: number;
};

export const NO_SPEECH_PROB_THRESHOLD = 0.6;

const HALLUCINATION_PHRASES = new Set(["thank you", "thanks", "you"]);
const TRAILING_PUNCTUATION = "!.?,";

const stripTrailingPunctuation = (value: string): string => {
  let end = value.length;
  while (end > 0 && TRAILING_PUNCTUATION.includes(value[end - 1] ?? "")) {
    end -= 1;
  }
  return value.slice(0, end);
};

const isHallucinationText = (text: string): boolean => {
  const normalized = stripTrailingPunctuation(text.trim().toLowerCase());
  if (normalized.length === 0) {
    return true;
  }
  return HALLUCINATION_PHRASES.has(normalized);
};

export const filterLocalTranscriptionSegments = (
  segments: readonly LocalTranscriptionSegment[],
): string => {
  return segments
    .filter((segment) => {
      if (segment.noSpeechProb <= NO_SPEECH_PROB_THRESHOLD) {
        return true;
      }
      return !isHallucinationText(segment.text);
    })
    .map((segment) => segment.text)
    .filter((text) => text.trim().length > 0)
    .join(" ");
};

export abstract class BaseTranscribeAudioRepo extends BaseRepo {
  protected readonly transcriptionMode: TranscriptionMode = "api";

  protected getSegmentDurationSec(): number {
    return 60;
  }

  protected getOverlapDurationSec(): number {
    return 5;
  }

  protected getBatchChunkCount(): number {
    return 3;
  }

  protected abstract transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput>;

  /**
   * Energy-based silence gate. Returns true when the samples are
   * near-silent (low RMS, low loudest-window energy, and low peak), so
   * a cloud provider cannot echo its dictionary/glossary prompt back as
   * a fake transcript. Logs the decision with the scope ("whole clip"
   * or "chunk") for diagnostics.
   */
  protected isNearSilent(
    samples: Float32Array,
    sampleRate: number,
    scope: string,
  ): boolean {
    const silence = analyzeSilence(samples, sampleRate);
    if (silence.silent) {
      getLogger().info(
        `Skipping transcription (${scope}): audio is near-silent (rms=${silence.rms.toExponential(2)}, peak=${silence.peak.toExponential(2)}, maxWindowRms=${silence.maxWindowRms.toExponential(2)})`,
      );
    }
    return silence.silent;
  }

  /**
   * Transcribes one chunk and, when filtering, measures the chunk's own audio
   * under its segments so the silence gate can see confident hallucinations.
   */
  private async transcribeChunk(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const output = await this.transcribeSegment(input);
    if (!input.hallucinationFilterEnabled) {
      return output;
    }
    return {
      ...output,
      segments: markSilentSegmentAudio(
        output.segments,
        input.samples,
        input.sampleRate,
      ),
    };
  }

  /**
   * Transcribes audio, automatically splitting long audio into segments
   * and merging the results.
   */
  async transcribeAudio(
    input: RepoTranscribeAudioInput,
  ): Promise<TranscribeAudioOutput> {
    // Keep one defensive Float32 copy without routing typed input through a
    // temporary number[]; hour-long provider chunks make that extra allocation
    // prohibitively expensive.
    const floatSamples =
      input.samples instanceof Float32Array
        ? input.samples.slice()
        : Float32Array.from(input.samples ?? []);

    if (floatSamples.length === 0) {
      return { text: "", metadata: null };
    }

    // Energy-based silence gate. Cloud providers (Gemini, Groq, OpenAI) are
    // biased by their prompt, which for us contains the user's dictionary:
    // on near-silent audio they return those glossary words instead of an
    // empty transcript. This is provider- and language-independent, unlike
    // `no_speech_prob` (which only some Whisper endpoints return). When the
    // filter is disabled the user wants the raw transcript, so skip it.
    const filterEnabled = input.hallucinationFilterEnabled ?? true;
    if (
      filterEnabled &&
      this.isNearSilent(floatSamples, input.sampleRate, "whole clip")
    ) {
      return {
        text: "",
        metadata: { transcriptionMode: this.transcriptionMode },
      };
    }

    const segmentDurationSec = this.getSegmentDurationSec();
    const segmentSampleCount = Math.floor(
      input.sampleRate * segmentDurationSec,
    );

    // If audio fits in a single segment, transcribe directly
    if (floatSamples.length <= segmentSampleCount) {
      return this.transcribeChunk({
        samples: floatSamples,
        sampleRate: input.sampleRate,
        prompt: input.prompt,
        language: input.language,
        hallucinationFilterEnabled: filterEnabled,
        signal: input.signal,
      });
    }

    return this.transcribeLongAudio(
      input,
      floatSamples,
      filterEnabled,
      segmentDurationSec,
    );
  }

  private async transcribeLongAudio(
    input: RepoTranscribeAudioInput,
    floatSamples: Float32Array,
    filterEnabled: boolean,
    segmentDurationSec: number,
  ): Promise<TranscribeAudioOutput> {
    const segments = splitAudioTranscription({
      sampleRate: input.sampleRate,
      samples: floatSamples,
      segmentDurationSec,
      overlapDurationSec: this.getOverlapDurationSec(),
    });
    const transcriptionTasks = segments.map((segmentSamples) => async () => {
      input.signal?.throwIfAborted();
      if (
        filterEnabled &&
        this.isNearSilent(segmentSamples, input.sampleRate, "chunk")
      ) {
        return { text: "", metadata: null };
      }
      return this.transcribeChunk({
        samples: segmentSamples,
        sampleRate: input.sampleRate,
        prompt: input.prompt,
        language: input.language,
        hallucinationFilterEnabled: filterEnabled,
        signal: input.signal,
      });
    });
    const results = await batchAsync(
      this.getBatchChunkCount(),
      transcriptionTasks,
    );
    const transcriptionTexts = results.map((result) => {
      const gated = filterEnabled ? gateSilentSegments(result.segments) : null;
      return gated ?? result.text;
    });
    const metadata = results.find((result) => result.metadata !== null)
      ?.metadata ?? {
      transcriptionMode: this.transcriptionMode,
    };
    return {
      text: mergeTranscriptions(transcriptionTexts),
      metadata,
      warnings: Array.from(
        new Set(results.flatMap((result) => result.warnings ?? [])),
      ),
    };
  }
}

export class LocalTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  protected override readonly transcriptionMode: TranscriptionMode = "local";

  // Local inference is single-threaded, process one at a time
  protected getBatchChunkCount(): number {
    return 1;
  }

  private resolveTranscriptionOptions(): TranscriptionOptionsPayload {
    const state = getAppState();
    const { device, modelSize } = state.settings.aiTranscription;
    getLogger().info("transcribing with", device, modelSize);

    return {
      model: normalizeLocalWhisperModel(modelSize || DEFAULT_MODEL_SIZE),
      preferGpu: isGpuPreferredTranscriptionDevice(device),
      deviceId: getTranscriptionSidecarDeviceId(device),
    };
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const options = this.resolveTranscriptionOptions();
    const sidecarManager = getLocalTranscriptionSidecarManager();
    const output = await sidecarManager.transcribe({
      model: options.model,
      preferGpu: options.preferGpu,
      samples: input.samples,
      sampleRate: input.sampleRate,
      initialPrompt: input.prompt ?? undefined,
      language: input.language,
      deviceId: options.deviceId,
      hallucinationFilterEnabled: input.hallucinationFilterEnabled !== false,
      signal: input.signal,
    });

    return {
      text: output.text,
      segments: output.segments,
      metadata: {
        inferenceDevice: output.inferenceDevice,
        modelSize: output.model,
        transcriptionMode: "local",
      },
    };
  }
}

export class GroqTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private groqApiKey: string;
  private model: TranscriptionModel;
  private customFetch?: CustomFetch;

  constructor(
    apiKey: string,
    model: string | null,
    customFetch: CustomFetch | null = secureFetch,
  ) {
    super();
    this.groqApiKey = apiKey;
    this.model = (model as TranscriptionModel) ?? "whisper-large-v3-turbo";
    this.customFetch = customFetch ?? undefined;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript, segments } = await groqTranscribeAudio({
      apiKey: this.groqApiKey,
      model: this.model,
      blob: wavBuffer,
      ext: "wav",
      prompt: input.prompt ?? undefined,
      language: input.language,
      // Without an injected fetch the SDK keeps its own transport.
      customFetch:
        this.customFetch && withAbortSignal(this.customFetch, input.signal),
    });

    return {
      text: transcript,
      segments: toTranscriptionSegments(segments),
      metadata: {
        inferenceDevice: "API • Groq",
        modelSize: this.model,
        transcriptionMode: "api",
      },
    };
  }
}

export class OpenAITranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private openaiApiKey: string;
  private model: OpenAITranscriptionModel;

  constructor(apiKey: string, model: string | null) {
    super();
    this.openaiApiKey = apiKey;
    this.model = model ?? "whisper-1";
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript, segments } = await openaiTranscribeAudio({
      apiKey: this.openaiApiKey,
      model: this.model,
      blob: wavBuffer,
      ext: "wav",
      prompt: input.prompt ?? undefined,
      language: input.language,
      customFetch: withAbortSignal(secureFetch, input.signal),
    });

    return {
      text: transcript,
      segments: toTranscriptionSegments(segments),
      metadata: {
        inferenceDevice: "API • OpenAI",
        modelSize: this.model,
        transcriptionMode: "api",
      },
    };
  }
}

export class AldeaTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private aldeaApiKey: string;

  constructor(apiKey: string) {
    super();
    this.aldeaApiKey = apiKey;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript } = await aldeaTranscribeAudio({
      apiKey: this.aldeaApiKey,
      blob: wavBuffer,
      ext: "wav",
      language: input.language,
      signal: input.signal,
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • Aldea",
        modelSize: null,
        transcriptionMode: "api",
      },
    };
  }
}

export class AssemblyAITranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private readonly apiKey: string;
  private readonly model: string | null;
  private readonly customFetch: typeof secureFetch;
  private readonly wordBoost: string[];

  constructor(
    apiKey: string,
    model: string | null,
    customFetch: typeof secureFetch = secureFetch,
    wordBoost: string[] = [],
  ) {
    super();
    this.apiKey = apiKey;
    this.model = model;
    this.customFetch = customFetch;
    this.wordBoost = wordBoost;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript } = await assemblyaiTranscribeAudio({
      apiKey: this.apiKey,
      model: this.model,
      blob: wavBuffer,
      language: input.language,
      wordBoost: this.wordBoost,
      customFetch: withAbortSignal(this.customFetch, input.signal),
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • AssemblyAI",
        modelSize: normalizeAssemblyAISpeechModel(this.model) ?? null,
        transcriptionMode: "api",
      },
    };
  }
}

export class ElevenLabsTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private apiKey: string;
  private readonly keyterms: string[];

  constructor(apiKey: string, keyterms: string[] = []) {
    super();
    this.apiKey = apiKey;
    this.keyterms = keyterms;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript } = await elevenlabsTranscribeAudio({
      apiKey: this.apiKey,
      blob: wavBuffer,
      ext: "wav",
      language: input.language,
      keyterms: this.keyterms,
      customFetch: withAbortSignal(secureFetch, input.signal),
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • ElevenLabs",
        modelSize: null,
        transcriptionMode: "api",
      },
    };
  }
}

export class DeepgramTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private apiKey: string;
  private model: string;
  private customFetch: typeof secureFetch;
  private readonly keyterms: string[];

  constructor(
    apiKey: string,
    model: string | null,
    customFetch: typeof secureFetch = secureFetch,
    keyterms: string[] = [],
  ) {
    super();
    this.apiKey = apiKey;
    this.model = model ?? "nova-3";
    this.customFetch = customFetch;
    this.keyterms = keyterms;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript } = await deepgramTranscribeAudio({
      apiKey: this.apiKey,
      model: this.model,
      blob: wavBuffer,
      ext: "wav",
      language: input.language,
      keyterms: this.keyterms,
      customFetch: withAbortSignal(this.customFetch, input.signal),
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • Deepgram",
        modelSize: this.model,
        transcriptionMode: "api",
      },
    };
  }
}

export class GladiaTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly customizations: GladiaCustomizations;

  constructor(
    apiKey: string,
    model: string | null,
    customizations: GladiaCustomizations,
  ) {
    super();
    this.apiKey = apiKey;
    this.model = model ?? "solaria-1";
    this.customizations = customizations;
  }

  protected override getSegmentDurationSec(): number {
    return 600;
  }

  protected override getBatchChunkCount(): number {
    return 1;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);
    const { text, warnings } = await gladiaTranscribeAudio({
      apiKey: this.apiKey,
      model: this.model,
      blob: wavBuffer,
      language: input.language ?? "auto",
      customizations: this.customizations,
      signal: input.signal,
    });

    return {
      text,
      warnings,
      metadata: {
        inferenceDevice: "API • Gladia",
        // gladiaTranscribeAudio normalizes legacy/unsupported persisted values
        // before issuing its request, so History must record that actual model.
        modelSize: normalizeGladiaModel(this.model),
        transcriptionMode: "api",
      },
    };
  }
}

export class XaiTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private apiKey: string;

  constructor(apiKey: string) {
    super();
    this.apiKey = apiKey;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript } = await xaiTranscribeAudio({
      apiKey: this.apiKey,
      blob: wavBuffer,
      ext: "wav",
      language: input.language,
      customFetch: withAbortSignal(secureFetch, input.signal),
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • Grok",
        modelSize: "xAI Speech to Text",
        transcriptionMode: "api",
      },
    };
  }
}

const SPEECHMATICS_BATCH_JOBS_URL =
  "https://eu1.asr.api.speechmatics.com/v2/jobs";
const SPEECHMATICS_BATCH_POLL_MS = 2_000;
const SPEECHMATICS_BATCH_TIMEOUT_MS = 120_000;

type SpeechmaticsJobResponse = {
  id?: unknown;
  status?: unknown;
  txt?: unknown;
  job?: { status?: unknown };
};

export class SpeechmaticsTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private readonly apiKey: string;

  constructor(apiKey: string) {
    super();
    this.apiKey = apiKey;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const deadline = Date.now() + SPEECHMATICS_BATCH_TIMEOUT_MS;
    const submitted = await this.submitJob(input, deadline);
    const initialStatus = this.readJobStatus(submitted);
    this.assertJobCanContinue(initialStatus, deadline, input.signal);
    if (initialStatus === "rejected") {
      throw new Error("Speechmatics rejected the transcription job");
    }
    if (initialStatus === "done" && typeof submitted.txt === "string") {
      return this.speechmaticsOutput(submitted.txt);
    }
    const jobId = this.requireJobId(submitted.id);
    await this.waitForCompletion(jobId, initialStatus, deadline, input.signal);
    this.assertJobCanContinue("done", deadline, input.signal);
    return this.downloadTranscript(jobId, deadline, input.signal);
  }

  private async beforeDeadline<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    deadline: number,
    outerSignal?: AbortSignal,
  ): Promise<T> {
    if (outerSignal?.aborted) {
      throw outerSignal.reason ?? new DOMException("Aborted", "AbortError");
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error("Speechmatics batch transcription timed out");
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let abortListener: (() => void) | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error("Speechmatics batch transcription timed out");
        controller.abort(error);
        reject(error);
      }, remaining);
    });
    const aborted = new Promise<never>((_resolve, reject) => {
      abortListener = () => {
        const reason =
          outerSignal?.reason ?? new DOMException("Aborted", "AbortError");
        controller.abort(reason);
        reject(reason);
      };
      outerSignal?.addEventListener("abort", abortListener, { once: true });
      if (outerSignal?.aborted) abortListener();
    });
    try {
      return await Promise.race([
        Promise.resolve().then(() => operation(controller.signal)),
        timeout,
        aborted,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (abortListener)
        outerSignal?.removeEventListener("abort", abortListener);
    }
  }

  private async readResponse<T>(
    response: Response,
    signal: AbortSignal,
    read: () => Promise<T>,
  ): Promise<T> {
    if (signal.aborted) {
      void response.body?.cancel().catch(() => undefined);
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    let abortListener: (() => void) | null = null;
    const aborted = new Promise<never>((_resolve, reject) => {
      abortListener = () => {
        void response.body?.cancel(signal.reason).catch(() => undefined);
        reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      };
      signal.addEventListener("abort", abortListener, { once: true });
      if (signal.aborted) abortListener();
    });
    try {
      return await Promise.race([read(), aborted]);
    } finally {
      if (abortListener) signal.removeEventListener("abort", abortListener);
    }
  }

  private async submitJob(
    input: TranscribeSegmentInput,
    deadline: number,
  ): Promise<SpeechmaticsJobResponse> {
    const wav = buildSpeechUploadWav(input.samples, input.sampleRate);
    const form = new FormData();
    form.append(
      "data_file",
      new Blob([wav], { type: "audio/wav" }),
      "audio.wav",
    );
    const language =
      toSpeechmaticsLanguageCode(input.language || "en", {
        allowAutomatic: true,
      }) ?? "en";
    const transcriptionConfig: Record<string, unknown> = { language };
    if (language === "auto") {
      // Speechmatics may reject auto-detected jobs when confidence is low
      // unless an explicit policy is supplied. Keep the best available result
      // instead of turning short/noisy dictation into a terminal job failure.
      transcriptionConfig.language_identification_config = {
        low_confidence_action: "allow",
      };
    }
    form.append(
      "config",
      JSON.stringify({
        type: "transcription",
        transcription_config: transcriptionConfig,
      }),
    );
    return this.beforeDeadline(
      async (signal) => {
        const request = withAbortSignal(secureFetch, signal);
        const response = await request(SPEECHMATICS_BATCH_JOBS_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${this.apiKey.trim()}` },
          body: form,
          signal,
        });
        if (!response.ok) {
          throw new Error(
            `Speechmatics batch submission failed (${response.status})`,
          );
        }
        return this.readResponse(
          response,
          signal,
          () => response.json() as Promise<SpeechmaticsJobResponse>,
        );
      },
      deadline,
      input.signal,
    );
  }

  private requireJobId(value: unknown): string {
    if (typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) {
      return value;
    }
    throw new Error("Speechmatics returned an invalid batch job identifier");
  }

  private async waitForCompletion(
    jobId: string,
    initialStatus: string,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const jobUrl = `${SPEECHMATICS_BATCH_JOBS_URL}/${encodeURIComponent(jobId)}`;
    let status = initialStatus;
    while (status !== "done") {
      this.assertJobCanContinue(status, deadline, signal);
      const remaining = deadline - Date.now();
      let pollTimer: ReturnType<typeof setTimeout> | null = null;
      let abortPoll: (() => void) | null = null;
      try {
        await new Promise<void>((resolve, reject) => {
          pollTimer = setTimeout(
            resolve,
            Math.min(SPEECHMATICS_BATCH_POLL_MS, remaining),
          );
          abortPoll = () => {
            if (pollTimer) clearTimeout(pollTimer);
            reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
          };
          signal?.addEventListener("abort", abortPoll, { once: true });
          if (signal?.aborted) abortPoll();
        });
      } finally {
        if (pollTimer) clearTimeout(pollTimer);
        if (abortPoll) signal?.removeEventListener("abort", abortPoll);
      }
      this.assertJobCanContinue(status, deadline, signal);
      const job = await this.beforeDeadline(
        async (requestSignal) => {
          const request = withAbortSignal(secureFetch, requestSignal);
          const response = await request(jobUrl, {
            headers: { Authorization: `Bearer ${this.apiKey.trim()}` },
            signal: requestSignal,
          });
          if (!response.ok) {
            throw new Error(
              `Speechmatics batch status request failed (${response.status})`,
            );
          }
          return this.readResponse(
            response,
            requestSignal,
            () => response.json() as Promise<SpeechmaticsJobResponse>,
          );
        },
        deadline,
        signal,
      );
      status = this.readJobStatus(job);
      this.assertJobCanContinue(status, deadline, signal);
    }
  }

  private assertJobCanContinue(
    status: string,
    deadline: number,
    signal?: AbortSignal,
  ): void {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    if (["rejected", "deleted", "expired"].includes(status)) {
      throw new Error("Speechmatics could not complete the transcription job");
    }
    if (Date.now() >= deadline) {
      throw new Error("Speechmatics batch transcription timed out");
    }
  }

  private readJobStatus(job: SpeechmaticsJobResponse): string {
    if (typeof job.status === "string") return job.status;
    return typeof job.job?.status === "string" ? job.job.status : "";
  }

  private async downloadTranscript(
    jobId: string,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<TranscribeAudioOutput> {
    const jobUrl = `${SPEECHMATICS_BATCH_JOBS_URL}/${encodeURIComponent(jobId)}`;
    const text = await this.beforeDeadline(
      async (requestSignal) => {
        const request = withAbortSignal(secureFetch, requestSignal);
        const response = await request(`${jobUrl}/transcript?format=txt`, {
          headers: { Authorization: `Bearer ${this.apiKey.trim()}` },
          signal: requestSignal,
        });
        if (!response.ok) {
          throw new Error(
            `Speechmatics transcript download failed (${response.status})`,
          );
        }
        return this.readResponse(response, requestSignal, () =>
          response.text(),
        );
      },
      deadline,
      signal,
    );
    return this.speechmaticsOutput(text);
  }

  private speechmaticsOutput(text: string): TranscribeAudioOutput {
    return {
      text: text.slice(0, MAX_TRANSCRIPT_CHARACTERS),
      metadata: {
        inferenceDevice: "API • Speechmatics (Batch)",
        transcriptionMode: "api",
      },
    };
  }
}

export class AzureTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private azureSubscriptionKey: string;
  private azureRegion: string;
  private readonly phrases: string[];

  constructor(subscriptionKey: string, region: string, phrases: string[] = []) {
    super();
    this.azureSubscriptionKey = subscriptionKey;
    this.azureRegion = region;
    this.phrases = phrases;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript } = await azureTranscribeAudio({
      subscriptionKey: this.azureSubscriptionKey,
      region: this.azureRegion,
      blob: wavBuffer,
      phrases: this.phrases,
      language: input.language,
      signal: input.signal,
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • Azure",
        modelSize: null,
        transcriptionMode: "api",
      },
    };
  }
}

export class GeminiTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private geminiApiKey: string;
  private model: GeminiTranscriptionModel;
  private readonly customVocabulary: string[];
  private resolvedModel: GeminiTranscriptionModel | null = null;

  constructor(
    apiKey: string,
    model: string | null,
    customVocabulary: string[] = [],
  ) {
    super();
    this.geminiApiKey = apiKey;
    // Default model is GEMINI_TRANSCRIPTION_MODELS[0] (currently
    // gemini-3.5-transcribe dedicated STT). Previously defaulted to
    // gemini-2.5-flash general model; bump to dedicated transcribe for
    // better accuracy and lower cost. Intentional upgrade.
    this.model = model ?? GEMINI_TRANSCRIPTION_MODELS[0];
    this.customVocabulary = customVocabulary;
  }

  private async transcribeWithModel(
    input: TranscribeSegmentInput,
    model: GeminiTranscriptionModel,
    wavBuffer: ArrayBuffer,
  ): Promise<string> {
    const { text } = await geminiTranscribeAudio({
      apiKey: this.geminiApiKey,
      model,
      blob: wavBuffer,
      mimeType: "audio/wav",
      prompt: input.prompt ?? undefined,
      language: input.language,
      // Pass explicit array (even empty) to prevent prompt fallback that
      // would treat localized instructions as vocabulary terms.
      customVocabulary: this.customVocabulary,
      transcriptionMode: "verbatim",
      customFetch: withAbortSignal(secureFetch, input.signal),
      // Every sibling provider that takes a signal passes it -- Aldea (:485),
      // Azure (:728), Speaches (:870), OpenRouter (:963). It is separate from
      // `customFetch` and not redundant with it: the wrapper binds the abort to the
      // HTTP requests, while this reaches the poll loop's `delay(...)` between
      // attempts. Without it a cancel left the loop running to its own
      // FILE_POLL_DEADLINE_MS -- measured at 31,150ms and 19 polls after an abort at
      // 300ms, against 302ms and 2 polls with it.
      signal: input.signal,
    });
    return text;
  }

  // The live transcription model is not a valid target for this batch path.
  // On access failures, select a general batch-capable model, not another
  // dedicated transcription model or the Realtime-only model; the fallback
  // reports that model switch and its vocabulary limitation in history.
  private fallbackModelMessage(
    effectiveModel: GeminiTranscriptionModel,
    fallbackModel: GeminiTranscriptionModel,
  ): string {
    return `${effectiveModel} was unavailable, so this dictation used ${fallbackModel} instead. That model does not accept dictionary terms, so the custom vocabulary was not applied.`;
  }

  private isModelAccessFailure(error: unknown): boolean {
    const status =
      error instanceof Error && "status" in error
        ? (error as { status?: number }).status
        : undefined;
    return status === 403 || status === 404;
  }

  private async transcribeWithFallback(
    input: TranscribeSegmentInput,
    wavBuffer: ArrayBuffer,
    warnings: string[],
  ): Promise<{ transcript: string; usedModel: GeminiTranscriptionModel }> {
    // Cache resolved model after first fallback to avoid 403 per segment.
    const effectiveModel = this.resolvedModel ?? this.model;
    try {
      const transcript = await this.transcribeWithModel(
        input,
        effectiveModel,
        wavBuffer,
      );
      if (!this.resolvedModel) this.resolvedModel = effectiveModel;
      return { transcript, usedModel: effectiveModel };
    } catch (error) {
      const canFallBack =
        isGeminiTranscribeModel(effectiveModel) &&
        this.isModelAccessFailure(error);
      const fallbackModel = canFallBack
        ? (GEMINI_TRANSCRIPTION_MODELS.find(
            (m) =>
              !isGeminiTranscribeModel(m) &&
              m !== GEMINI_LIVE_TRANSCRIPTION_MODEL,
          ) as GeminiTranscriptionModel | undefined)
        : undefined;
      if (!fallbackModel) throw error;
      const transcript = await this.transcribeWithModel(
        input,
        fallbackModel,
        wavBuffer,
      );
      this.resolvedModel = fallbackModel;
      warnings.push(this.fallbackModelMessage(effectiveModel, fallbackModel));
      return { transcript, usedModel: fallbackModel };
    }
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);
    // Only ever non-empty when the fallback below changed the model, so the
    // common path returns exactly the shape it returned before.
    const warnings: string[] = [];
    const { transcript, usedModel } = await this.transcribeWithFallback(
      input,
      wavBuffer,
      warnings,
    );

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • Gemini",
        modelSize: usedModel,
        transcriptionMode: "api" as TranscriptionMode,
      },
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }
}

export class SpeachesTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private baseUrl: string;
  private model: string;

  constructor(baseUrl: string, model: string) {
    super();
    this.baseUrl = baseUrl;
    this.model = model;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript } = await speachesTranscribeAudio({
      baseUrl: this.baseUrl,
      model: this.model,
      blob: wavBuffer,
      ext: "wav",
      prompt: input.prompt ?? undefined,
      language: input.language,
      signal: input.signal,
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • Speaches",
        modelSize: this.model,
        transcriptionMode: "api",
      },
    };
  }
}

export class OpenAICompatibleTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private baseUrl: string;
  private model: string;
  private apiKey?: string;
  private transcriptionPath?: string;
  private customFetch: typeof secureFetch;

  constructor(
    apiKeyId: string,
    baseUrl: string,
    model: string,
    apiKey?: string,
    transcriptionPath?: string,
    requestScopeId?: string | null,
  ) {
    super();
    this.baseUrl = baseUrl;
    this.model = model;
    this.apiKey = apiKey;
    this.transcriptionPath = transcriptionPath;
    this.customFetch = createOpenAICompatibleFetch(apiKeyId, requestScopeId);
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);

    const { text: transcript, segments } =
      await openaiCompatibleTranscribeAudio({
        baseUrl: this.baseUrl,
        model: this.model,
        apiKey: this.apiKey,
        blob: wavBuffer,
        ext: "wav",
        prompt: input.prompt ?? undefined,
        language: input.language,
        transcriptionPath: this.transcriptionPath,
        customFetch: withAbortSignal(this.customFetch, input.signal),
      });

    return {
      text: transcript,
      segments,
      metadata: {
        inferenceDevice: "API • OpenAI Compatible",
        modelSize: this.model,
        transcriptionMode: "api",
      },
    };
  }
}

export class OpenRouterTranscribeAudioRepo extends BaseTranscribeAudioRepo {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly customFetch?: CustomFetch;

  constructor(
    apiKey: string,
    model: string | null,
    customFetch: CustomFetch | null = secureFetch,
  ) {
    super();
    this.apiKey = apiKey;
    this.model = model ?? "openai/whisper-large-v3";
    this.customFetch = customFetch ?? undefined;
  }

  protected async transcribeSegment(
    input: TranscribeSegmentInput,
  ): Promise<TranscribeAudioOutput> {
    const wavBuffer = buildSpeechUploadWav(input.samples, input.sampleRate);
    const { text: transcript } = await openrouterTranscribeAudio({
      apiKey: this.apiKey,
      model: this.model,
      blob: wavBuffer,
      ext: "wav",
      prompt: input.prompt ?? undefined,
      language: input.language,
      signal: input.signal,
      // Without an injected fetch the SDK keeps its own transport, and the
      // redaction and certificate checks this app relies on never run against
      // the response.
      customFetch:
        this.customFetch && withAbortSignal(this.customFetch, input.signal),
    });

    return {
      text: transcript,
      metadata: {
        inferenceDevice: "API • OpenRouter",
        modelSize: this.model,
        transcriptionMode: "api",
      },
    };
  }
}
