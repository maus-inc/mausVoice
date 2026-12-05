import { getRec } from "@maus-inc/utilities";
import { Box, Typography, type Theme } from "@mui/material";
import type { SystemStyleObject } from "@mui/system";
import type { LucideIcon } from "lucide-react";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import { useNavigate } from "react-router-dom";
import type { ApiKeyProvider } from "@maus-inc/types";
import type { AppState } from "../../../state/app.state";
import {
  isLocalTranscriptionModelSelectable,
  type SettingsApiKey,
} from "../../../state/settings.state";
import { useAppStore } from "../../../store";
import { cssTransition } from "../../../styles/motion";
import { highlight, ink } from "../../../styles/palette";
import { apiKeyNeedsReentry } from "../../../utils/api-key.utils";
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
import {
  hasProviderLogo,
  ProviderLogo,
} from "../../common/provider-logos/ProviderLogo";
import type { ApiKeyListContext } from "../ApiKeyList";
import {
  getProviderDisplayName,
  getProviderLocation,
  type ProviderLocation,
} from "../api-key-provider-config";
import { MODEL_JOB_GLYPHS } from "../model-job-glyphs";
import { SettingGroup, SettingGroupLink } from "../SettingRow";
import { resolveSummaryTarget } from "../SettingSummaryRow";
import {
  interactiveSx,
  settingsRowInset,
  TrailingGlyph,
} from "../setting-row-chassis";
import { settingsPagePath } from "../settings-routes";

/**
 * Visual scale for the unified AI configuration card.
 *
 * All three capabilities share one leading lane so their icons align along a
 * single vertical spine and their labels begin on the same column. AI
 * transcription leads with a larger primary mark while post-processing and
 * Assistant mode sit grouped below at a subordinate scale.
 */
const ICON_LANE_WIDTH = 36;
const ICON_LABEL_GAP = 1.75;
const PRIMARY_PROVIDER_LOGO_SIZE = 32;
const PRIMARY_GLYPH_SIZE = 30;
const PRIMARY_MODEL_LETTER_SPACING = "-0.015em";
const SUPPORTING_MARK_SIZE = 16;
// Keep concise capability labels on one line while yielding gracefully in
// narrow panes or verbose translations.
const SUPPORTING_LABEL_MAX_WIDTH = "52%";
const CHEVRON_LANE_WIDTH = 20;
// Trim the trailing button gap from 14px to 8px so it matches
// `SettingSummaryRow` before its chevron without shifting the label column.
const SUPPORTING_CHEVRON_MARGIN_ADJUSTMENT = -0.75;
const PRIMARY_CHEVRON_SIZE = 20;
const SUPPORTING_CHEVRON_SIZE = 16;
const CHEVRON_CLASS = "models-card-chevron";

const buttonResetSx: SystemStyleObject<Theme> = {
  display: "flex",
  alignItems: "center",
  gap: ICON_LABEL_GAP,
  width: "100%",
  px: settingsRowInset,
  m: 0,
  border: 0,
  background: "none",
  font: "inherit",
  color: "inherit",
  textAlign: "left",
  textDecoration: "none",
  [`& .${CHEVRON_CLASS}`]: {
    transition: `${cssTransition("color")}, ${cssTransition("opacity")}`,
  },
  [`&:hover .${CHEVRON_CLASS}`]: {
    color: "text.primary",
    opacity: 1,
  },
};

const primaryButtonSx =
  (hasSupporting: boolean) =>
  (theme: Theme): SystemStyleObject<Theme> => ({
    ...buttonResetSx,
    // 93 + 1px band divider + 2 * 40 supporting rows + 2px card borders = 176px,
    // matching the 3-row default Shortcuts card beside it on Overview.
    minHeight: 93,
    py: 2,
    // Individual corner keys bypass MUI's numeric borderRadius multiplier, so
    // read the theme token directly to trace the card's rounded corners on focus.
    borderTopLeftRadius: theme.shape.borderRadius,
    borderTopRightRadius: theme.shape.borderRadius,
    ...(hasSupporting
      ? {}
      : {
          borderBottomLeftRadius: theme.shape.borderRadius,
          borderBottomRightRadius: theme.shape.borderRadius,
        }),
  });

const primaryIconLaneSx: SystemStyleObject<Theme> = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  width: ICON_LANE_WIDTH,
  height: ICON_LANE_WIDTH,
  lineHeight: 0,
};

const primaryTextColumnSx: SystemStyleObject<Theme> = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minWidth: 0,
};

