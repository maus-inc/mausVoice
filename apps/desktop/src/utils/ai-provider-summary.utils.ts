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
      /**
       * The selection is a readable provider whose key is fine, but the app
       * cannot run this task with it: transcription only dispatches for the
       * transcription-capable providers, and post processing only for the ones
       * that serve generative text.
       *
       * This is distinct from `unknown-provider` on purpose. That state means
       * the build cannot read the record at all; this one means it read it
       * perfectly and the task is not one this provider performs, which is what
       * a saved Claude key selected for transcription looks like. The row said
       * "Configured" for this before, while the dictation quietly fell back to
       * the local model.
       */
      kind: "unsupported-for-task";
      provider: ApiKeyProvider;
      providerName: string | null;
      apiKey: ApiKey;
    }
  | {
      /**
       * The provider can do this task and the key is fine, but the task still
       * will not dispatch: the dispatcher itself says so.
       *
       * The only way to reach this after the capability and credential checks
       * is a provider whose request is built from a model the person has not
       * chosen yet — an Ollama or OpenAI-compatible endpoint with no
       * post-processing model returns no repo at all — so the copy names the
       * missing model rather than describing a generic fault.
       */
      kind: "needs-setup";
      provider: ApiKeyProvider;
      providerName: string | null;
      apiKey: ApiKey;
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

/**
 * Providers whose post-processing repo builder rejects a null model and
 * therefore require an explicit `postProcessingModel`. Every other provider
 * accepts `null` and falls back to its own default, so marking them
 * `needs-setup` would report a false "Model needed" while the task actually
 * runs.
 */
export const POST_PROCESSING_MODELS_REQUIRE_EXPLICIT = new Set<ApiKeyProvider>([
  "ollama",
  "openai-compatible",
]);

type BaseAiProviderSummaryArgs = {
  /** Whether the key list has settled. Idle, loading and error have not. */
  apiKeysStatus: ActionStatus;
  selectedApiKeyId: string | null;
  apiKeyById: Record<string, ApiKey>;
  /**
   * The provider's display name, or null when this build has no configuration
   * for it. Passed in rather than imported so this resolver stays free of the
   * provider form table and can be read and tested without one.
   */
  providerNameOf: (provider: ApiKeyProvider) => string | null;
  /**
   * Whether the task this row reports on can actually run through a provider —
   * the same question the dispatcher asks before it builds a repo. Passed in
   * for the same reason as `providerNameOf`: the answer lives in the
   * transcription capability set and the model-provider repos, and this
   * resolver must not restate either.
   *
   * It is bound to one task rather than taking the task as an argument, so a
   * caller cannot pair a transcription predicate with the post-processing row.
   */
  supportsTask: (provider: ApiKeyProvider) => boolean;
  /**
   * The dispatcher's own verdict on whether this task will dispatch as
   * configured, asked with the selected provider and the same store it will
   * read. A provider that can do the task and a key that decrypts are both
   * necessary and neither is sufficient: a post-processing provider addressed
   * by a chosen model builds no repo at all until that model is picked, so an
   * Ollama or OpenAI-compatible key sat there looking configured while
   * cleanup silently did nothing. Re-deriving that rule here would be a
   * second copy of it, so the answer is taken from the code that runs the
   * request.
   */
  willRun: (provider: ApiKeyProvider) => boolean;
};

/**
 * Discriminated by task so a caller cannot pair a task-incompatible mode with
 * a summary — e.g. `mode: "none"` (post-processing only) passed to a
 * transcription summary would otherwise render "off" for a transcription row.
 */
type AiProviderSummaryArgs =
  | ({
      /** The task this summary reports on. */
      task: "transcription";
      /** The transcription mode: local or api. */
      mode: TranscriptionMode;
    } & BaseAiProviderSummaryArgs)
  | ({
      /** The task this summary reports on. */
      task: "post-processing";
      /** The post-processing mode: api or none. */
      mode: PostProcessingMode;
    } & BaseAiProviderSummaryArgs);

/**
 * The state one AI task's row reports.
 *
 * Every surface that says which provider does a task reads this, so the
 * settings page, the overview card and any future surface agree on what each
 * combination of mode, selection and credential means. The order of the checks
 * is the precedence: a mode that needs no credential is answered from the mode
 * alone, a local or off mode outranks a stale selection, nothing about a
 * credential is judged before the key list loads, and a selected record's own
 * provider and credential status decide the rest.
 */
/**
 * For credential-free modes (local transcription, off post-processing), a
 * selected key that needs attention outranks the mode answer: the person must
 * repair the key no matter which mode the task runs in. Returns null when the
 * key list has not settled, no key is selected, or the key is fine — so the
 * caller can fall through to the mode answer.
 */
function keyNeedsAttentionForCredentialFreeMode({
  apiKeysStatus,
  selectedApiKeyId,
  apiKeyById,
  providerNameOf,
}: {
  apiKeysStatus: ActionStatus;
  selectedApiKeyId: string | null;
  apiKeyById: Record<string, ApiKey>;
  providerNameOf: (provider: ApiKeyProvider) => string | null;
}): AiProviderSummary | null {
  if (apiKeysStatus !== "success" || !selectedApiKeyId) return null;
  const apiKey = apiKeyById[selectedApiKeyId];
  if (!apiKey || isApiKeyUsable(apiKey)) return null;
  const providerName = providerNameOf(apiKey.provider);
  if (providerName === null) return null;
  return apiKeyNeedsReentry(apiKey)
    ? {
        kind: "needs-reentry",
        provider: apiKey.provider,
        providerName,
        apiKey,
      }
    : {
        kind: "needs-attention",
        provider: apiKey.provider,
        providerName,
        apiKey,
      };
}

export const resolveAiProviderSummary = ({
  apiKeysStatus,
  mode,
  task,
  selectedApiKeyId,
  apiKeyById,
  providerNameOf,
  supportsTask,
  willRun,
}: AiProviderSummaryArgs): AiProviderSummary => {
  // A mode that needs no credential is answered from the mode alone, so it is
  // read before the key list is. Local transcription and switched-off post
  // processing are true facts about the task whether the keys have loaded,
  // failed to load or are still on their way; gating them on the key list made
  // the row say nothing at all for as long as that list was unsettled, and
  // permanently after a failed load.
  //
  // But a selected key that needs attention outranks the mode answer: the
  // person must repair the key no matter which mode the task runs in, so the
  // row stays actionable even when transcription is local or post processing
  // is off. Only check once the key list has settled, and only for these
  // credential-free modes — for api modes the normal capability-before-
  // credential order below still applies.
  let modeAnswer: AiProviderSummary | null = null;
  if (task === "transcription" && mode === "local") {
    modeAnswer = { kind: "local" };
  } else if (task === "post-processing" && mode === "none") {
    modeAnswer = { kind: "off" };
  }
  if (modeAnswer) {
    if (apiKeysStatus !== "success") return modeAnswer;
    const keyAttention = keyNeedsAttentionForCredentialFreeMode({
      apiKeysStatus,
      selectedApiKeyId,
      apiKeyById,
      providerNameOf,
    });
    if (keyAttention) return keyAttention;
    return modeAnswer;
  }
  // Everything below this line is a statement about a selected credential, and
  // that selection cannot be judged before the records carrying it arrive.
  if (apiKeysStatus !== "success") {
    return { kind: "loading" };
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
  // Capability is judged before the credential, because a credential that
  // cannot be used for this task is not a credential problem the person can
  // fix by re-entering the key: replacing the key leaves them in the same
  // place. Only providers that can perform the task go on to the credential
  // states, which is how "the key is fine" stops being mistaken for "the task
  // will run".
  if (!supportsTask(provider)) {
    return { kind: "unsupported-for-task", provider, providerName, apiKey };
  }
  if (isApiKeyUsable(apiKey)) {
    // Capability and a healthy credential are the two things this resolver can
    // judge; whether the request can actually be built is the dispatcher's
    // answer, and a row that claims success against a silent no-op is the
    // defect this state exists to stop.
    if (!willRun(provider)) {
      return { kind: "needs-setup", provider, providerName, apiKey };
    }
    return { kind: "configured", provider, providerName, apiKey };
  }
  if (apiKeyNeedsReentry(apiKey)) {
    return { kind: "needs-reentry", provider, providerName, apiKey };
  }
  return { kind: "needs-attention", provider, providerName, apiKey };
};
