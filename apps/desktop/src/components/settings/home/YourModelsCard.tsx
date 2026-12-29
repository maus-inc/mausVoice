import type {
  ApiKeyProvider,
  PostProcessingMode,
  TranscriptionMode,
} from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import type { LucideIcon } from "lucide-react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import type { AppState } from "../../../state/app.state";
import {
  isLocalTranscriptionModelSelectable,
  type SettingsApiKey,
} from "../../../state/settings.state";
import { useAppStore } from "../../../store";
import {
  apiKeyNeedsAttention,
  apiKeyNeedsReentry,
} from "../../../utils/api-key.utils";
import {
  LOCAL_MODEL_OPTIONS,
  LOCAL_MODEL_SHORT_LABELS,
  normalizeLocalWhisperModel,
} from "../../../utils/local-transcription.utils";
import {
  getAgentModePrefs,
  getEffectiveAgentMode,
  getEffectivePostProcessingMode,
  getEffectiveTranscriptionMode,
  getGenerativePrefs,
  getTranscriptionPrefs,
} from "../../../utils/user.utils";
import { hasProviderLogo } from "../../common/provider-logos/ProviderLogo";
import type { ApiKeyListContext } from "../ApiKeyList";
import {
  getProviderDisplayName,
  getProviderLocation,
  type ProviderLocation,
} from "../api-key-provider-config";
import { MODEL_JOB_GLYPHS } from "../model-job-glyphs";
import { SettingGroup, SettingGroupLink } from "../SettingRow";
import {
  SettingSummaryRow,
  type SettingSummaryTone,
} from "../SettingSummaryRow";
import { settingsPagePath } from "../settings-routes";
import { ModelJobBadge, type ModelJobBadgeScale } from "./ModelJobBadge";

/**
 * The key row a selection points at, unresolved.
 *
 * The row itself is what a summary needs: it carries the provider, credential
 * status, and base URL (which determines where requests travel).
 */
const apiKeyOf = (
  state: AppState,
  keyId: string | null,
): SettingsApiKey | null => getRec(state.apiKeyById, keyId) ?? null;

/**
 * One capability's resolved summary for the Overview card.
 *
 * Words carry the state on their own. Tone governs only neutral ink emphasis so
 * active and attention rows stay crisp while off or unconfigured rows recede.
 */
type ModelSummary = {
  /** The model, provider, or fallback state naming the row. */
  model: string;
  /** Where the work happens, or the action/attention state when degraded. */
  location: string | null;
  /** Neutral typographic emphasis derived strictly from runtime resolution. */
  tone: SettingSummaryTone;
  /**
   * Vendored provider overlaid as a bottom-right corner mark on the stock job
   * glyph. Always paired with the visible provider name so no corner mark
   * stands alone without prose.
   */
  provider?: ApiKeyProvider;
};

type SummaryCopy = {
  cloud: string;
  onThisComputer: string;
  notConfigured: string;
  needsAttention: string;
  reenterKey: string;
  off: string;
  localEngine: string;
};

const locationWord = (
  location: ProviderLocation,
  copy: SummaryCopy,
): string | null => {
  if (location === "local") {
    return copy.onThisComputer;
  }
  if (location === "cloud") {
    return copy.cloud;
  }
  // An unreadable or non-loopback endpoint URL does not establish where
  // requests travel, so stop after naming the provider instead of guessing.
  return null;
};

const attentionSummaryOf = (
  key: SettingsApiKey,
  context: ApiKeyListContext,
  statusLabel: string,
): ModelSummary => {
  const name = getProviderDisplayName(key.provider, context);
  if (!name) {
    return { model: statusLabel, location: null, tone: "attention" };
  }
  return {
    model: name,
    location: statusLabel,
    tone: "attention",
    provider: hasProviderLogo(key.provider) ? key.provider : undefined,
  };
};

const inactiveApiSummary = (copy: SummaryCopy): ModelSummary => ({
  model: copy.notConfigured,
  location: null,
  tone: "inactive",
});

const configuredApiSummary = (
  key: SettingsApiKey,
  context: ApiKeyListContext,
  copy: SummaryCopy,
): ModelSummary => {
  const name = getProviderDisplayName(key.provider, context);
  if (!name) return inactiveApiSummary(copy);
  return {
    model: name,
    location: locationWord(
      getProviderLocation(
        key.provider,
        context === "transcription"
          ? (key.customStreamingConfig?.endpointUrl ?? key.baseUrl)
          : key.baseUrl,
      ),
      copy,
    ),
    tone: "active",
    provider: hasProviderLogo(key.provider) ? key.provider : undefined,
  };
};