const supportingBandSx = (theme: Theme): SystemStyleObject<Theme> => ({
  bgcolor: ink(0.024),
  ...theme.applyStyles("dark", {
    bgcolor: highlight(0.024),
  }),
});

const supportingButtonSx =
  (isFirst: boolean, isLast: boolean, roundTop: boolean) =>
  (theme: Theme): SystemStyleObject<Theme> => ({
    ...buttonResetSx,
    minHeight: 40,
    pt: isFirst ? 1.125 : 0.875,
    pb: isLast ? 1.125 : 0.875,
    ...(roundTop
      ? {
          borderTopLeftRadius: theme.shape.borderRadius,
          borderTopRightRadius: theme.shape.borderRadius,
        }
      : {}),
    ...(isLast
      ? {
          borderBottomLeftRadius: theme.shape.borderRadius,
          borderBottomRightRadius: theme.shape.borderRadius,
        }
      : {}),
  });

const supportingIconLaneSx: SystemStyleObject<Theme> = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  width: ICON_LANE_WIDTH,
  height: SUPPORTING_MARK_SIZE,
  lineHeight: 0,
};

const supportingBodySx: SystemStyleObject<Theme> = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 1,
  flex: 1,
  minWidth: 0,
};

const supportingLabelSx: SystemStyleObject<Theme> = {
  color: "text.secondary",
  lineHeight: 1.3,
  minWidth: 0,
  flexShrink: 0,
  maxWidth: SUPPORTING_LABEL_MAX_WIDTH,
};

const supportingValueClusterSx: SystemStyleObject<Theme> = {
  display: "inline-flex",
  flexWrap: "wrap",
  justifyContent: "flex-end",
  alignItems: "baseline",
  columnGap: 0.75,
  rowGap: 0,
  textAlign: "right",
  minWidth: 0,
  flexShrink: 1,
};

const supportingChevronLaneSx: SystemStyleObject<Theme> = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  flexShrink: 0,
  width: CHEVRON_LANE_WIDTH,
  ml: SUPPORTING_CHEVRON_MARGIN_ADJUSTMENT,
  color: "text.secondary",
  opacity: 0.7,
};

/**
 * The key row a selection points at, unresolved.
 *
 * The row itself is what a summary needs: it carries the provider and the base
 * URL, and the base URL is half of where the work actually happens.
 */
const apiKeyOf = (
  state: AppState,
  keyId: string | null,
): SettingsApiKey | null => getRec(state.apiKeyById, keyId) ?? null;

type ModelTone = "active" | "inactive" | "attention";

/**
 * One capability's resolved summary for the Overview card.
 *
 * The words carry the state on their own. Tone governs only typographic weight
 * and neutral ink hierarchy so active and attention states stay crisp while
 * disabled or unconfigured capabilities visually recede.
 */
type ModelSummary = {
  /** The model, provider, or state the capability names. */
  model: string;
  /** Where the work happens, when that is knowable. */
  location: string | null;
  /** Visual emphasis derived strictly from runtime resolution. */
  tone: ModelTone;
  /**
   * The provider the capability resolves to, when it has published artwork.
   *
   * Kept separate from `model` so the mark renders the provider's logo when
   * applicable and falls back to the shared job glyph otherwise.
   */
  provider?: ApiKeyProvider;
};

