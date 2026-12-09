import type { ApiKeyProvider } from "@maus-inc/types";
export { supportsBatchTranscription } from "./transcription-capabilities";
import { Nullable } from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import { getAppState } from "../store";
import { buildGladiaCustomizations } from "../utils/gladia.utils";
import { getLogger } from "../utils/log.utils";
import { OLLAMA_DEFAULT_URL } from "../utils/ollama.utils";
import { buildOpenAICompatibleUrl } from "../utils/openai-compatible.utils";
import {
  createOpenAICompatibleFetch,
  secureFetch,
} from "../utils/secure-fetch.utils";
import {
  ASSEMBLYAI_WORD_BOOST_BUDGET,
  AZURE_PHRASE_LIST_BUDGET,
  buildProviderVocabulary,
  collectDictionaryEntries,
  DEEPGRAM_KEYTERM_BUDGET,
  ELEVENLABS_BATCH_KEYTERMS_BUDGET,
  GEMINI_CUSTOM_VOCABULARY_BUDGET,
  VocabularyBudget,
} from "../utils/prompt.utils";
import {
  GEMINI_LIVE_TRANSCRIPTION_MODEL,
  GEMINI_TRANSCRIPTION_MODELS,
  isGeminiTranscribeModel,
} from "@maus-inc/voice-ai";
import {
  ApiGenerativePrefs,
  GenerativePrefs,
  getAgentModePrefs,
  getGenerativePrefs,
  getMyUserPreferences,
  getTranscriptionPrefs,
} from "../utils/user.utils";
import type { ApiTranscriptionPrefs } from "../types/transcription-prefs.types";
import { BaseApiKeyRepo, LocalApiKeyRepo } from "./api-key.repo";
import { BaseAppTargetRepo, LocalAppTargetRepo } from "./app-target.repo";
import { BaseAuthRepo, PersonalAuthRepo } from "./auth.repo";
import {
  BaseConversationRepo,
  LocalConversationRepo,
} from "./conversation.repo";
import {
  BaseDailyActivityRepo,
  LocalDailyActivityRepo,
} from "./daily-activity.repo";
import {
  AzureOpenAIGenerateTextRepo,
  BaseGenerateTextRepo,
  CerebrasGenerateTextRepo,
  ClaudeGenerateTextRepo,
  DeepseekGenerateTextRepo,
  GeminiGenerateTextRepo,
  GroqGenerateTextRepo,
  OllamaGenerateTextRepo,
  OpenAICompatibleGenerateTextRepo,
  OpenAIGenerateTextRepo,
  OpenRouterGenerateTextRepo,
} from "./generate-text.repo";
import { BaseHotkeyRepo, LocalHotkeyRepo } from "./hotkey.repo";
import { BaseMemberRepo, LocalMemberRepo } from "./member.repo";
import { BaseNativeRepo, LocalNativeRepo } from "./native.repo";
import {
  AldeaModelProviderRepo,
  AssemblyAIModelProviderRepo,
  AzureModelProviderRepo,
  BaseModelProviderRepo,
  CerebrasModelProviderRepo,
  ClaudeModelProviderRepo,
  DeepgramModelProviderRepo,
  DeepSeekModelProviderRepo,
  ElevenLabsModelProviderRepo,
  GeminiModelProviderRepo,
  GladiaModelProviderRepo,
  GroqModelProviderRepo,
  OllamaModelProviderRepo,
  OpenAICompatibleModelProviderRepo,
  OpenAIModelProviderRepo,
  OpenRouterModelProviderRepo,
  SpeachesModelProviderRepo,
  SonioxModelProviderRepo,
  SpeechmaticsModelProviderRepo,
  XaiModelProviderRepo,
} from "./model-provider.repo";
import {
  BasePairedRemoteDeviceRepo,
  LocalPairedRemoteDeviceRepo,
} from "./paired-remote-device.repo";
import {
  BaseUserPreferencesRepo,
  LocalUserPreferencesRepo,
} from "./preferences.repo";
import {
  BaseRemoteReceiverRepo,
  LocalRemoteReceiverRepo,
} from "./remote-receiver.repo";
import { BaseStorageRepo, LocalStorageRepo } from "./storage.repo";
import { BaseTermRepo, LocalTermRepo } from "./term.repo";
import { BaseToneRepo, LocalToneRepo } from "./tone.repo";
import { ToolRepo } from "./tool.repo";
import {
  AldeaTranscribeAudioRepo,
  AssemblyAITranscribeAudioRepo,
  AzureTranscribeAudioRepo,
  BaseTranscribeAudioRepo,
  DeepgramTranscribeAudioRepo,
  ElevenLabsTranscribeAudioRepo,
  GladiaTranscribeAudioRepo,
  GeminiTranscribeAudioRepo,
  GroqTranscribeAudioRepo,
  LocalTranscribeAudioRepo,
  OpenAICompatibleTranscribeAudioRepo,
  OpenAITranscribeAudioRepo,
  SpeechmaticsTranscribeAudioRepo,
  OpenRouterTranscribeAudioRepo,
  SpeachesTranscribeAudioRepo,
  XaiTranscribeAudioRepo,
} from "./transcribe-audio.repo";
import {
  BaseTranscriptionRepo,
  LocalTranscriptionRepo,
} from "./transcription.repo";
import { BaseUserRepo, LocalUserRepo } from "./user.repo";
export { BaseModelProviderRepo } from "./model-provider.repo";

