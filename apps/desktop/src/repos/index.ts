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
import {
  BaseVoiceActivationRepo,
  LocalVoiceActivationRepo,
} from "./voice-activation.repo";
import { BaseMemberRepo, LocalMemberRepo } from "./member.repo";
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
import { BaseBackupRepo, LocalBackupRepo } from "./backup.repo";
import { BaseStorageRepo, LocalStorageRepo } from "./storage.repo";
import { BaseTermRepo, LocalTermRepo } from "./term.repo";
import {
  BaseWindowChromeRepo,
  LocalWindowChromeRepo,
} from "./window-chrome.repo";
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

export const getWindowChromeRepo = (): BaseWindowChromeRepo => {
  return new LocalWindowChromeRepo();
};

export const getHotkeyRepo = (): BaseHotkeyRepo => {
  return new LocalHotkeyRepo();
};

export const getVoiceActivationRepo = (): BaseVoiceActivationRepo => {
  return new LocalVoiceActivationRepo();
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

export const getBackupRepo = (): BaseBackupRepo => {
  return new LocalBackupRepo();
};

export const getConversationRepo = (): BaseConversationRepo => {
  return new LocalConversationRepo();
};

export { getChatMessageRepo } from "./chat-message.repo";

export const getToolRepo = (): ToolRepo => {
  return new ToolRepo();
};

export { getNativeRepo } from "./native.repo";

export { getUpdaterRepo } from "./updater.repo";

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
  const model = prefs.transcriptionModel || "whisper-1";
  const fullUrl = buildOpenAICompatibleUrl(prefs.baseUrl, prefs.includeV1Path);
  return new OpenAICompatibleTranscribeAudioRepo(
    prefs.apiKeyId,
    fullUrl,
    model,
    prefs.apiKeyValue || undefined,
    prefs.transcriptionPath ?? undefined,
    prefs.openAICompatibleRequestScopeId,
  );
};

const buildSpeachesTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  const baseUrl = prefs.baseUrl || "http://localhost:8000";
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

const buildOpenAITranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  const model =
    prefs.transcriptionModel === "gpt-live-transcribe"
      ? "gpt-4o-transcribe"
      : prefs.transcriptionModel;
  if (model !== prefs.transcriptionModel) {
    prefs.warnings.push(
      "gpt-live-transcribe is Realtime-only; OpenAI batch recovery used gpt-4o-transcribe.",
    );
  }
  return new OpenAITranscribeAudioRepo(prefs.apiKeyValue, model);
};

const buildAssemblyAITranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo =>
  new AssemblyAITranscribeAudioRepo(
    prefs.apiKeyValue,
    prefs.transcriptionModel,
    secureFetch,
    providerVocabulary(
      ASSEMBLYAI_WORD_BOOST_BUDGET,
      "AssemblyAI",
      prefs.warnings,
    ),
  );

const buildAzureTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  const region = prefs.azureRegion || "eastus";
  return new AzureTranscribeAudioRepo(
    prefs.apiKeyValue,
    region,
    providerVocabulary(AZURE_PHRASE_LIST_BUDGET, "Azure", prefs.warnings),
  );
};

const buildGeminiTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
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
  const honoursVocabulary = !batchModel || isGeminiTranscribeModel(batchModel);
  if (!honoursVocabulary) {
    prefs.warnings.push(
      `${prefs.transcriptionModel} does not accept dictionary terms, so the custom vocabulary was not sent with this dictation. Choose a dedicated transcribe model to have it applied.`,
    );
  }
  const vocabulary = honoursVocabulary
    ? providerVocabulary(
        GEMINI_CUSTOM_VOCABULARY_BUDGET,
        "Gemini",
        prefs.warnings,
      )
    : [];
  return new GeminiTranscribeAudioRepo(
    prefs.apiKeyValue,
    batchModel,
    vocabulary,
  );
};

const buildElevenLabsTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  const keytermsEnabled =
    getMyUserPreferences(getAppState())?.elevenLabsKeytermsEnabled ?? false;
  const keyterms = keytermsEnabled
    ? providerVocabulary(
        ELEVENLABS_BATCH_KEYTERMS_BUDGET,
        "ElevenLabs",
        prefs.warnings,
      )
    : [];
  return new ElevenLabsTranscribeAudioRepo(prefs.apiKeyValue, keyterms);
};

const buildDeepgramTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo =>
  new DeepgramTranscribeAudioRepo(
    prefs.apiKeyValue,
    prefs.transcriptionModel,
    secureFetch,
    providerVocabulary(DEEPGRAM_KEYTERM_BUDGET, "Deepgram", prefs.warnings),
  );

const buildGladiaTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo =>
  new GladiaTranscribeAudioRepo(
    prefs.apiKeyValue,
    prefs.transcriptionModel,
    buildGladiaCustomizations(collectDictionaryEntries(getAppState())),
  );

const buildGroqTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo =>
  new GroqTranscribeAudioRepo(prefs.apiKeyValue, prefs.transcriptionModel);

const buildXaiTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => new XaiTranscribeAudioRepo(prefs.apiKeyValue);

const buildSpeechmaticsTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo =>
  new SpeechmaticsTranscribeAudioRepo(prefs.apiKeyValue);

const buildAldeaTranscribeRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => new AldeaTranscribeAudioRepo(prefs.apiKeyValue);

const buildBatchOnlyProviderRepo = (
  prefs: ApiTranscriptionPrefs,
): BaseTranscribeAudioRepo => {
  if (prefs.provider === "custom-websocket") {
    throw new Error(
      "This custom provider is configured for live WebSocket transcription only and has no batch fallback endpoint.",
    );
  }
  if (prefs.provider === "soniox") {
    throw new Error(
      "Soniox is configured for live transcription and has no batch transcription route in mausVoice.",
    );
  }
  throw new Error(
    `No batch transcription route is implemented for provider "${prefs.provider}".`,
  );
};

const TRANSCRIBE_REPO_FACTORIES: Record<
  ApiKeyProvider,
  (prefs: ApiTranscriptionPrefs) => BaseTranscribeAudioRepo
> = {
  openai: buildOpenAITranscribeRepo,
  assemblyai: buildAssemblyAITranscribeRepo,
  aldea: buildAldeaTranscribeRepo,
  azure: buildAzureTranscribeRepo,
  gemini: buildGeminiTranscribeRepo,
  "openai-compatible": buildOpenAICompatibleTranscribeRepo,
  "custom-websocket": buildBatchOnlyProviderRepo,
  soniox: buildBatchOnlyProviderRepo,
  speaches: buildSpeachesTranscribeRepo,
  elevenlabs: buildElevenLabsTranscribeRepo,
  deepgram: buildDeepgramTranscribeRepo,
  gladia: buildGladiaTranscribeRepo,
  xai: buildXaiTranscribeRepo,
  speechmatics: buildSpeechmaticsTranscribeRepo,
  groq: buildGroqTranscribeRepo,
  openrouter: buildOpenRouterTranscribeRepo,
  claude: buildBatchOnlyProviderRepo,
  cerebras: buildBatchOnlyProviderRepo,
  deepseek: buildBatchOnlyProviderRepo,
  ollama: buildBatchOnlyProviderRepo,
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
  return {
    repo: TRANSCRIBE_REPO_FACTORIES[prefs.provider](prefs),
    apiKeyId: prefs.apiKeyId,
    warnings: prefs.warnings,
  };
};

const MODEL_PROVIDER_FACTORIES: Record<
  ApiKeyProvider,
  () => BaseModelProviderRepo
> = {
  groq: () => new GroqModelProviderRepo(),
  openai: () => new OpenAIModelProviderRepo(),
  claude: () => new ClaudeModelProviderRepo(),
  cerebras: () => new CerebrasModelProviderRepo(),
  deepseek: () => new DeepSeekModelProviderRepo(),
  gemini: () => new GeminiModelProviderRepo(),
  azure: () => new AzureModelProviderRepo(),
  ollama: () => new OllamaModelProviderRepo(),
  "openai-compatible": () => new OpenAICompatibleModelProviderRepo(),
  speaches: () => new SpeachesModelProviderRepo(),
  openrouter: () => new OpenRouterModelProviderRepo(),
  aldea: () => new AldeaModelProviderRepo(),
  assemblyai: () => new AssemblyAIModelProviderRepo(),
  elevenlabs: () => new ElevenLabsModelProviderRepo(),
  deepgram: () => new DeepgramModelProviderRepo(),
  gladia: () => new GladiaModelProviderRepo(),
  soniox: () => new SonioxModelProviderRepo(),
  speechmatics: () => new SpeechmaticsModelProviderRepo(),
  xai: () => new XaiModelProviderRepo(),
  "custom-websocket": () => {
    throw new Error(
      "Custom WebSocket providers do not expose a model-list endpoint.",
    );
  },
};

export const getModelProviderRepo = (
  provider: ApiKeyProvider,
): BaseModelProviderRepo => MODEL_PROVIDER_FACTORIES[provider]();
