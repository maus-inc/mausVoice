import { Brush, RefreshCw, Zap } from "lucide-react";
import { Alert, Box, Chip, Stack } from "@mui/material";
import type { ApiKey, ApiKeyProvider, StylingMode } from "@maus-inc/types";
import type { ActionStatus } from "../../../types/state.types";
import type { ChangeEvent } from "react";
import { useEffect } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { produceAppState, useAppStore } from "../../../store";
import {
  getEffectivePostProcessingMode,
  getEffectiveTranscriptionMode,
  getGenerativePrefs,
  getMyUserPreferences,
  TRANSCRIPTION_CAPABLE_PROVIDERS,
} from "../../../utils/user.utils";
import {
  setFastStyleShortDictationsEnabled,
  setStylingMode,
} from "../../../actions/user.actions";
import { logOnRejection } from "../../../utils/promise.utils";
import { getEffectiveStylingMode } from "../../../utils/feature.utils";
import { isPostProcessingOff } from "../../../utils/post-processing.utils";
import {
  apiKeyNeedsReentry,
  countApiKeysNeedingAttention,
  isApiKeyUsable,
} from "../../../utils/api-key.utils";
import type { AppState } from "../../../state/app.state";
import {
  POST_PROCESSING_MODELS_REQUIRE_EXPLICIT,
  resolveAiProviderSummary,
  type AiProviderSummary,
} from "../../../utils/ai-provider-summary.utils";
import { getModelProviderRepo } from "../../../repos";
import { AiProviderRow } from "../AiProviderRow";
import { getProviderDisplayName } from "../api-key-provider-config";
import { SegmentedControl } from "../../common/SegmentedControl";
import {
  AssistantJobGlyph,
  PostProcessingJobGlyph,
  TranscriptionJobGlyph,
} from "../model-job-glyphs";
import { SettingGroup, SettingRow, SettingToggleRow } from "../SettingRow";
import { openAssistantModeDialog } from "../../../actions/assistant-mode.actions";
import { setTipAction } from "../../onboarding/tip-actions";
import { useSettingsFocus } from "../settings-highlight";
import { useSettingsAvailability } from "../settings-availability";
import { LocalStylingNotice } from "../../styling/LocalStylingNotice";
import {
  settingGlyphProps,
  settingsRowLeadingSlotFloor,
} from "../setting-row-chassis";

const openDialog = (
  key: "aiTranscriptionDialogOpen" | "aiPostProcessingDialogOpen",
) => {
  produceAppState((draft) => {
    draft.settings[key] = true;
  });
};

type SelectedKeyAttentionState = "reentry" | "attention" | null;

const getSelectedKeyAttentionState = (
  apiKeyById: Record<string, ApiKey | undefined>,
  mode: string | null | undefined,
  selectedApiKeyId: string | null | undefined,
  apiKeysStatus: ActionStatus,
): SelectedKeyAttentionState => {
  if (mode !== "api" || !selectedApiKeyId) {
    return null;
  }
  const key = apiKeyById[selectedApiKeyId];
  if (!key) {
    return apiKeysStatus === "success" ? "attention" : null;
  }
  if (isApiKeyUsable(key)) {
    return null;
  }
  return apiKeyNeedsReentry(key) ? "reentry" : "attention";
};

const SelectedKeyAttentionChip = ({
  state,
}: {
  state: Exclude<SelectedKeyAttentionState, null>;
}) => (
  <Chip
    size="small"
    color="warning"
    label={
      state === "reentry" ? (
        <FormattedMessage defaultMessage="Re-enter key" />
      ) : (
        <FormattedMessage defaultMessage="Needs attention" />
      )
    }
  />
);

const AiModelsAttentionBanner = ({
  attentionKeyCount,
  removedCloudModesCount,
}: {
  attentionKeyCount: number;
  removedCloudModesCount: number;
}) => {
  if (attentionKeyCount <= 0 && removedCloudModesCount <= 0) {
    return null;
  }
  return (
    <Stack spacing={1.5} sx={{ mb: 3 }}>
      {attentionKeyCount > 0 && (
        <Alert severity="warning" sx={{ boxShadow: "none" }}>
          <FormattedMessage
            defaultMessage="{count, plural, one {# saved API provider below needs attention before it can be used.} other {# saved API providers below need attention before they can be used.}}"
            values={{ count: attentionKeyCount }}
          />
        </Alert>
      )}
      {removedCloudModesCount > 0 && (
        <Alert severity="info" sx={{ boxShadow: "none" }}>
          <FormattedMessage defaultMessage="Previous Voquill Cloud mode selections were reset to local or off during migration. Choose a local model or personal API provider below." />
        </Alert>
      )}
    </Stack>
  );
};

/**
 * The providers each task can actually run through, and whether it will run.
 *
 * These are the dispatcher's own tests, not a second list: `getTranscriptionPrefs`
 * refuses a provider outside `TRANSCRIPTION_CAPABLE_PROVIDERS` and falls back to
 * the local model, the post-processing repo builders only exist for the
 * providers that serve generative text, and `willRun` asks those same
 * resolvers whether they would actually return an API task. Asking the same
 * question here is what stops the row from reporting a task as configured
 * while the app runs it some other way, or does not run it at all.
 */
