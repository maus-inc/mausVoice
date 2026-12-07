import type { ApiKey, ApiKeyProvider } from "@maus-inc/types";
import type { ActionStatus } from "../types/state.types";
import type { PostProcessingMode, TranscriptionMode } from "../types/ai.types";
import { apiKeyNeedsReentry, isApiKeyUsable } from "./api-key.utils";

/**
 * What one AI task's configuration currently resolves to, for a surface that
 * reports it in a single row.
 *
 * The states are the whole answer rather than a subset the caller fills in.
 * Each one exists because a person can reach it, and a caller that meets an
 * unexpected state has a bug rather than a fallback to guess at.
 */
export type AiProviderSummary =
  | {
      /**
       * The key list has not loaded, so the selection cannot be judged yet.
       * Reporting a provider or "not configured" here would be a claim the app
       * cannot support, and the row shows no status until it can.
       */
      kind: "loading";
    }
  | {
      /** Transcription runs on this computer. */
      kind: "local";
    }
  | {
      /** Post processing is switched off. */
      kind: "off";
    }
  | {
      /** The mode asks for a provider and no key is selected. */
      kind: "not-configured";
    }
  | {
      /**
       * A key id is selected and no loaded record carries it. Usually a key
       * removed in another window; the api key list resolves it on its next
       * pass, so this state is accurate rather than transient.
       */
      kind: "missing-key";
    }
  | {
      /** The selected provider is one this build has no configuration for. */
      kind: "unknown-provider";
    }
  | {
      /** The selected key exists and cannot be unlocked. */
      kind: "needs-reentry";
      provider: ApiKeyProvider;
      /** The provider's display name, or null when it has none. */
      providerName: string | null;
      apiKey: ApiKey;
    }
  | {
      /** The selected key exists and its configuration is incomplete. */
      kind: "needs-attention";
      provider: ApiKeyProvider;
      providerName: string | null;
      apiKey: ApiKey;
    }
  | {
      /** The selected key is usable, so this task dispatches with it. */
      kind: "configured";
      provider: ApiKeyProvider;
      providerName: string | null;
      apiKey: ApiKey;
    };

type AiProviderSummaryArgs = {
  /** Whether the key list has settled. Idle, loading and error have not. */
  apiKeysStatus: ActionStatus;
  /** The task's effective mode, with the store's null already resolved. */
  mode: TranscriptionMode | PostProcessingMode;
  selectedApiKeyId: string | null;
  apiKeyById: Record<string, ApiKey>;
  /**
   * The provider's display name, or null when this build has no configuration
   * for it. Passed in rather than imported so this resolver stays free of the
   * provider form table and can be read and tested without one.
   */
  providerNameOf: (provider: ApiKeyProvider) => string | null;
};

/**
 * The state one AI task's row reports.
 *
 * Every surface that says which provider does a task reads this, so the
 * settings page, the overview card and any future surface agree on what each
 * combination of mode, selection and credential means. The order of the checks
 * is the precedence: nothing is judged before the key list loads, a local or
 * off mode outranks a stale selection, and a selected record's own credential
 * status decides the rest.
 */
export const resolveAiProviderSummary = ({
  apiKeysStatus,
  mode,
  selectedApiKeyId,
  apiKeyById,
  providerNameOf,
}: AiProviderSummaryArgs): AiProviderSummary => {
  if (apiKeysStatus !== "success") {
    return { kind: "loading" };
  }
  if (mode === "local") {
    return { kind: "local" };
  }
  if (mode === "none") {
    return { kind: "off" };
  }
  if (!selectedApiKeyId) {
    return { kind: "not-configured" };
  }
  const apiKey = apiKeyById[selectedApiKeyId];
  if (!apiKey) {
    return { kind: "missing-key" };
  }
  const provider = apiKey.provider;
  const providerName = providerNameOf(provider);
  if (providerName === null) {
    return { kind: "unknown-provider" };
  }
  if (isApiKeyUsable(apiKey)) {
    return { kind: "configured", provider, providerName, apiKey };
  }
  if (apiKeyNeedsReentry(apiKey)) {
    return { kind: "needs-reentry", provider, providerName, apiKey };
  }
  return { kind: "needs-attention", provider, providerName, apiKey };
};