// The mausVoice Cloud backend (hosted AI, membership, billing) and the
// enterprise self-hosted gateway were both deprecated and removed in 0.1.6.
// Every repo factory now resolves to a local implementation.

export const getMemberRepo = (): BaseMemberRepo => {
  return new LocalMemberRepo();
};

export const getAuthRepo = (): BaseAuthRepo => {
  return new PersonalAuthRepo();
};

export const getUserRepo = (): BaseUserRepo => {
  return new LocalUserRepo();
};

export const getUserPreferencesRepo = (): BaseUserPreferencesRepo => {
  return new LocalUserPreferencesRepo();
};

export const getPairedRemoteDeviceRepo = (): BasePairedRemoteDeviceRepo => {
  return new LocalPairedRemoteDeviceRepo();
};

export const getRemoteReceiverRepo = (): BaseRemoteReceiverRepo => {
  return new LocalRemoteReceiverRepo();
};

export const getTranscriptionRepo = (): BaseTranscriptionRepo => {
  return new LocalTranscriptionRepo();
};

export const getDailyActivityRepo = (): BaseDailyActivityRepo => {
  return new LocalDailyActivityRepo();
};

export const getAppTargetRepo = (): BaseAppTargetRepo => {
  return new LocalAppTargetRepo();
};

export const getTermRepo = (): BaseTermRepo => {
  return new LocalTermRepo();
};

export const getHotkeyRepo = (): BaseHotkeyRepo => {
  return new LocalHotkeyRepo();
};

export const getApiKeyRepo = (): BaseApiKeyRepo => {
  return new LocalApiKeyRepo();
};

export const getToneRepo = (): BaseToneRepo => {
  return new LocalToneRepo();
};

export const getStorageRepo = (): BaseStorageRepo => {
  return new LocalStorageRepo();
};

export const getConversationRepo = (): BaseConversationRepo => {
  return new LocalConversationRepo();
};

export { getChatMessageRepo } from "./chat-message.repo";

export const getToolRepo = (): ToolRepo => {
  return new ToolRepo();
};

export const getNativeRepo = (): BaseNativeRepo => {
  return new LocalNativeRepo();
};

export type GenerateTextRepoOutput = {
  repo: Nullable<BaseGenerateTextRepo>;
  apiKeyId: Nullable<string>;
  provider: Nullable<string>;
  warnings: string[];
};

