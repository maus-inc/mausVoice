import type { ApiKeyProvider, SavedStreamingConfig } from "@maus-inc/types";

type BaseTranscriptionPrefs = {
  warnings: string[];
};

export type LocalTranscriptionPrefs = BaseTranscriptionPrefs & {
  mode: "local";
  gpuEnumerationEnabled: boolean;
  transcriptionDevice: string | null;
  transcriptionModelSize: string | null;
};

export type ApiTranscriptionPrefs = BaseTranscriptionPrefs & {
  mode: "api";
  provider: ApiKeyProvider;
  apiKeyId: string;
  apiKeyValue: string;
  baseUrl?: string | null;
  azureRegion?: string | null;
  /** Native-issued authorization for this take's saved OpenAI-compatible URL. */
  openAICompatibleRequestScopeId?: string | null;
  includeV1Path?: boolean | null;
  transcriptionPath?: string | null;
  transcriptionModel: string | null;
  customStreamingConfig?: SavedStreamingConfig | null;
};

export type TranscriptionPrefs =
  LocalTranscriptionPrefs | ApiTranscriptionPrefs;
