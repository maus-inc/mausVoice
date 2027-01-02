import {
  ApiKey,
  ApiKeyCredentialIssue,
  ApiKeyCredentialStatus,
  ApiKeyProvider,
  OpenRouterConfig,
} from "@maus-inc/types";
import { invoke } from "@tauri-apps/api/core";
import dayjs from "dayjs";
import type { LocalDataWriteLease } from "../utils/local-data-write-gate";
import {
  buildOpenAIRealtimeConnectArgs,
  validateCustomWebSocketConfig,
} from "../utils/custom-streaming.utils";
import { BaseRepo, withLocalDataWrite } from "./base.repo";

type LocalApiKey = {
  id: string;
  name: string;
  provider: ApiKeyProvider;
  createdAt: number;
  keySuffix?: string | null;
  keyFull?: string | null;
  credentialStatus?: ApiKeyCredentialStatus;
  credentialIssue?: ApiKeyCredentialIssue | null;
  transcriptionModel?: string | null;
  postProcessingModel?: string | null;
  openRouterConfig?: string | null;
  baseUrl?: string | null;
  azureRegion?: string | null;
  includeV1Path?: boolean | null;
  transcriptionPath?: string | null;
  customStreamingConfig?: string | null;
};

const parseOpenRouterConfig = (
  configStr: string | null | undefined,
): OpenRouterConfig | null => {
  if (!configStr) return null;
  try {
    return JSON.parse(configStr) as OpenRouterConfig;
  } catch {
    return null;
  }
};

const parseCustomStreamingConfig = (
  config: string | null | undefined,
): ApiKey["customStreamingConfig"] => {
  if (!config) return null;
  try {
    const parsed: unknown = JSON.parse(config);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return null;
    if ((parsed as { protocol?: unknown }).protocol === "custom-websocket") {
      return validateCustomWebSocketConfig(parsed).length === 0
        ? (parsed as ApiKey["customStreamingConfig"])
        : null;
    }
    if ((parsed as { protocol?: unknown }).protocol === "openai-realtime") {
      buildOpenAIRealtimeConnectArgs(
        parsed as Extract<
          NonNullable<ApiKey["customStreamingConfig"]>,
          { protocol: "openai-realtime" }
        >,
        "validation-key",
        {
          model: "",
          language: "auto",
          sampleRate: 24_000,
          encoding: "pcm_s16le",
          prompt: "",
          keywords: [],
          sessionId: "stored-config-validation",
        },
      );
      return parsed as ApiKey["customStreamingConfig"];
    }
    return null;
  } catch {
    return null;
  }
};

const nullableField = <T>(value: T | null | undefined): T | null =>
  value ?? null;

const extractOptionalLocalApiKeyFields = (apiKey: LocalApiKey) => ({
  keySuffix: nullableField(apiKey.keySuffix),
  keyFull: nullableField(apiKey.keyFull),
  credentialStatus: apiKey.credentialStatus,
  credentialIssue: nullableField(apiKey.credentialIssue),
  transcriptionModel: nullableField(apiKey.transcriptionModel),
  postProcessingModel: nullableField(apiKey.postProcessingModel),
  openRouterConfig: parseOpenRouterConfig(apiKey.openRouterConfig),
  baseUrl: nullableField(apiKey.baseUrl),
  azureRegion: nullableField(apiKey.azureRegion),
  includeV1Path: nullableField(apiKey.includeV1Path),
  transcriptionPath: nullableField(apiKey.transcriptionPath),
  customStreamingConfig: parseCustomStreamingConfig(
    apiKey.customStreamingConfig,
  ),
});

const fromLocalApiKey = (apiKey: LocalApiKey): ApiKey => ({
  id: apiKey.id,
  name: apiKey.name,
  provider: apiKey.provider,
  createdAt: dayjs(apiKey.createdAt).toISOString(),
  ...extractOptionalLocalApiKeyFields(apiKey),
});

export type CreateApiKeyPayload = {
  id: string;
  name: string;
  provider: ApiKeyProvider;
  key: string;
  transcriptionModel?: string;
  baseUrl?: string;
  azureRegion?: string;
  includeV1Path?: boolean;
  transcriptionPath?: string;
  customStreamingConfig?: ApiKey["customStreamingConfig"];
};