const getGenTextRepoInternal = ({
  prefs,
}: {
  prefs: GenerativePrefs;
}): GenerateTextRepoOutput => {
  if (prefs.mode !== "api") {
    return {
      repo: null,
      apiKeyId: null,
      provider: null,
      warnings: prefs.warnings,
    };
  }

  const state = getAppState();
  const apiKeyRecord = getRec(state.apiKeyById, prefs.apiKeyId);

  const builders: Partial<
    Record<
      ApiKeyProvider,
      (prefs: ApiGenerativePrefs) => BaseGenerateTextRepo | null
    >
  > = {
    ollama: (p) => {
      const baseUrl = apiKeyRecord?.baseUrl || OLLAMA_DEFAULT_URL;
      const model = p.postProcessingModel;
      const ollamaApiKey = apiKeyRecord?.keyFull || undefined;
      getLogger().verbose(
        `Configuring Ollama repo with baseUrl=${baseUrl} and model=${model}`,
      );
      if (!model) {
        p.warnings.push("No model configured for Ollama post-processing.");
        return null;
      }
      return new OllamaGenerateTextRepo(`${baseUrl}/v1`, model, ollamaApiKey);
    },
    "openai-compatible": (p) => {
      const baseUrl = apiKeyRecord?.baseUrl;
      const model = p.postProcessingModel;
      const providerApiKey = apiKeyRecord?.keyFull || undefined;
      const includeV1Path = apiKeyRecord?.includeV1Path;
      const fullUrl = buildOpenAICompatibleUrl(baseUrl, includeV1Path);
      getLogger().verbose(
        `Configuring OpenAI Compatible repo with baseUrl=${fullUrl} and model=${model}`,
      );
      if (!model) {
        p.warnings.push(
          "No model configured for OpenAI Compatible post-processing.",
        );
        return null;
      }
      const customFetch = apiKeyRecord?.id
        ? createOpenAICompatibleFetch(apiKeyRecord.id)
        : undefined;
      return new OpenAICompatibleGenerateTextRepo(
        fullUrl,
        model,
        providerApiKey,
        customFetch,
      );
    },
    openrouter: (p) => {
      const providerRouting =
        apiKeyRecord?.openRouterConfig?.providerRouting ?? undefined;
      getLogger().verbose(
        `Configuring OpenRouter repo with providerRouting=${providerRouting}`,
      );
      return new OpenRouterGenerateTextRepo(
        p.apiKeyValue,
        p.postProcessingModel,
        providerRouting,
      );
    },
    openai: (p) => {
      getLogger().verbose("Configuring OpenAI repo for generate text");
      return new OpenAIGenerateTextRepo(p.apiKeyValue, p.postProcessingModel);
    },
    azure: (p) => {
      const endpoint = apiKeyRecord?.baseUrl || "";
      const deploymentName = p.postProcessingModel || "gpt-4o-mini";
      if (!endpoint) {
        p.warnings.push("No endpoint configured for Azure OpenAI.");
      }
      getLogger().verbose(
        `Configuring Azure OpenAI repo with endpoint=${endpoint} and deployment=${deploymentName}`,
      );
      return new AzureOpenAIGenerateTextRepo(
        p.apiKeyValue,
        endpoint,
        deploymentName,
      );
    },
    deepseek: (p) => {
      getLogger().verbose("Configuring Deepseek repo for generate text");
      return new DeepseekGenerateTextRepo(p.apiKeyValue, p.postProcessingModel);
    },
    gemini: (p) => {
      getLogger().verbose("Configuring Gemini repo for generate text");
      return new GeminiGenerateTextRepo(p.apiKeyValue, p.postProcessingModel);
    },
    claude: (p) => {
      getLogger().verbose("Configuring Claude repo for generate text");
      return new ClaudeGenerateTextRepo(p.apiKeyValue, p.postProcessingModel);
    },
    cerebras: (p) => {
      getLogger().verbose("Configuring Cerebras repo for generate text");
      return new CerebrasGenerateTextRepo(p.apiKeyValue, p.postProcessingModel);
    },
    groq: (p) => {
      getLogger().verbose("Configuring Groq repo for generate text");
      return new GroqGenerateTextRepo(p.apiKeyValue, p.postProcessingModel);
    },
  };

  const build = builders[prefs.provider];
  if (!build) {
    prefs.warnings.push(
      `Unsupported or unknown text generation provider "${prefs.provider}".`,
    );
    return {
      repo: null,
      apiKeyId: prefs.apiKeyId,
      provider: prefs.provider,
      warnings: prefs.warnings,
    };
  }

  return {
    repo: build(prefs),
    apiKeyId: prefs.apiKeyId,
    provider: prefs.provider,
    warnings: prefs.warnings,
  };
};

