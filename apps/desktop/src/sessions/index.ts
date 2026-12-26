import {
  isOpenAIRealtimeTranscriptionModel,
  GEMINI_LIVE_TRANSCRIPTION_MODEL,
} from "@maus-inc/voice-ai";
import { ApiKeyProvider } from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import { getAppState } from "../store";
import { TranscriptionSession } from "../types/transcription-session.types";
import type {
  ApiTranscriptionPrefs,
  TranscriptionPrefs,
} from "../types/transcription-prefs.types";
import { AssemblyAITranscriptionSession } from "./assemblyai-transcription-session";
import type { AudioChunkAdmission } from "./audio-chunk-events";
import { AzureTranscriptionSession } from "./azure-transcription-session";
import { BatchTranscriptionSession } from "./batch-transcription-session";
import { instrumentStreamingSession } from "./streaming-session-metrics";
import { DeepgramTranscriptionSession } from "./deepgram-transcription-session";
import { ElevenLabsTranscriptionSession } from "./elevenlabs-transcription-session";
import { GladiaTranscriptionSession } from "./gladia-transcription-session";
import { GeminiLiveTranscriptionSession } from "./gemini-live-transcription-session";
import { LocalTranscriptionSession } from "./local-transcription-session";
import { OpenAIRealtimeTranscriptionSession } from "./openai-realtime-transcription-session";
import { SonioxTranscriptionSession } from "./soniox-transcription-session";
import { SpeechmaticsTranscriptionSession } from "./speechmatics-transcription-session";
import { XaiTranscriptionSession } from "./xai-transcription-session";
import { CustomWebSocketTranscriptionSession } from "./custom-websocket-transcription-session";
import {
  createSpeachesRealtimeConfig,
  supportsSpeachesRealtime,
} from "../utils/speaches-realtime.utils";

export { AssemblyAITranscriptionSession } from "./assemblyai-transcription-session";
export { AzureTranscriptionSession } from "./azure-transcription-session";
export { BatchTranscriptionSession } from "./batch-transcription-session";
export { DeepgramTranscriptionSession } from "./deepgram-transcription-session";
export { ElevenLabsTranscriptionSession } from "./elevenlabs-transcription-session";
export { GladiaTranscriptionSession } from "./gladia-transcription-session";
export { GeminiLiveTranscriptionSession } from "./gemini-live-transcription-session";
export { OpenAIRealtimeTranscriptionSession } from "./openai-realtime-transcription-session";
export { SonioxTranscriptionSession } from "./soniox-transcription-session";
export { SpeechmaticsTranscriptionSession } from "./speechmatics-transcription-session";
export { XaiTranscriptionSession } from "./xai-transcription-session";
export { CustomWebSocketTranscriptionSession } from "./custom-websocket-transcription-session";

/**
 * How a session handles the microphone audio, which is the fact the
 * audio-transmission disclosure has to describe.
 *
 * - `local` never leaves the machine.
 * - `live-streaming` uploads chunks while the user is still talking, so audio
 *   already sent cannot be recalled.
 * - `after-stop` records locally and uploads only once recording stops, so a
 *   cancel before that point sends nothing.
 */
export type TranscriptionSessionKind =
  "local" | "live-streaming" | "after-stop";

type CloudTranscriptionPlan = {
  kind: "live-streaming" | "after-stop";
  supportsSelection?: (
    prefs: Pick<
      ApiTranscriptionPrefs,
      "transcriptionModel" | "customStreamingConfig" | "baseUrl" | "apiKeyValue"
    >,
  ) => boolean;
  build: (prefs: ApiTranscriptionPrefs) => TranscriptionSession;
};

const readAzureRegion = (apiKeyId: string): string =>
  getRec(getAppState().apiKeyById, apiKeyId)?.azureRegion || "eastus";

const supportsOpenAIRealtimeTranscription = (model: string | null): boolean =>
  model == null ||
  model.trim() === "" ||
  isOpenAIRealtimeTranscriptionModel(model);

const supportsGeminiLiveTranscription = (model: string | null): boolean =>
  model == null ||
  model.trim() === "" ||
  model === GEMINI_LIVE_TRANSCRIPTION_MODEL;

/**
 * Every provider that gets a session class of its own, with the kind that class
 * actually behaves as.
 *
 * The kind lives in the same entry as the constructor on purpose. The
 * disclosure copy and the dispatch path used to be separate lists, so a provider
 * added to one and not the other produced copy that described a session the app
 * never built. Here a provider cannot be made streaming without the constructor
 * that streams, and vice versa.
 *
 * A provider absent from this table is handled by `BatchTranscriptionSession`,
 * which uploads only after recording stops.
 *
 * `supportsStreaming()` controls whether finalized provider segments may reach
 * the live-output strategy. The explicit kind remains the source for privacy
 * disclosure and subscription-failure recovery because those need to describe
 * the complete audio transport, not only visible transcript events.
 */
const CLOUD_TRANSCRIPTION_PLANS: Readonly<
  Partial<Record<ApiKeyProvider, CloudTranscriptionPlan>>