const canTranscribe = (provider: ApiKeyProvider): boolean =>
  TRANSCRIPTION_CAPABLE_PROVIDERS.has(provider);

// `getModelProviderRepo` has no case for a provider string a newer build wrote,
// and returns undefined there rather than a repo. The resolver never asks about
// such a provider (it reads as `unknown-provider` first), so this guard is the
// second line: a predicate that throws must not take the whole page down.
const canGenerateText = (provider: ApiKeyProvider): boolean =>
  getModelProviderRepo(provider)?.supportsGenerativeTextModels === true;

const summariseTranscription = (state: AppState): AiProviderSummary =>
  resolveAiProviderSummary({
    apiKeysStatus: state.settings.apiKeysStatus,
    mode: getEffectiveTranscriptionMode(state),
    selectedApiKeyId: state.settings.aiTranscription.selectedApiKeyId,
    apiKeyById: state.apiKeyById,
    providerNameOf: (provider) =>
      getProviderDisplayName(provider, "transcription"),
    supportsTask: canTranscribe,
    task: "transcription",
    willRun: () => true,
  });

const summarisePostProcessing = (state: AppState): AiProviderSummary => {
  const generativePrefs = getGenerativePrefs(state);
  // Ollama and OpenAI Compatible build no repo at all while
  // `postProcessingModel` is unset, so a usable key still does nothing
  // until a model is picked. `supportsTask` says the provider *can* do this
  // task; `willRun` says whether it *will* with the current setup.
  return resolveAiProviderSummary({
    apiKeysStatus: state.settings.apiKeysStatus,
    mode: getEffectivePostProcessingMode(state),
    selectedApiKeyId: state.settings.aiPostProcessing.selectedApiKeyId,
    apiKeyById: state.apiKeyById,
    providerNameOf: (provider) =>
      getProviderDisplayName(provider, "post-processing"),
    supportsTask: canGenerateText,
    task: "post-processing",
    // Only Ollama and OpenAI Compatible build no repo at all while
    // `postProcessingModel` is unset; every other provider has a default and
    // runs without an explicit model. Marking them needs-setup would show a
    // false "Model needed" while cleanup actually runs.
    willRun: (provider) => {
      if (generativePrefs.mode !== "api") return true;
      return POST_PROCESSING_MODELS_REQUIRE_EXPLICIT.has(provider)
        ? generativePrefs.postProcessingModel !== null
        : true;
    },
  });
};