export const getGenerateTextRepo = (): GenerateTextRepoOutput => {
  const prefs = getGenerativePrefs(getAppState());
  return getGenTextRepoInternal({ prefs });
};

export const getAgentRepo = (): GenerateTextRepoOutput => {
  const prefs = getAgentModePrefs(getAppState());
  if (prefs.mode === "openclaw") {
    throw new Error("OpenClaw provides its own LLM processor");
  }

  return getGenTextRepoInternal({ prefs });
};

export type TranscribeAudioRepoOutput = {
  repo: BaseTranscribeAudioRepo;
  apiKeyId: Nullable<string>;
  warnings: string[];
};

/**
 * Caps the user's dictionary vocabulary to a provider's payload budget and
 * records a warning when entries had to be dropped, so the transcription's
 * warnings surface the loss instead of hiding it.
 */
const providerVocabulary = (
  budget: VocabularyBudget,
  providerLabel: string,
  warnings: string[],
): string[] => {
  const { terms, warning } = buildProviderVocabulary(
    collectDictionaryEntries(getAppState()),
    budget,
    providerLabel,
  );
  if (warning) {
    warnings.push(warning);
  }
  return terms;
};

const buildOpenAICompatibleTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  const state = getAppState();
  const apiKeyRecord = getRec(state.apiKeyById, prefs.apiKeyId);
  if (!apiKeyRecord) {
    throw new Error("OpenAI-compatible endpoint configuration is missing.");
  }
  const baseUrl = apiKeyRecord.baseUrl;
  const model = prefs.transcriptionModel || "whisper-1";
  const providerApiKey = apiKeyRecord.keyFull || undefined;
  const includeV1Path = apiKeyRecord.includeV1Path;
  const fullUrl = buildOpenAICompatibleUrl(baseUrl, includeV1Path);
  return new OpenAICompatibleTranscribeAudioRepo(
    apiKeyRecord.id,
    fullUrl,
    model,
    providerApiKey,
    apiKeyRecord.transcriptionPath ?? undefined,
  );
};

const buildSpeachesTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  const state = getAppState();
  const apiKeyRecord = getRec(state.apiKeyById, prefs.apiKeyId);
  const baseUrl = apiKeyRecord?.baseUrl || "http://localhost:8000";
  const configuredModel = prefs.transcriptionModel;
  if (!configuredModel) {
    prefs.warnings.push("No model configured for Speaches transcription.");
  }
  return new SpeachesTranscribeAudioRepo(
    baseUrl,
    configuredModel || "Systran/faster-whisper-large-v3",
  );
};

const buildOpenRouterTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  if (!prefs.transcriptionModel) {
    prefs.warnings.push("No model configured for OpenRouter transcription.");
  }
  return new OpenRouterTranscribeAudioRepo(
    prefs.apiKeyValue,
    prefs.transcriptionModel,
    secureFetch,
  );
};