> = {
  openai: {
    kind: "live-streaming",
    supportsSelection: (prefs) =>
      supportsOpenAIRealtimeTranscription(prefs.transcriptionModel),
    build: (prefs) =>
      new OpenAIRealtimeTranscriptionSession(
        prefs.apiKeyValue,
        prefs.transcriptionModel,
      ),
  },
  "openai-compatible": {
    kind: "live-streaming",
    supportsSelection: (prefs) =>
      prefs.customStreamingConfig?.protocol === "openai-realtime" &&
      Boolean(prefs.customStreamingConfig.model.trim()),
    build: (prefs) =>
      new OpenAIRealtimeTranscriptionSession(
        prefs.apiKeyValue,
        prefs.customStreamingConfig?.protocol === "openai-realtime"
          ? prefs.customStreamingConfig.model
          : prefs.transcriptionModel,
        prefs.customStreamingConfig?.protocol === "openai-realtime"
          ? prefs.customStreamingConfig
          : null,
      ),
  },
  "custom-websocket": {
    kind: "live-streaming",
    build: (prefs) =>
      new CustomWebSocketTranscriptionSession(
        prefs.customStreamingConfig,
        prefs.apiKeyValue,
      ),
  },
  assemblyai: {
    kind: "live-streaming",
    build: (prefs) => new AssemblyAITranscriptionSession(prefs.apiKeyValue),
  },
  deepgram: {
    kind: "live-streaming",
    build: (prefs) => new DeepgramTranscriptionSession(prefs.apiKeyValue),
  },
  elevenlabs: {
    kind: "live-streaming",
    build: (prefs) => new ElevenLabsTranscriptionSession(prefs.apiKeyValue),
  },
  gladia: {
    kind: "live-streaming",
    build: (prefs) =>
      new GladiaTranscriptionSession(
        prefs.apiKeyValue,
        prefs.transcriptionModel,
      ),
  },
  azure: {
    kind: "live-streaming",
    build: (prefs) =>
      new AzureTranscriptionSession(
        prefs.apiKeyValue,
        readAzureRegion(prefs.apiKeyId),
      ),
  },
  gemini: {
    kind: "live-streaming",
    supportsSelection: (prefs) =>
      supportsGeminiLiveTranscription(prefs.transcriptionModel),
    build: (prefs) => new GeminiLiveTranscriptionSession(prefs.apiKeyValue),
  },
  soniox: {
    kind: "live-streaming",
    build: (prefs) => new SonioxTranscriptionSession(prefs.apiKeyValue),
  },
  speechmatics: {
    kind: "live-streaming",
    build: (prefs) => new SpeechmaticsTranscriptionSession(prefs.apiKeyValue),
  },
  speaches: {
    kind: "live-streaming",
    supportsSelection: (prefs) => supportsSpeachesRealtime(prefs.baseUrl),
    build: (prefs) =>
      new OpenAIRealtimeTranscriptionSession(
        prefs.apiKeyValue,
        prefs.transcriptionModel || createSpeachesRealtimeConfig({}).model,
        createSpeachesRealtimeConfig({
          baseUrl: prefs.baseUrl,
          model: prefs.transcriptionModel,
          apiKey: prefs.apiKeyValue,
        }),
      ),
  },
  xai: {
    kind: "live-streaming",
    build: (prefs) => new XaiTranscriptionSession(prefs.apiKeyValue),
  },
};

export const createTranscriptionSession = (
  prefs: TranscriptionPrefs,
  getAdmission: () => AudioChunkAdmission | null = () => null,
  activationOrigin = false,
): TranscriptionSession => {
  if (prefs.mode === "api") {
    const plan = CLOUD_TRANSCRIPTION_PLANS[prefs.provider];
    if (plan) {
      if (plan.supportsSelection && !plan.supportsSelection(prefs)) {
        return new BatchTranscriptionSession();
      }
      return instrumentStreamingSession(plan.build(prefs), prefs.provider);
    }
  }

  if (prefs.mode === "local") {
    return new LocalTranscriptionSession(getAdmission, activationOrigin);
  }

  return new BatchTranscriptionSession();
};

/**
 * The kind of session a provider and mode produce, read from the same table
 * `createTranscriptionSession` builds its class from.
 *
 * Takes the mode and provider rather than a resolved `TranscriptionPrefs` so the
 * onboarding surface can ask before any key is saved. An unknown or missing
 * provider is treated as `after-stop`, which is what dispatch does with it.
 */
export const resolveTranscriptionSessionKind = (args: {
  mode: "local" | "api";
  provider: ApiKeyProvider | null;
  transcriptionModel?: string | null;
  customStreamingConfig?: ApiTranscriptionPrefs["customStreamingConfig"];
  baseUrl?: string | null;
}): TranscriptionSessionKind => {
  if (args.mode === "local") {
    return "local";
  }
  const plan = args.provider
    ? CLOUD_TRANSCRIPTION_PLANS[args.provider]
    : undefined;
  if (
    plan?.supportsSelection &&
    !plan.supportsSelection({
      transcriptionModel: args.transcriptionModel ?? null,
      customStreamingConfig: args.customStreamingConfig ?? null,
      baseUrl: args.baseUrl ?? null,
      apiKeyValue: "",
    })
  ) {
    return "after-stop";
  }
  return plan?.kind ?? "after-stop";
};