type SummaryCopy = {
  cloud: string;
  onThisComputer: string;
  notConfigured: string;
  reenterKey: string;
  off: string;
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

const apiSummaryOf = (
  key: SettingsApiKey | null,
  context: ApiKeyListContext,
  dispatches: boolean,
  copy: SummaryCopy,
): ModelSummary => {
  if (key?.credentialStatus === "needs_reentry" && apiKeyNeedsReentry(key)) {
    return {
      model: copy.reenterKey,
      location: null,
      tone: "attention",
      provider: hasProviderLogo(key.provider) ? key.provider : undefined,
    };
  }
  if (!key || !dispatches) {
    return { model: copy.notConfigured, location: null, tone: "inactive" };
  }
  const name = getProviderDisplayName(key.provider, context);
  if (!name) {
    return { model: copy.notConfigured, location: null, tone: "inactive" };
  }
  return {
    model: name,
    location: locationWord(
      getProviderLocation(key.provider, key.baseUrl),
      copy,
    ),
    tone: "active",
    provider: hasProviderLogo(key.provider) ? key.provider : undefined,
  };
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
  onThisComputer: string,
): ModelSummary => {
  const localModel = LOCAL_MODEL_OPTIONS.find(
    (option) => option.value === model,
  );
  const shortName = localModel
    ? intl.formatMessage(
        LOCAL_MODEL_SHORT_LABELS[localModel.value] ?? localModel.label,
      )
    : model;
  // Before statuses load, the store carries no error distinction and
  // intentionally displays the selected model as active so startup does not
  // flash a false warning.
  if (status.loaded && !status.downloaded) {
    return {
      model: intl.formatMessage({ defaultMessage: "Not downloaded yet" }),
      location: onThisComputer,
      tone: "attention",
    };
  }
  if (status.loaded && !status.selectable) {
    return {
      model: shortName,
      location: intl.formatMessage({ defaultMessage: "Needs attention" }),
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
      : onThisComputer,
    tone: "active",
  };
};

const supportingSummaryOf = (
  isOff: boolean,
  key: SettingsApiKey | null,
  dispatches: boolean,
  copy: SummaryCopy,
): ModelSummary =>
  isOff
    ? { model: copy.off, location: null, tone: "inactive" }
    : apiSummaryOf(key, "post-processing", dispatches, copy);

type CapabilityMarkProps = {
  summary: ModelSummary;
  Glyph: LucideIcon;
  tier: "primary" | "supporting";
};

const CapabilityMark = ({ summary, Glyph, tier }: CapabilityMarkProps) => {
  if (summary.provider) {
    return (
      <ProviderLogo
        provider={summary.provider}
        size={
          tier === "primary" ? PRIMARY_PROVIDER_LOGO_SIZE : SUPPORTING_MARK_SIZE
        }
      />
    );
  }
  const size = tier === "primary" ? PRIMARY_GLYPH_SIZE : SUPPORTING_MARK_SIZE;
  return <Glyph size={size} strokeWidth={1.9} />;
};

type PrimaryTranscriptionButtonProps = {
  to: string;
  label: ReactNode;
  summary: ModelSummary;
  hasSupporting: boolean;
};

const PrimaryTranscriptionButton = ({
  to,
  label,
  summary,
  hasSupporting,
}: PrimaryTranscriptionButtonProps) => {
  const navigate = useNavigate();
  const isInactive = summary.tone === "inactive";

  return (
    <Box
      component="button"
      type="button"
      data-model-role="primary"
      data-model-tone={summary.tone}
      onClick={() => navigate(to)}
      sx={[primaryButtonSx(hasSupporting), interactiveSx]}
    >
      <Box
        component="span"
        aria-hidden
        sx={[
          primaryIconLaneSx,
          { color: isInactive ? "text.secondary" : "text.primary" },
        ]}
      >
        <CapabilityMark
          summary={summary}
          Glyph={MODEL_JOB_GLYPHS.transcription}
          tier="primary"
        />
      </Box>
      <Box
        component="span"
        className="setting-row-label"
        sx={primaryTextColumnSx}
      >
        <Typography
          variant="caption"
          component="span"
          sx={{ color: "text.secondary", fontWeight: 500, lineHeight: 1.3 }}
        >
          {label}
        </Typography>
        <Typography
          variant="titleMedium"
          component="span"
          sx={{
            color: isInactive ? "text.secondary" : "text.primary",
            letterSpacing: PRIMARY_MODEL_LETTER_SPACING,
            lineHeight: 1.25,
            mt: 0.25,
            // `anywhere` participates in CSS flex min-content sizing so long
            // unspaced model identifiers wrap inside narrow panes without overflow.
            overflowWrap: "anywhere",
          }}
        >
          {summary.model}
        </Typography>
        {summary.location && (
          <Typography
            variant="bodySmall"
            component="span"
            sx={{ color: "text.secondary", lineHeight: 1.35, mt: 0.25 }}
          >
            {summary.location}
          </Typography>
        )}
      </Box>
      <TrailingGlyph>
        <Box
          component="span"
          aria-hidden
          className={CHEVRON_CLASS}
          sx={{ display: "inline-flex", opacity: 0.75 }}
        >
          <ChevronRight size={PRIMARY_CHEVRON_SIZE} strokeWidth={1.9} />
        </Box>
      </TrailingGlyph>
    </Box>
  );
};

type SupportingCapabilityButtonProps = {
  to: string;
  label: ReactNode;
  summary: ModelSummary;
  Glyph: LucideIcon;
  isFirst: boolean;
  isLast: boolean;
  roundTop: boolean;
};

const SupportingCapabilityButton = ({
  to,
  label,
  summary,
  Glyph,
  isFirst,
  isLast,
  roundTop,
}: SupportingCapabilityButtonProps) => {
  const navigate = useNavigate();
  const isInactive = summary.tone === "inactive";

  return (
    <Box
      component="button"
      type="button"
      data-model-role="supporting"
      data-model-tone={summary.tone}
      onClick={() => navigate(to)}
      sx={[supportingButtonSx(isFirst, isLast, roundTop), interactiveSx]}
    >
      <Box
        component="span"
        aria-hidden
        sx={[
          supportingIconLaneSx,
          {
            color: "text.secondary",
            opacity: isInactive && !summary.provider ? 0.68 : 1,
          },
        ]}
      >
        <CapabilityMark summary={summary} Glyph={Glyph} tier="supporting" />
      </Box>
      <Box component="span" sx={supportingBodySx}>
        <Typography
          variant="bodySmall"
          component="span"
          className="setting-row-label"
          sx={supportingLabelSx}
        >
          {label}
        </Typography>
        <Box component="span" sx={supportingValueClusterSx}>
          <Typography
            variant={isInactive ? "bodySmall" : "labelMedium"}
            component="span"
            sx={{
              color: isInactive ? "text.secondary" : "text.primary",
              lineHeight: 1.3,
              overflowWrap: "anywhere",
            }}
          >
            {summary.model}
          </Typography>
          {summary.location && (
            <Typography
              variant="caption"
              component="span"
              sx={{
                color: "text.secondary",
                lineHeight: 1.3,
                // Match model wrapping so verbose translations never exceed
                // narrow flex panes on min-content calculation.
                overflowWrap: "anywhere",
              }}
            >
              {summary.location}
            </Typography>
          )}
        </Box>
      </Box>
      <Box
        component="span"
        aria-hidden
        className={CHEVRON_CLASS}
        sx={supportingChevronLaneSx}
      >
        <ChevronRight size={SUPPORTING_CHEVRON_SIZE} strokeWidth={1.9} />
      </Box>
    </Box>
  );
};

/**
 * The unified AI configuration summary on Settings Overview.
 *
 * AI transcription forms the primary anchor at the top of the card. Post
 * processing and Assistant mode sit grouped beneath it on a recessed shelf with
 * subordinate marks aligned to the same lower-left spine, while keeping each
 * capability an independent button linked to its setting on AI and models.
 */
export const YourModelsCard = () => {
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
    reenterKey: intl.formatMessage({ defaultMessage: "Re-enter key" }),
    off: intl.formatMessage({ defaultMessage: "Off" }),
  };

  const transcriptionSummary =
    transcriptionMode === "local"
      ? localTranscriptionSummary(
          intl,
          transcriptionModel,
          {
            downloaded: transcriptionDownloaded,
            checked: transcriptionChecked,
            selectable: transcriptionSelectable,
            loaded: transcriptionStatusesLoaded,
          },
          copy.onThisComputer,
        )
      : apiSummaryOf(
          transcriptionKey,
          "transcription",
          transcriptionDispatches,
          copy,
        );

  const postProcessingSummary = supportingSummaryOf(
    postProcessingMode === "none",
    postProcessingKey,
    postProcessingDispatches,
    copy,
  );

  const agentSummary = supportingSummaryOf(
    agentMode === "none",
    agentKey,
    agentDispatches,
    copy,
  );

  const transcriptionTarget = resolveSummaryTarget("ai_transcription");
  const supportingItems = [
    {
      key: "ai_post_processing",
      to: resolveSummaryTarget("ai_post_processing"),
      label: <FormattedMessage defaultMessage="AI post processing" />,
      summary: postProcessingSummary,
      Glyph: MODEL_JOB_GLYPHS.postProcessing,
    },
    {
      key: "assistant_mode",
      to: resolveSummaryTarget("assistant_mode"),
      label: <FormattedMessage defaultMessage="Assistant mode" />,
      summary: agentSummary,
      Glyph: MODEL_JOB_GLYPHS.assistant,
    },
  ].filter((item): item is typeof item & { to: string } => item.to !== null);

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
      {transcriptionTarget && (
        <PrimaryTranscriptionButton
          to={transcriptionTarget}
          label={<FormattedMessage defaultMessage="AI transcription" />}
          summary={transcriptionSummary}
          hasSupporting={supportingItems.length > 0}
        />
      )}
      {supportingItems.length > 0 && (
        <Box data-model-role="supporting-group" sx={supportingBandSx}>
          {supportingItems.map((item, index) => (
            <SupportingCapabilityButton
              key={item.key}
              to={item.to}
              label={item.label}
              summary={item.summary}
              Glyph={item.Glyph}
              isFirst={index === 0}
              isLast={index === supportingItems.length - 1}
              roundTop={index === 0 && transcriptionTarget === null}
            />
          ))}
        </Box>
      )}
    </SettingGroup>
  );
};