export default function AiModelsSettingsPage() {
  const intl = useIntl();
  const availability = useSettingsAvailability();
  const focusSetting = useSettingsFocus();

  // The generative-provider tip floats in the corner stack (TipToaster) while
  // this page is open, and its Add API key action completes the task in place:
  // it reveals the post-processing row (the layout scrolls it into view and
  // lights it up) and opens the dialog that owns that choice, so the person
  // picks a provider there rather than being handed one provider's key form.
  const transcriptionSummary = useAppStore(summariseTranscription);
  const postProcessingSummary = useAppStore(summarisePostProcessing);

  // A credential-free mode (local/off) still needs to flag a selected key
  // that requires repair: the row stays actionable even when transcription
  // is local or post processing is off.
  const transcriptionKeyAttention = useAppStore((state) => {
    const { selectedApiKeyId } = state.settings.aiTranscription;
    if (!selectedApiKeyId) return null;
    const key = state.apiKeyById[selectedApiKeyId];
    if (!key || isApiKeyUsable(key)) return null;
    return apiKeyNeedsReentry(key) ? "needs-reentry" : "needs-attention";
  });
  const postProcessingKeyAttention = useAppStore((state) => {
    const { selectedApiKeyId } = state.settings.aiPostProcessing;
    if (!selectedApiKeyId) return null;
    const key = state.apiKeyById[selectedApiKeyId];
    if (!key || isApiKeyUsable(key)) return null;
    return apiKeyNeedsReentry(key) ? "needs-reentry" : "needs-attention";
  });

  useEffect(
    () =>
      setTipAction("generative-provider", () => {
        focusSetting("ai_post_processing");
        openDialog("aiPostProcessingDialogOpen");
      }),
    [focusSetting],
  );

  const [
    attentionKeyCount,
    agentAttentionState,
    removedCloudModesCount,
    stylingMode,
    disableAutoStyleLoading,
    fastStyleShortDictationsEnabled,
  ] = useAppStore(
    (state) =>
      [
        countApiKeysNeedingAttention(state.settings.apiKeys),
        getSelectedKeyAttentionState(
          state.apiKeyById,
          state.settings.agentMode.mode,
          state.settings.agentMode.selectedApiKeyId,
          state.settings.apiKeysStatus,
        ),
        state.voquillMigration.report?.removedModesReset.length ?? 0,
        getEffectiveStylingMode(state),
        state.local.disableAutoStyleLoading ?? false,
        getMyUserPreferences(state)?.fastStyleShortDictationsEnabled ?? true,
      ] as const,
  );

  // Sourced from the engine's own predicate rather than from the switch's
  // stored preference: the notice describes what will run, and the preference
  // only says what the user would like to run.
  const postProcessingOff = useAppStore(isPostProcessingOff);

  const handleStylingModeChange = (value: StylingMode) => {
    logOnRejection(setStylingMode(value), "settings page: setStylingMode");
  };

  const handleToggleFastStyleShortDictations = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    logOnRejection(
      setFastStyleShortDictationsEnabled(event.target.checked),
      "settings page: setFastStyleShortDictationsEnabled",
    );
  };

  const handleToggleAutoStyleLoading = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    produceAppState((draft) => {
      draft.local.disableAutoStyleLoading = !event.target.checked;
    });
  };

  return (
    <>
      <AiModelsAttentionBanner
        attentionKeyCount={attentionKeyCount}
        removedCloudModesCount={removedCloudModesCount}
      />
      <SettingGroup title={<FormattedMessage defaultMessage="Transcription" />}>
        <AiProviderRow
          settingKey="ai_transcription"
          task={intl.formatMessage({ defaultMessage: "AI transcription" })}
          summary={transcriptionSummary}
          fallbackGlyph={<TranscriptionJobGlyph {...settingGlyphProps} />}
          onClick={() => openDialog("aiTranscriptionDialogOpen")}
          keyAttentionKind={transcriptionKeyAttention}
        />
      </SettingGroup>

      <SettingGroup
        title={<FormattedMessage defaultMessage="Post processing" />}
      >
        <AiProviderRow
          settingKey="ai_post_processing"
          task={intl.formatMessage({ defaultMessage: "AI post processing" })}
          summary={postProcessingSummary}
          fallbackGlyph={<PostProcessingJobGlyph {...settingGlyphProps} />}
          onClick={() => openDialog("aiPostProcessingDialogOpen")}
          keyAttentionKind={postProcessingKeyAttention}
        />
        {availability.fast_styling_for_short_dictations && (
          <SettingToggleRow
            settingKey="fast_styling_for_short_dictations"
            title={
              <FormattedMessage defaultMessage="Fast styling for short dictations" />
            }
            description={
              <FormattedMessage defaultMessage="Style a word, a sentence, or about two sentences on your device instead of waiting for the post-processing provider. Longer dictations always use the provider." />
            }
            icon={<Zap {...settingGlyphProps} />}
            checked={fastStyleShortDictationsEnabled}
            onChange={handleToggleFastStyleShortDictations}
          />
        )}
        {postProcessingOff && (
          <Box sx={{ display: "flex", gap: 2, px: 2, py: 1.5 }}>
            {/* The row's leading lane, held open so the notice starts on the
                same column as the titles it explains. */}
            <Box
              aria-hidden
              sx={{ width: settingsRowLeadingSlotFloor, flexShrink: 0 }}
            />
            <LocalStylingNotice />
          </Box>
        )}
      </SettingGroup>

      <SettingGroup title={<FormattedMessage defaultMessage="Assistant" />}>
        <SettingRow
          settingKey="assistant_mode"
          title={<FormattedMessage defaultMessage="Assistant mode" />}
          description={
            <FormattedMessage defaultMessage="Ask questions, edit text, and run tools from the same place you dictate." />
          }
          icon={<AssistantJobGlyph {...settingGlyphProps} />}
          control={
            agentAttentionState ? (
              <SelectedKeyAttentionChip state={agentAttentionState} />
            ) : (
              <Chip
                size="small"
                color="primary"
                label={<FormattedMessage defaultMessage="Beta" />}
              />
            )
          }
          // Shared with the toast the voice assistant raises when it is
          // disabled, so the two surfaces cannot disagree about where this
          // dialog lives.
          onClick={openAssistantModeDialog}
        />
      </SettingGroup>

      <SettingGroup title={<FormattedMessage defaultMessage="Styles" />}>
        <SettingRow
          settingKey="styling_mode"
          title={<FormattedMessage defaultMessage="Styling mode" />}
          description={
            <FormattedMessage defaultMessage="Based on app picks the style from whatever you are writing into. Manual keeps one style until you say otherwise." />
          }
          icon={<Brush {...settingGlyphProps} />}
          control={
            <SegmentedControl<StylingMode>
              value={stylingMode}
              onChange={handleStylingModeChange}
              options={[
                {
                  value: "app",
                  label: intl.formatMessage({
                    defaultMessage: "Based on app",
                  }),
                },
                {
                  value: "manual",
                  label: intl.formatMessage({ defaultMessage: "Manual" }),
                },
              ]}
              ariaLabel={intl.formatMessage({
                defaultMessage: "Styling mode",
              })}
            />
          }
        />
        {availability.automatic_style_loading && (
          <SettingToggleRow
            settingKey="automatic_style_loading"
            title={
              <FormattedMessage defaultMessage="Automatic style loading" />
            }
            description={
              <FormattedMessage defaultMessage="Loads the manual style configured for the app you were in when dictation started." />
            }
            icon={<RefreshCw {...settingGlyphProps} />}
            checked={!disableAutoStyleLoading}
            onChange={handleToggleAutoStyleLoading}
          />
        )}
      </SettingGroup>
    </>
  );
}