const apiSummaryOf = (
  key: SettingsApiKey | null,
  context: ApiKeyListContext,
  dispatches: boolean,
  copy: SummaryCopy,
): ModelSummary => {
  if (key && apiKeyNeedsReentry(key)) {
    return attentionSummaryOf(key, context, copy.reenterKey);
  }
  // Aligns Overview with `AiModelsSettingsPage`: invalid key formats and
  // missing required fields report "Needs attention" rather than "Not configured".
  if (key && apiKeyNeedsAttention(key)) {
    return attentionSummaryOf(key, context, copy.needsAttention);
  }
  if (!key || !dispatches) return inactiveApiSummary(copy);
  return configuredApiSummary(key, context, copy);
};

type LocalTranscriptionStatus = {
  downloaded: boolean;
  checked: boolean;
  selectable: boolean;
  loaded: boolean;
};

const localTranscriptionSummary = (
  intl: IntlShape,
  model: ReturnType<typeof normalizeLocalWhisperModel>,
  status: LocalTranscriptionStatus,
  copy: Pick<SummaryCopy, "onThisComputer" | "needsAttention">,
): ModelSummary => {
  const localModel = LOCAL_MODEL_OPTIONS.find(
    (option) => option.value === model,
  );
  const shortName = localModel
    ? intl.formatMessage(
        LOCAL_MODEL_SHORT_LABELS[localModel.value] ?? localModel.label,
      )
    : model;
  // Before statuses load, the store intentionally reports the selected model as
  // active so startup does not flash a false warning.
  if (status.loaded && !status.downloaded) {
    return {
      model: intl.formatMessage({ defaultMessage: "Not downloaded yet" }),
      location: copy.onThisComputer,
      tone: "attention",
    };
  }
  if (status.loaded && !status.selectable) {
    return {
      model: shortName,
      location: copy.needsAttention,
      tone: "attention",
    };
  }
  const unchecked = status.loaded && !status.checked;

  return {
    model: shortName,
    location: unchecked
      ? intl.formatMessage({
          id: "not_checked_yet",
          defaultMessage: "Not checked yet.",
        })
      : copy.onThisComputer,
    tone: "active",
  };
};

const optionalCapabilitySummaryOf = (
  isOff: boolean,
  key: SettingsApiKey | null,
  dispatches: boolean,
  copy: SummaryCopy,
): ModelSummary =>
  isOff
    ? { model: copy.off, location: null, tone: "inactive" }
    : apiSummaryOf(key, "post-processing", dispatches, copy);

/**
 * Transcription has two modes, and the local one answers from the downloaded
 * model rather than a key. The switch covers the whole union, so a third mode
 * cannot fall through to the provider branch and name a key it is not using.
 */