export const getTranscribeAudioRepo = (
  prefsSnapshot?: ApiTranscriptionPrefs,
): TranscribeAudioRepoOutput => {
  const prefs = prefsSnapshot
    ? { ...prefsSnapshot, warnings: [...prefsSnapshot.warnings] }
    : getTranscriptionPrefs(getAppState());

  if (prefs.mode !== "api") {
    return {
      repo: new LocalTranscribeAudioRepo(),
      apiKeyId: null,
      warnings: prefs.warnings,
    };
  }

  let repo: BaseTranscribeAudioRepo;
  let apiKeyId = prefs.apiKeyId;

  switch (prefs.provider) {
    case "openai": {
      // GPT Live Transcribe is a Realtime-only model. If a live take fails and
      // reaches batch recovery, stay with OpenAI but use its documented batch
      // counterpart rather than issuing an invalid upload request for the live
      // model. The selected API-key/provider is unchanged and the model choice
      // is visible on the transcription warnings.
      const batchModel =
        prefs.transcriptionModel === "gpt-live-transcribe"
          ? "gpt-4o-transcribe"
          : prefs.transcriptionModel;
      if (batchModel !== prefs.transcriptionModel) {
        prefs.warnings.push(
          "gpt-live-transcribe is Realtime-only; OpenAI batch recovery used gpt-4o-transcribe.",
        );
      }
      repo = new OpenAITranscribeAudioRepo(prefs.apiKeyValue, batchModel);
      break;
    }
    case "assemblyai":
      repo = new AssemblyAITranscribeAudioRepo(
        prefs.apiKeyValue,
        prefs.transcriptionModel,
        secureFetch,
        providerVocabulary(
          ASSEMBLYAI_WORD_BOOST_BUDGET,
          "AssemblyAI",
          prefs.warnings,
        ),
      );
      break;
    case "aldea":
      repo = new AldeaTranscribeAudioRepo(prefs.apiKeyValue);
      break;
    case "azure": {
      const state = getAppState();
      const apiKeyRecord = getRec(state.apiKeyById, prefs.apiKeyId);
      const region = apiKeyRecord?.azureRegion || "eastus";
      repo = new AzureTranscribeAudioRepo(
        prefs.apiKeyValue,
        region,
        providerVocabulary(AZURE_PHRASE_LIST_BUDGET, "Azure", prefs.warnings),
      );
      break;
    }
    case "gemini": {
      // Only a dedicated `-transcribe` model accepts a custom vocabulary:
      // `geminiTranscribeAudio` routes a general model to
      // `transcribeWithGeneralModel`, which takes neither `customVocabulary`
      // nor `transcriptionMode`.
      //
      // `getTranscriptionModels` offers general Gemini models as valid
      // transcription choices, so this gate used to disagree with the picker:
      // a user who picked one got an empty vocabulary and nothing said about it.
      // The warning is what makes the difference visible, and the action layer
      // already propagates `prefs.warnings` onto the history row.
      const batchModel =
        prefs.transcriptionModel === GEMINI_LIVE_TRANSCRIPTION_MODEL
          ? (GEMINI_TRANSCRIPTION_MODELS.find(
              (model) => model !== GEMINI_LIVE_TRANSCRIPTION_MODEL,
            ) ?? GEMINI_TRANSCRIPTION_MODELS[0])
          : prefs.transcriptionModel;
      if (batchModel !== prefs.transcriptionModel) {
        prefs.warnings.push(
          `${GEMINI_LIVE_TRANSCRIPTION_MODEL} is Realtime-only; Gemini batch recovery used ${batchModel}.`,
        );
      }
      const honoursVocabulary =
        !batchModel || isGeminiTranscribeModel(batchModel);
      if (!honoursVocabulary) {
        prefs.warnings.push(
          `${prefs.transcriptionModel} does not accept dictionary terms, so the custom vocabulary was not sent with this dictation. Choose a dedicated transcribe model to have it applied.`,
        );
      }
      repo = new GeminiTranscribeAudioRepo(
        prefs.apiKeyValue,
        batchModel,
        honoursVocabulary
          ? providerVocabulary(
              GEMINI_CUSTOM_VOCABULARY_BUDGET,
              "Gemini",
              prefs.warnings,
            )
          : [],
      );
      break;
    }
    case "openai-compatible":
      repo = buildOpenAICompatibleTranscribeRepo(prefs);
      break;
    case "custom-websocket":
      throw new Error(
        "This custom provider is configured for live WebSocket transcription only and has no batch fallback endpoint.",
      );
    case "soniox":
      throw new Error(
        "Soniox is configured for live transcription and has no batch transcription route in mausVoice.",
      );
    case "speaches":
      repo = buildSpeachesTranscribeRepo(prefs);
      break;
    case "elevenlabs": {
      // ElevenLabs keyterms add a 20% transcription surcharge, so they are
      // sent only when the user has explicitly opted in. Off by default, so
      // the dictionary never reaches ElevenLabs without consent.
      const keytermsEnabled =
        getMyUserPreferences(getAppState())?.elevenLabsKeytermsEnabled ?? false;
      repo = new ElevenLabsTranscribeAudioRepo(
        prefs.apiKeyValue,
        keytermsEnabled
          ? providerVocabulary(
              ELEVENLABS_BATCH_KEYTERMS_BUDGET,
              "ElevenLabs",
              prefs.warnings,
            )
          : [],
      );
      break;
    }
    case "deepgram":
      repo = new DeepgramTranscribeAudioRepo(
        prefs.apiKeyValue,
        prefs.transcriptionModel,
        secureFetch,
        providerVocabulary(DEEPGRAM_KEYTERM_BUDGET, "Deepgram", prefs.warnings),
      );
      break;
    case "gladia":
      repo = new GladiaTranscribeAudioRepo(
        prefs.apiKeyValue,
        prefs.transcriptionModel,
        buildGladiaCustomizations(collectDictionaryEntries(getAppState())),
      );
      break;
    case "xai":
      repo = new XaiTranscribeAudioRepo(prefs.apiKeyValue);
      break;
    case "speechmatics":
      repo = new SpeechmaticsTranscribeAudioRepo(prefs.apiKeyValue);
      break;
    case "groq":
      repo = new GroqTranscribeAudioRepo(
        prefs.apiKeyValue,
        prefs.transcriptionModel,
      );
      break;
    case "openrouter":
      repo = buildOpenRouterTranscribeRepo(prefs);
      break;
    default:
      throw new Error(
        `No batch transcription route is implemented for provider "${prefs.provider}".`,
      );
  }

  return {
    repo,
    apiKeyId,
    warnings: prefs.warnings,
  };
};