export type UpdateApiKeyPayload = {
  id: string;
  name?: string;
  key?: string;
  transcriptionModel?: string | null;
  postProcessingModel?: string | null;
  openRouterConfig?: OpenRouterConfig | null;
  baseUrl?: string | null;
  azureRegion?: string | null;
  includeV1Path?: boolean | null;
  transcriptionPath?: string | null;
  clearTranscriptionPath?: boolean | null;
  customStreamingConfig?: ApiKey["customStreamingConfig"];
  clearCustomStreamingConfig?: boolean | null;
};

export abstract class BaseApiKeyRepo extends BaseRepo {
  abstract listApiKeys(): Promise<ApiKey[]>;
  abstract createApiKey(
    payload: CreateApiKeyPayload,
    lease?: LocalDataWriteLease,
  ): Promise<ApiKey>;
  abstract updateApiKey(
    payload: UpdateApiKeyPayload,
    lease?: LocalDataWriteLease,
  ): Promise<ApiKey>;
  abstract deleteApiKey(id: string, lease?: LocalDataWriteLease): Promise<void>;
}

const inferClearOverride = (
  explicit: boolean | null | undefined,
  value: unknown,
): boolean | null | undefined =>
  explicit ?? (value === null ? true : undefined);

const serializeOpenRouterConfig = (
  config: UpdateApiKeyPayload["openRouterConfig"],
): string | null | undefined => {
  if (config === undefined) return undefined;
  return config ? JSON.stringify(config) : null;
};

const serializeStreamingConfig = (
  config: UpdateApiKeyPayload["customStreamingConfig"],
): string | undefined => (config ? JSON.stringify(config) : undefined);

const toLocalApiKeyUpdateRequest = (payload: UpdateApiKeyPayload) => {
  const clearTranscriptionPath = inferClearOverride(
    payload.clearTranscriptionPath,
    payload.transcriptionPath,
  );
  const clearCustomStreamingConfig = inferClearOverride(
    payload.clearCustomStreamingConfig,
    payload.customStreamingConfig,
  );
  const { customStreamingConfig, ...payloadWithoutStreamingConfig } = payload;
  const serializedStreamingConfig = serializeStreamingConfig(
    customStreamingConfig,
  );
  return {
    ...payloadWithoutStreamingConfig,
    clearTranscriptionPath,
    ...(clearCustomStreamingConfig !== undefined
      ? { clearCustomStreamingConfig }
      : {}),
    ...(serializedStreamingConfig !== undefined
      ? { customStreamingConfig: serializedStreamingConfig }
      : {}),
    openRouterConfig: serializeOpenRouterConfig(payload.openRouterConfig),
  };
};

export class LocalApiKeyRepo extends BaseApiKeyRepo {
  async listApiKeys(): Promise<ApiKey[]> {
    const apiKeys = await invoke<LocalApiKey[]>("api_key_list");
    return apiKeys.map(fromLocalApiKey);
  }

  createApiKey(
    payload: CreateApiKeyPayload,
    lease?: LocalDataWriteLease,
  ): Promise<ApiKey> {
    return withLocalDataWrite(async () => {
      const created = await invoke<LocalApiKey>("api_key_create", {
        apiKey: {
          ...payload,
          customStreamingConfig: payload.customStreamingConfig
            ? JSON.stringify(payload.customStreamingConfig)
            : undefined,
        },
      });
      return fromLocalApiKey(created);
    }, lease);
  }

  updateApiKey(
    payload: UpdateApiKeyPayload,
    lease?: LocalDataWriteLease,
  ): Promise<ApiKey> {
    return withLocalDataWrite(async () => {
      const request = toLocalApiKeyUpdateRequest(payload);
      const updated = await invoke<LocalApiKey>("api_key_update", { request });
      return fromLocalApiKey(updated);
    }, lease);
  }

  deleteApiKey(id: string, lease?: LocalDataWriteLease): Promise<void> {
    return withLocalDataWrite(
      () => invoke<void>("api_key_delete", { id }),
      lease,
    );
  }
}