const transcriptionSummaryOf = (
  mode: TranscriptionMode,
  local: ModelSummary,
  key: SettingsApiKey | null,
  dispatches: boolean,
  copy: SummaryCopy,
): ModelSummary => {
  switch (mode) {
    case "local":
      return local;
    case "api":
      return apiSummaryOf(key, "transcription", dispatches, copy);
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
};

/**
 * Post processing has three modes where the other capabilities have two, and
 * the on-device engine is not a provider: it runs here, with no key and no
 * network, so it must not read "Not configured".
 *
 * The switch covers the whole mode union. The AI and models page reads the
 * same three answers from `resolveAiProviderSummary`; this row presents them in
 * two lines, and both surfaces are exhaustive so a mode added later cannot fall
 * through to the provider branch and report a key the app is not using.
 */
const postProcessingSummaryOf = (
  mode: PostProcessingMode,
  key: SettingsApiKey | null,
  dispatches: boolean,
  copy: SummaryCopy,
): ModelSummary => {
  switch (mode) {
    case "local":
      return {
        model: copy.localEngine,
        location: copy.onThisComputer,
        tone: "active",
      };
    case "none":
      return { model: copy.off, location: null, tone: "inactive" };
    case "api":
      return apiSummaryOf(key, "post-processing", dispatches, copy);
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
};

/**
 * Leading mark helper audited by `settings-row-icon-coverage.test.ts`.
 *
 * Always renders the stock job glyph (`AudioLines`, `WandSparkles`,
 * `MessagesSquare`) and overlays a smaller bottom-right `ProviderLogo` with a
 * transparent radial mask cutout when the row resolves to a vendored provider.
 */
const leadingGlyph = (
  summary: ModelSummary,
  Glyph: LucideIcon,
  scale: ModelJobBadgeScale,
) => (
  <ModelJobBadge
    Glyph={Glyph}
    provider={summary.provider}
    scale={scale}
    muted={summary.tone === "inactive"}
  />
);

export type YourModelsCardProps = {
  /**
   * Corner-badge size preset. Defaults to `"default"` (`24/12 px` with `13 px`
   * optical boost for wide/intricate marks); `"crisp"` enlarges to `26/13 px`.
   */
  badgeScale?: ModelJobBadgeScale;
};

/**
 * The unified AI configuration summary on Settings Overview.
 *
 * Uses three equal `SettingSummaryRow` peer rows so it shares exact height,
 * surface, divider, hover, and focus parity with `Shortcuts` beside it. Each
 * row keeps its stock job glyph visible and badges it with a smaller
 * bottom-right provider logo when configured, preserving both job and provider
 * identity even when all three rows share the same provider.
 */
export const YourModelsCard = ({
  badgeScale = "default",
}: YourModelsCardProps) => {
  const intl = useIntl();

  const [
    transcriptionMode,
    transcriptionModel,
    transcriptionDownloaded,
    transcriptionChecked,
    transcriptionSelectable,
    transcriptionStatusesLoaded,
    transcriptionKey,
    transcriptionDispatches,
  ] = useAppStore((state) => {
    const config = state.settings.aiTranscription;
    const model = normalizeLocalWhisperModel(config.modelSize);
    const status = config.localModelManagement.modelStatuses[model];
    return [
      getEffectiveTranscriptionMode(state),
      model,
      Boolean(status?.downloaded),
      Boolean(status?.checked),
      isLocalTranscriptionModelSelectable(config, model),
      config.localModelManagement.modelStatusesLoaded,
      apiKeyOf(state, config.selectedApiKeyId),
      // What the app would actually dispatch with, not only the mode that is
      // selected: a key row with no credential falls back at runtime.
      getTranscriptionPrefs(state).mode === "api",
    ] as const;
  });

  const [postProcessingMode, postProcessingKey, postProcessingDispatches] =
    useAppStore(
      (state) =>
        [
          getEffectivePostProcessingMode(state),
          apiKeyOf(state, state.settings.aiPostProcessing.selectedApiKeyId),
          getGenerativePrefs(state).mode === "api",
        ] as const,
    );

  const [agentMode, agentKey, agentDispatches] = useAppStore(
    (state) =>
      [
        getEffectiveAgentMode(state),
        apiKeyOf(state, state.settings.agentMode.selectedApiKeyId),
        getAgentModePrefs(state).mode === "api",
      ] as const,
  );

  const copy: SummaryCopy = {
    cloud: intl.formatMessage({ defaultMessage: "Cloud" }),
    onThisComputer: intl.formatMessage({ defaultMessage: "On this computer" }),
    notConfigured: intl.formatMessage({ defaultMessage: "Not configured" }),
    needsAttention: intl.formatMessage({ defaultMessage: "Needs attention" }),
    reenterKey: intl.formatMessage({ defaultMessage: "Re-enter key" }),
    off: intl.formatMessage({ defaultMessage: "Off" }),
    localEngine: intl.formatMessage({ defaultMessage: "Local engine" }),
  };

  const transcriptionSummary = transcriptionSummaryOf(
    transcriptionMode,
    localTranscriptionSummary(
      intl,
      transcriptionModel,
      {
        downloaded: transcriptionDownloaded,
        checked: transcriptionChecked,
        selectable: transcriptionSelectable,
        loaded: transcriptionStatusesLoaded,
      },
      copy,
    ),
    transcriptionKey,
    transcriptionDispatches,
    copy,
  );

  const postProcessingSummary = postProcessingSummaryOf(
    postProcessingMode,
    postProcessingKey,
    postProcessingDispatches,
    copy,
  );

  const agentSummary = optionalCapabilitySummaryOf(
    agentMode === "none",
    agentKey,
    agentDispatches,
    copy,
  );

  return (
    <SettingGroup
      title={<FormattedMessage defaultMessage="Your models" />}
      action={
        <SettingGroupLink to={settingsPagePath("ai-models")}>
          <FormattedMessage defaultMessage="Manage models" />
        </SettingGroupLink>
      }
      flush
    >
      <SettingSummaryRow
        linksTo="ai_transcription"
        subtitle={<FormattedMessage defaultMessage="AI transcription" />}
        title={transcriptionSummary.model}
        value={transcriptionSummary.location ?? undefined}
        tone={transcriptionSummary.tone}
        icon={leadingGlyph(
          transcriptionSummary,
          MODEL_JOB_GLYPHS.transcription,
          badgeScale,
        )}
      />
      <SettingSummaryRow
        linksTo="ai_post_processing"
        subtitle={<FormattedMessage defaultMessage="AI post processing" />}
        title={postProcessingSummary.model}
        value={postProcessingSummary.location ?? undefined}
        tone={postProcessingSummary.tone}
        icon={leadingGlyph(
          postProcessingSummary,
          MODEL_JOB_GLYPHS.postProcessing,
          badgeScale,
        )}
      />
      <SettingSummaryRow
        linksTo="assistant_mode"
        subtitle={<FormattedMessage defaultMessage="Assistant mode" />}
        title={agentSummary.model}
        value={agentSummary.location ?? undefined}
        tone={agentSummary.tone}
        icon={leadingGlyph(
          agentSummary,
          MODEL_JOB_GLYPHS.assistant,
          badgeScale,
        )}
      />
    </SettingGroup>
  );
};