export const getModelProviderRepo = (
  provider: ApiKeyProvider,
): BaseModelProviderRepo => {
  switch (provider) {
    case "groq":
      return new GroqModelProviderRepo();
    case "openai":
      return new OpenAIModelProviderRepo();
    case "claude":
      return new ClaudeModelProviderRepo();
    case "cerebras":
      return new CerebrasModelProviderRepo();
    case "deepseek":
      return new DeepSeekModelProviderRepo();
    case "gemini":
      return new GeminiModelProviderRepo();
    case "azure":
      return new AzureModelProviderRepo();
    case "ollama":
      return new OllamaModelProviderRepo();
    case "openai-compatible":
      return new OpenAICompatibleModelProviderRepo();
    case "speaches":
      return new SpeachesModelProviderRepo();
    case "openrouter":
      return new OpenRouterModelProviderRepo();
    case "aldea":
      return new AldeaModelProviderRepo();
    case "assemblyai":
      return new AssemblyAIModelProviderRepo();
    case "elevenlabs":
      return new ElevenLabsModelProviderRepo();
    case "deepgram":
      return new DeepgramModelProviderRepo();
    case "gladia":
      return new GladiaModelProviderRepo();
    case "soniox":
      return new SonioxModelProviderRepo();
    case "speechmatics":
      return new SpeechmaticsModelProviderRepo();
    case "xai":
      return new XaiModelProviderRepo();
    case "custom-websocket":
      throw new Error(
        "Custom WebSocket providers do not expose a model-list endpoint.",
      );
  }
};
