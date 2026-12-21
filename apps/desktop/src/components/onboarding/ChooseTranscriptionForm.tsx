import {
  RADIUS_CARD,
  RADIUS_CONTROL,
  RADIUS_INPUT,
  RADIUS_PILL,
} from "../../styles/radii";
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Cpu,
  KeyRound,
  Lock,
  Mic,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  Type,
  X,
} from "lucide-react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Collapse,
  FormControl,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Stack,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";
import { loadApiKeys } from "../../actions/api-key.actions";
import { showErrorSnackbar } from "../../actions/app.actions";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import {
  cancelLocalTranscriptionModelDownload,
  deleteLocalTranscriptionModel,
  downloadLocalTranscriptionModel,
  pauseLocalTranscriptionModelDownload,
  refreshLocalTranscriptionDevices,
  refreshLocalTranscriptionModelStatuses,
  resumeLocalTranscriptionModelDownload,
  selectValidLocalTranscriptionFallbackModel,
} from "../../actions/settings-local-transcription.actions";
import {
  setPreferredTranscriptionApiKeyId,
  setPreferredTranscriptionDevice,
  setPreferredTranscriptionMode,
  setPreferredTranscriptionModelSize,
} from "../../actions/user.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useSystemCapabilities } from "../../hooks/system-capabilities.hooks";
import type { LocalSidecarDownloadSnapshot } from "../../sidecars";
import {
  isLocalTranscriptionModelDownloadInProgress,
  isLocalTranscriptionModelDownloadPaused,
  isLocalTranscriptionModelSelectable,
} from "../../state/settings.state";
import { useAppStore } from "../../store";
import {
  cssTransition,
  duration,
  easeOutQuint,
  reducedMotionQuery,
} from "../../styles/motion";
import { highlight, ink, surfaceAlpha, surfaces } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { CPU_DEVICE_VALUE, type TranscriptionMode } from "../../types/ai.types";
import { trackButtonClick } from "../../utils/analytics.utils";
import { apiKeyNeedsReentry, isApiKeyUsable } from "../../utils/api-key.utils";
import { isMacOS } from "../../utils/env.utils";
import { formatSize } from "../../utils/format.utils";
import {
  LOCAL_MODEL_OPTIONS,
  type LocalModelOption,
  type LocalWhisperModel,
  normalizeLocalWhisperModel,
} from "../../utils/local-transcription.utils";
import {
  formatCapabilitySummary,
  getModelFit,
  getRecommendedModel,
  type ModelFit,
} from "../../utils/model-recommendation.utils";
import {
  disclosureIsVisible,
  getTranscriptionAudioDisclosure,
} from "../../utils/transcription-privacy.utils";
import {
  getEffectiveAgentMode,
  getEffectivePostProcessingMode,
  getEffectiveTranscriptionMode,
  TRANSCRIPTION_CAPABLE_PROVIDERS,
} from "../../utils/user.utils";
import { ProviderLogo } from "../common/provider-logos/ProviderLogo";
import { ApiKeyList } from "../settings/ApiKeyList";
import { AudioTransmissionDisclosure } from "../settings/AudioTransmissionDisclosure";
import { getProviderDisplayName } from "../settings/api-key-provider-config";
import {
  BackButton,
  DualPaneLayout,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";

type ModelSpec = {
  size: string;
  speed: number;
  accuracy: number;
};

const MODEL_SPECS: Record<LocalWhisperModel, ModelSpec> = {
  tiny: { size: "77 MB", speed: 6, accuracy: 2 },
  base: { size: "148 MB", speed: 5, accuracy: 3 },
  "sense-voice": { size: "226 MB", speed: 6, accuracy: 4 },
  small: { size: "488 MB", speed: 4, accuracy: 4 },
  "parakeet-ctc-0.6b": { size: "613 MB", speed: 6, accuracy: 5 },
  "parakeet-tdt-0.6b": { size: "670 MB", speed: 5, accuracy: 5 },
  "canary-1b": { size: "1.03 GB", speed: 4, accuracy: 5 },
  medium: { size: "1.53 GB", speed: 3, accuracy: 5 },
  turbo: { size: "1.6 GB", speed: 4, accuracy: 6 },
  large: { size: "3.1 GB", speed: 2, accuracy: 6 },
};

const stripTrailingSize = (label: string): string =>
  label.replace(/\s*\([^)]*(?:MB|GB)\)\s*$/i, "");

const getDownloadPercent = (
  progress: number | null | undefined,
): number | null => {
  if (progress == null) return null;
  return Math.round(Math.max(0, Math.min(1, progress)) * 100);
};

const formatDownloadMeta = (
  snapshot: LocalSidecarDownloadSnapshot | undefined,
  intl: IntlShape,
): string | null => {
  if (!snapshot) return null;
  const percent = getDownloadPercent(snapshot.progress);
  const parts: string[] = [];
  if (percent != null) parts.push(`${percent}%`);
  if (snapshot.totalBytes != null && snapshot.totalBytes > 0) {
    parts.push(
      intl.formatMessage(
        { defaultMessage: "{downloaded} of {total}" },
        {
          downloaded: formatSize(snapshot.bytesDownloaded),
          total: formatSize(snapshot.totalBytes),
        },
      ),
    );
  } else if (snapshot.bytesDownloaded > 0) {
    parts.push(formatSize(snapshot.bytesDownloaded));
  }
  return parts.length > 0 ? parts.join(" · ") : null;
};

const getModelRowTag = (
  isRecommended: boolean,
  fit: ModelFit | null,
  intl: IntlShape,
): { label: string; tone: "neutral" | "caution" } | null => {
  if (isRecommended) {
    return {
      label: intl.formatMessage({ defaultMessage: "Recommended" }),
      tone: "neutral",
    };
  }
  if (fit?.level === "caution") {
    return {
      label: intl.formatMessage({ defaultMessage: "May be slow" }),
      tone: "caution",
    };
  }
  if (fit?.level === "discouraged") {
    return {
      label: intl.formatMessage({ defaultMessage: "Heavy for device" }),
      tone: "caution",
    };
  }
  return null;
};

const SpecPips = ({
  label,
  value,
  isDark,
}: {
  label: string;
  value: number;
  isDark: boolean;
}) => {
  const filledColor = isDark ? highlight(0.72) : ink(0.68);
  const emptyColor = isDark ? highlight(0.14) : ink(0.12);
  return (
    <Stack
      direction="row"
      spacing={0.75}
      sx={{ alignItems: "center" }}
      title={`${label}: ${value} of 6`}
    >
      <Typography
        variant="caption"
        sx={{
          fontSize: "0.68rem",
          color: "text.secondary",
          lineHeight: 1,
        }}
      >
        {label}
      </Typography>
      <Stack direction="row" spacing={0.25} aria-hidden="true">
        {[1, 2, 3, 4, 5, 6].map((pip) => (
          <Box
            key={pip}
            sx={{
              width: 3,
              height: 8,
              borderRadius: RADIUS_PILL,
              bgcolor: pip <= value ? filledColor : emptyColor,
            }}
          />
        ))}
      </Stack>
    </Stack>
  );
};

const buildDataFlowNodes = (
  isLocal: boolean,
  disclosure: ReturnType<typeof getTranscriptionAudioDisclosure>,
) => {
  const middleNode = isLocal
    ? {
        key: "engine",
        icon: <Cpu size={16} strokeWidth={1.75} />,
        title: <FormattedMessage defaultMessage="On-device model" />,
        detail: (
          <FormattedMessage defaultMessage="Audio never leaves this computer" />
        ),
      }
    : {
        key: "engine",
        icon: disclosure.provider ? (
          <ProviderLogo provider={disclosure.provider} size={16} />
        ) : (
          <Cloud size={16} strokeWidth={1.75} />
        ),
        title: disclosure.providerName ?? (
          <FormattedMessage defaultMessage="Selected provider" />
        ),
        detail:
          disclosure.kind === "live-streaming" ? (
            <FormattedMessage defaultMessage="Streams audio live" />
          ) : (
            <FormattedMessage defaultMessage="Uploads audio in chunks" />
          ),
      };

  return [
    {
      key: "mic",
      icon: <Mic size={16} strokeWidth={1.75} />,
      title: <FormattedMessage defaultMessage="Microphone" />,
      detail: <FormattedMessage defaultMessage="Captures speech" />,
    },
    middleNode,
    {
      key: "text",
      icon: <Type size={16} strokeWidth={1.75} />,
      title: <FormattedMessage defaultMessage="Cursor in any app" />,
      detail: (
        <FormattedMessage defaultMessage="Inserted right where you type" />
      ),
    },
  ];
};

const resolveDataFlowNodeChrome = (
  isMiddle: boolean,
  isDark: boolean,
  isLocal: boolean,
) => ({
  cardBg: isMiddle
    ? isDark
      ? surfaceAlpha(surfaces.dark.level2, 0.92)
      : highlight(0.95)
    : isDark
      ? highlight(0.03)
      : ink(0.025),
  cardBorder: isMiddle
    ? isDark
      ? hairline.dark(0.14)
      : hairline.light(0.1)
    : isDark
      ? hairline.dark(0.07)
      : hairline.light(0.06),
  iconBg: isDark ? highlight(0.08) : ink(0.055),
  iconColor: isMiddle && isLocal ? "success.main" : "text.primary",
  connectorBg: isDark ? highlight(0.18) : ink(0.16),
});

const DataFlowNodeCard = ({
  node,
  index,
  total,
  isLocal,
  isDark,
  reducedMotion,
}: {
  node: ReturnType<typeof buildDataFlowNodes>[number];
  index: number;
  total: number;
  isLocal: boolean;
  isDark: boolean;
  reducedMotion: boolean;
}) => {
  const stepCode = `0${index + 1}`;
  const chrome = resolveDataFlowNodeChrome(index === 1, isDark, isLocal);

  return (
    <Box>
      <motion.div
        initial={reducedMotion ? false : { opacity: 0.72, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.2 }}
      >
        <Stack
          direction="row"
          spacing={1.5}
          sx={{
            alignItems: "center",
            px: 1.75,
            py: 1.5,
            borderRadius: RADIUS_CARD,
            bgcolor: chrome.cardBg,
            border: chrome.cardBorder,
          }}
        >
          <Box
            aria-hidden="true"
            sx={{
              width: 34,
              height: 34,
              borderRadius: RADIUS_CONTROL,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: chrome.iconBg,
              color: chrome.iconColor,
              flexShrink: 0,
            }}
          >
            {node.icon}
          </Box>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography
              variant="body2"
              sx={{
                fontWeight: 560,
                letterSpacing: "-0.01em",
                lineHeight: 1.25,
              }}
            >
              {node.title}
            </Typography>
            <Typography
              variant="caption"
              sx={{
                color: "text.secondary",
                display: "block",
                mt: 0.2,
                lineHeight: 1.35,
              }}
            >
              {node.detail}
            </Typography>
          </Box>
          <Typography
            variant="caption"
            aria-hidden="true"
            sx={{
              fontFamily: "var(--font-data)",
              fontVariantNumeric: "tabular-nums",
              fontSize: "0.66rem",
              color: "text.secondary",
              opacity: 0.7,
            }}
          >
            {stepCode}
          </Typography>
        </Stack>
      </motion.div>
      {index < total - 1 && (
        <Box
          aria-hidden="true"
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            height: 18,
          }}
        >
          <Box
            sx={{
              width: "1px",
              height: "100%",
              bgcolor: chrome.connectorBg,
            }}
          />
        </Box>
      )}
    </Box>
  );
};

const DataFlowStage = () => {
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const effectiveMode = useAppStore(getEffectiveTranscriptionMode);
  const disclosure = useAppStore(getTranscriptionAudioDisclosure);
  const postProcessingMode = useAppStore(getEffectivePostProcessingMode);
  const agentMode = useAppStore(getEffectiveAgentMode);
  const hasExternalText = postProcessingMode === "api" || agentMode === "api";
  const isLocal = effectiveMode === "local";
  const nodes = buildDataFlowNodes(isLocal, disclosure);

  return (
    <Stack spacing={2.25} sx={{ width: "100%", maxWidth: 360 }}>
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", justifyContent: "space-between" }}
      >
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            fontFamily: "var(--font-data)",
            fontSize: "0.7rem",
            letterSpacing: "0.02em",
            textTransform: "uppercase",
          }}
        >
          <FormattedMessage defaultMessage="Audio path" />
        </Typography>
        <Stack
          direction="row"
          spacing={0.6}
          sx={{
            alignItems: "center",
            px: 1,
            py: 0.35,
            borderRadius: RADIUS_PILL,
            bgcolor: isDark ? highlight(0.06) : ink(0.05),
            border: isDark ? hairline.dark(0.09) : hairline.light(0.07),
            color: isLocal ? "success.main" : "text.secondary",
          }}
        >
          {isLocal ? (
            <Lock size={11} strokeWidth={2.1} aria-hidden="true" />
          ) : (
            <Cloud size={11} strokeWidth={1.9} aria-hidden="true" />
          )}
          <Typography
            variant="caption"
            sx={{ fontSize: "0.7rem", fontWeight: 560, lineHeight: 1 }}
          >
            {isLocal ? (
              <FormattedMessage defaultMessage="On device" />
            ) : (
              <FormattedMessage defaultMessage="Cloud API" />
            )}
          </Typography>
        </Stack>
      </Stack>

      <Stack spacing={0}>
        {nodes.map((node, index) => (
          <DataFlowNodeCard
            key={node.key}
            node={node}
            index={index}
            total={nodes.length}
            isLocal={isLocal}
            isDark={isDark}
            reducedMotion={reducedMotion}
          />
        ))}
      </Stack>

      {hasExternalText && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            pt: 1.5,
            borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.07),
            lineHeight: 1.5,
          }}
        >
          <FormattedMessage defaultMessage="AI post-processing or Assistant Mode sends transcript text to its configured provider." />
        </Typography>
      )}
    </Stack>
  );
};

const DownloadProgressControls = ({
  model,
  paused,
  intl,
}: {
  model: LocalWhisperModel;
  paused: boolean;
  intl: ReturnType<typeof useIntl>;
}) => (
  <>
    <IconButton
      size="small"
      aria-label={
        paused
          ? intl.formatMessage({ defaultMessage: "Resume download" })
          : intl.formatMessage({ defaultMessage: "Pause download" })
      }
      onClick={() =>
        void (paused
          ? resumeLocalTranscriptionModelDownload(model)
          : pauseLocalTranscriptionModelDownload(model))
      }
    >
      {paused ? (
        <Play size={14} strokeWidth={1.9} />
      ) : (
        <Pause size={14} strokeWidth={1.9} />
      )}
    </IconButton>
    <IconButton
      size="small"
      aria-label={intl.formatMessage({ defaultMessage: "Cancel download" })}
      onClick={() => void cancelLocalTranscriptionModelDownload(model)}
    >
      <X size={14} strokeWidth={1.9} />
    </IconButton>
  </>
);

const InstalledModelControls = ({
  model,
  cleanName,
  isActive,
  deleting,
  intl,
  onSelect,
  onDelete,
}: {
  model: LocalWhisperModel;
  cleanName: string;
  isActive: boolean;
  deleting: boolean;
  intl: ReturnType<typeof useIntl>;
  onSelect: (model: LocalWhisperModel) => void;
  onDelete: (model: LocalWhisperModel) => void;
}) => (
  <>
    <Button
      size="small"
      variant={isActive ? "contained" : "outlined"}
      onClick={() => onSelect(model)}
      startIcon={isActive ? <Check size={13} strokeWidth={2.2} /> : null}
      sx={{ borderRadius: RADIUS_CONTROL, minWidth: 70, py: 0.35 }}
    >
      {isActive ? (
        <FormattedMessage defaultMessage="Active" />
      ) : (
        <FormattedMessage defaultMessage="Use" />
      )}
    </Button>
    <IconButton
      size="small"
      disabled={deleting}
      aria-label={intl.formatMessage(
        { defaultMessage: "Delete {model}" },
        { model: cleanName },
      )}
      onClick={() => onDelete(model)}
    >
      {deleting ? (
        <CircularProgress size={14} />
      ) : (
        <Trash2 size={14} strokeWidth={1.85} />
      )}
    </IconButton>
  </>
);

const ModelRowActions = (props: {
  model: LocalWhisperModel;
  cleanName: string;
  selectable: boolean;
  isActive: boolean;
  deleting: boolean;
  downloading: boolean;
  paused: boolean;
  validationError: string | null;
  isDark: boolean;
  intl: ReturnType<typeof useIntl>;
  onSelect: (model: LocalWhisperModel) => void;
  onDelete: (model: LocalWhisperModel) => void;
  onDownload: (model: LocalWhisperModel) => void;
}) => {
  if (props.downloading || props.paused) {
    return (
      <DownloadProgressControls
        model={props.model}
        paused={props.paused}
        intl={props.intl}
      />
    );
  }
  if (props.selectable) {
    return (
      <InstalledModelControls
        model={props.model}
        cleanName={props.cleanName}
        isActive={props.isActive}
        deleting={props.deleting}
        intl={props.intl}
        onSelect={props.onSelect}
        onDelete={props.onDelete}
      />
    );
  }
  const hasErr = Boolean(props.validationError);
  const label = hasErr
    ? props.intl.formatMessage(
        { defaultMessage: "Retry downloading {model}" },
        { model: props.cleanName },
      )
    : props.intl.formatMessage(
        { defaultMessage: "Download {model}" },
        { model: props.cleanName },
      );
  return (
    <IconButton
      size="small"
      aria-label={label}
      onClick={() => props.onDownload(props.model)}
      sx={{
        width: 32,
        height: 32,
        border: props.isDark ? hairline.dark(0.14) : hairline.light(0.14),
        color: "text.primary",
        transition: cssTransition("background-color", duration.fast),
        "&:hover": { bgcolor: props.isDark ? highlight(0.1) : ink(0.06) },
      }}
    >
      {hasErr ? (
        <RefreshCw size={14} strokeWidth={1.9} />
      ) : (
        <ArrowDownToLine size={14} strokeWidth={1.9} />
      )}
    </IconButton>
  );
};

const DownloadProgressRow = ({
  paused,
  progressPercent,
  progressText,
  intl,
}: {
  paused: boolean;
  progressPercent: number | null;
  progressText: string | null;
  intl: ReturnType<typeof useIntl>;
}) => (
  <Stack spacing={0.5}>
    <LinearProgress
      color={paused ? "warning" : "primary"}
      variant={progressPercent != null ? "determinate" : "indeterminate"}
      value={progressPercent ?? undefined}
      sx={{ borderRadius: RADIUS_PILL, height: 3 }}
    />
    {progressText && (
      <Typography
        variant="caption"
        sx={{
          color: paused ? "warning.main" : "text.secondary",
          fontFamily: "var(--font-data)",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {paused
          ? `${intl.formatMessage({ defaultMessage: "Paused" })} · ${progressText}`
          : progressText}
      </Typography>
    )}
  </Stack>
);

const ModelTagBadge = ({
  tag,
  isDark,
}: {
  tag: { label: string; tone: "neutral" | "caution" };
  isDark: boolean;
}) => {
  const isCaution = tag.tone === "caution";
  const defaultBg = isDark ? highlight(0.1) : ink(0.06);
  return (
    <Typography
      variant="caption"
      sx={{
        px: 0.9,
        py: 0.15,
        borderRadius: RADIUS_PILL,
        fontSize: "0.68rem",
        fontWeight: 560,
        bgcolor: isCaution ? "action.hover" : defaultBg,
        color: isCaution ? "warning.main" : "text.primary",
      }}
    >
      {tag.label}
    </Typography>
  );
};

const ModelRowInfo = ({
  option,
  cleanName,
  rowTag,
  spec,
  validationError,
  showValidationError,
  isDark,
  intl,
}: {
  option: LocalModelOption;
  cleanName: string;
  rowTag: { label: string; tone: "neutral" | "caution" } | null;
  spec: { size: string; speed: number; accuracy: number };
  validationError: string | null | undefined;
  showValidationError: boolean;
  isDark: boolean;
  intl: ReturnType<typeof useIntl>;
}) => (
  <Box sx={{ minWidth: 0, flex: 1 }}>
    <Stack
      direction="row"
      spacing={1}
      useFlexGap
      sx={{ alignItems: "center", flexWrap: "wrap" }}
    >
      <Typography
        variant="body2"
        sx={{ fontWeight: 560, letterSpacing: "-0.01em" }}
      >
        {cleanName}
      </Typography>
      {rowTag && <ModelTagBadge tag={rowTag} isDark={isDark} />}
    </Stack>
    <Typography
      variant="caption"
      sx={{
        color: "text.secondary",
        display: "block",
        mt: 0.25,
        lineHeight: 1.4,
      }}
    >
      {intl.formatMessage(option.helper)}
    </Typography>
    <Stack
      direction="row"
      spacing={2}
      useFlexGap
      sx={{ alignItems: "center", flexWrap: "wrap", mt: 0.85 }}
    >
      <SpecPips
        label={intl.formatMessage({ defaultMessage: "Speed" })}
        value={spec.speed}
        isDark={isDark}
      />
      <SpecPips
        label={intl.formatMessage({ defaultMessage: "Accuracy" })}
        value={spec.accuracy}
        isDark={isDark}
      />
    </Stack>
    {showValidationError && (
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: "center", mt: 0.6, color: "error.main" }}
      >
        <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />
        <Typography variant="caption" color="error">
          {validationError}
        </Typography>
      </Stack>
    )}
  </Box>
);

const deriveModelRowState = (
  option: LocalModelOption,
  isRecommended: boolean,
  transcription: ReturnType<
    typeof useAppStore.getState
  >["settings"]["aiTranscription"],
  capabilities: ReturnType<typeof useSystemCapabilities>["capabilities"],
  intl: ReturnType<typeof useIntl>,
) => {
  const localManagement = transcription.localModelManagement;
  const model = option.value;
  const snapshot = localManagement.modelDownloads[model];
  const downloading = isLocalTranscriptionModelDownloadInProgress(snapshot);
  const paused = isLocalTranscriptionModelDownloadPaused(snapshot);
  const selectable = isLocalTranscriptionModelSelectable(transcription, model);
  const fit = capabilities ? getModelFit(capabilities, model) : null;
  const validationError =
    localManagement.modelStatuses[model]?.validationError || null;
  const inFlight = downloading || paused;
  return {
    model,
    snapshot,
    downloading,
    paused,
    selectable,
    deleting: Boolean(localManagement.modelDeletes[model]),
    rowTag: getModelRowTag(isRecommended, fit, intl),
    spec: MODEL_SPECS[model],
    validationError,
    cleanName: stripTrailingSize(intl.formatMessage(option.label)),
    inFlight,
    showValidationError: Boolean(validationError) && !inFlight && !selectable,
  };
};

const LocalModelRow = (props: {
  option: LocalModelOption;
  isRecommended: boolean;
  hasTopBorder: boolean;
  transcription: ReturnType<
    typeof useAppStore.getState
  >["settings"]["aiTranscription"];
  selectedModel: LocalWhisperModel;
  capabilities: ReturnType<typeof useSystemCapabilities>["capabilities"];
  isDark: boolean;
  intl: ReturnType<typeof useIntl>;
  onSelect: (model: LocalWhisperModel) => void;
  onDelete: (model: LocalWhisperModel) => void;
  onDownload: (model: LocalWhisperModel) => void;
}) => {
  const row = deriveModelRowState(
    props.option,
    props.isRecommended,
    props.transcription,
    props.capabilities,
    props.intl,
  );
  const topLine = props.isDark ? hairline.dark(0.07) : hairline.light(0.07);

  return (
    <Box sx={{ py: 1.75, borderTop: props.hasTopBorder ? topLine : "none" }}>
      <Stack spacing={1}>
        <Stack
          direction="row"
          spacing={2}
          sx={{ alignItems: "flex-start", justifyContent: "space-between" }}
        >
          <ModelRowInfo
            option={props.option}
            cleanName={row.cleanName}
            rowTag={row.rowTag}
            spec={row.spec}
            validationError={row.validationError}
            showValidationError={row.showValidationError}
            isDark={props.isDark}
            intl={props.intl}
          />
          <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: "center", flexShrink: 0, pt: 0.25 }}
          >
            <Typography
              variant="caption"
              sx={{
                color: "text.secondary",
                fontFamily: "var(--font-data)",
                fontVariantNumeric: "tabular-nums",
                fontSize: "0.75rem",
                whiteSpace: "nowrap",
              }}
            >
              {row.spec.size}
            </Typography>
            <ModelRowActions
              model={row.model}
              cleanName={row.cleanName}
              selectable={row.selectable}
              isActive={props.selectedModel === row.model && row.selectable}
              deleting={row.deleting}
              downloading={row.downloading}
              paused={row.paused}
              validationError={row.validationError}
              isDark={props.isDark}
              intl={props.intl}
              onSelect={props.onSelect}
              onDelete={props.onDelete}
              onDownload={props.onDownload}
            />
          </Stack>
        </Stack>
        {row.inFlight && (
          <DownloadProgressRow
            paused={row.paused}
            progressPercent={getDownloadPercent(row.snapshot?.progress)}
            progressText={formatDownloadMeta(row.snapshot, props.intl)}
            intl={props.intl}
          />
        )}
      </Stack>
    </Box>
  );
};

const MODE_TABS: Array<{
  mode: TranscriptionMode;
  icon: typeof Cpu;
  label: React.ReactNode;
}> = [
  {
    mode: "local",
    icon: Cpu,
    label: <FormattedMessage defaultMessage="On your device" />,
  },
  {
    mode: "api",
    icon: Cloud,
    label: <FormattedMessage defaultMessage="Your own API key" />,
  },
];

const ModeToggleGroup = ({
  effectiveMode,
  isDark,
  intl,
  onModeChange,
  modeRadioRefs,
}: {
  effectiveMode: TranscriptionMode;
  isDark: boolean;
  intl: ReturnType<typeof useIntl>;
  onModeChange: (nextMode: TranscriptionMode) => void;
  modeRadioRefs: React.RefObject<Array<HTMLButtonElement | null>>;
}) => (
  <Box
    role="radiogroup"
    aria-label={intl.formatMessage({ defaultMessage: "Processing mode" })}
    sx={{
      display: "grid",
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
      p: 0.5,
      borderRadius: RADIUS_PILL,
      bgcolor: isDark ? highlight(0.06) : ink(0.05),
      border: isDark ? hairline.dark(0.08) : hairline.light(0.06),
      width: "100%",
      maxWidth: 380,
    }}
  >
    {MODE_TABS.map(({ mode, icon: Icon, label }, index) => {
      const selected = effectiveMode === mode;
      const activeBg = isDark ? highlight(0.14) : highlight(0.98);
      const activeShadow = isDark
        ? `0 1px 3px ${ink(0.5)}, inset 0 1px 0 ${highlight(0.12)}`
        : `0 1px 4px ${ink(0.1)}, 0 0 0 0.5px ${ink(0.06)}`;
      const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
        const isNext = event.key === "ArrowRight" || event.key === "ArrowDown";
        const isPrev = event.key === "ArrowLeft" || event.key === "ArrowUp";
        if (!isNext && !isPrev) return;
        event.preventDefault();
        const delta = isNext ? 1 : -1;
        const nextIndex = (index + delta + MODE_TABS.length) % MODE_TABS.length;
        onModeChange(MODE_TABS[nextIndex].mode);
        modeRadioRefs.current[nextIndex]?.focus();
      };
      return (
        <ButtonBase
          key={mode}
          ref={(el: HTMLButtonElement | null) => {
            modeRadioRefs.current[index] = el;
          }}
          role="radio"
          aria-checked={selected}
          tabIndex={selected ? 0 : -1}
          onClick={() => onModeChange(mode)}
          onKeyDown={handleKeyDown}
          sx={{
            borderRadius: RADIUS_PILL,
            py: 0.85,
            px: 1.75,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 0.75,
            fontSize: "0.82rem",
            fontWeight: selected ? 580 : 480,
            color: selected ? "text.primary" : "text.secondary",
            bgcolor: selected ? activeBg : "transparent",
            boxShadow: selected ? activeShadow : "none",
            whiteSpace: "nowrap",
            transition: cssTransition(
              "background-color",
              duration.fast,
              easeOutQuint,
            ),
          }}
        >
          <Icon size={14} strokeWidth={1.85} aria-hidden="true" />
          <span>{label}</span>
        </ButtonBase>
      );
    })}
  </Box>
);

const LocalCapabilityHeader = ({
  loading,
  summary,
}: {
  loading: boolean;
  summary: string | null;
}) => (
  <Stack
    direction="row"
    spacing={1}
    sx={{
      alignItems: "center",
      justifyContent: "space-between",
      flexWrap: "wrap",
      pb: 0.25,
    }}
  >
    <Stack
      direction="row"
      spacing={0.75}
      sx={{ alignItems: "center", color: "text.secondary" }}
    >
      <ShieldCheck size={14} strokeWidth={1.85} aria-hidden="true" />
      <Typography variant="caption">
        <FormattedMessage defaultMessage="Audio stays on this device." />
      </Typography>
    </Stack>
    {loading ? (
      <CircularProgress size={12} aria-hidden="true" />
    ) : (
      summary && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            fontFamily: "var(--font-data)",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {summary}
        </Typography>
      )
    )}
  </Stack>
);

const LocalDeviceSelect = ({
  devices,
  value,
  intl,
  onChange,
}: {
  devices: Array<{ id: string; name: string; mode: string }>;
  value: string;
  intl: ReturnType<typeof useIntl>;
  onChange: (deviceId: string) => void;
}) => (
  <FormControl fullWidth size="small" sx={{ pt: 0.5 }}>
    <InputLabel id="onboarding-device-label">
      <FormattedMessage defaultMessage="Processing device" />
    </InputLabel>
    <Select
      labelId="onboarding-device-label"
      label={<FormattedMessage defaultMessage="Processing device" />}
      value={value}
      onChange={(event) => onChange(String(event.target.value))}
      sx={{ borderRadius: RADIUS_INPUT }}
    >
      {devices.map((device) => (
        <MenuItem key={device.id} value={device.id}>
          {device.name} (
          {device.mode === "gpu"
            ? intl.formatMessage({ defaultMessage: "GPU" })
            : intl.formatMessage({ defaultMessage: "CPU" })}
          )
        </MenuItem>
      ))}
    </Select>
  </FormControl>
);

const LocalStatusNotices = ({
  isChecking,
  error,
}: {
  isChecking: boolean;
  error: string | null | undefined;
}) => (
  <>
    {isChecking && (
      <Stack
        direction="row"
        spacing={1}
        role="status"
        aria-busy="true"
        sx={{ alignItems: "center", py: 1, color: "text.secondary" }}
      >
        <CircularProgress size={13} aria-hidden="true" />
        <Typography variant="caption">
          <FormattedMessage defaultMessage="Checking downloaded models..." />
        </Typography>
      </Stack>
    )}
    {error && (
      <Alert
        severity="error"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
        action={
          <Button
            color="inherit"
            size="small"
            onClick={() => void refreshLocalTranscriptionModelStatuses()}
          >
            <FormattedMessage defaultMessage="Retry" />
          </Button>
        }
      >
        {error}
      </Alert>
    )}
  </>
);

const ToggleModelsButton = ({
  showAllModels,
  onToggle,
}: {
  showAllModels: boolean;
  onToggle: () => void;
}) => (
  <Button
    size="small"
    variant="text"
    onClick={onToggle}
    endIcon={
      showAllModels ? (
        <ChevronUp size={15} strokeWidth={1.85} />
      ) : (
        <ChevronDown size={15} strokeWidth={1.85} />
      )
    }
    sx={{
      alignSelf: "flex-start",
      color: "text.secondary",
      ml: -0.75,
      px: 0.75,
    }}
  >
    {showAllModels ? (
      <FormattedMessage defaultMessage="Hide other models" />
    ) : (
      <FormattedMessage defaultMessage="Show all local models" />
    )}
  </Button>
);

const LocalModelsSection = (props: {
  transcription: ReturnType<
    typeof useAppStore.getState
  >["settings"]["aiTranscription"];
  selectedModel: LocalWhisperModel;
  recommendedOption: LocalModelOption;
  recommendedModel: LocalWhisperModel | null;
  otherModels: LocalModelOption[];
  capabilities: ReturnType<typeof useSystemCapabilities>["capabilities"];
  capabilitiesLoading: boolean;
  capabilitySummary: string | null;
  hasAnyDownloadedModel: boolean;
  showAllModels: boolean;
  onToggleShowAll: () => void;
  isDark: boolean;
  intl: ReturnType<typeof useIntl>;
  onSelect: (model: LocalWhisperModel) => void;
  onDelete: (model: LocalWhisperModel) => void;
  onDownload: (model: LocalWhisperModel) => void;
  onDeviceChange: (deviceId: string) => void;
}) => {
  const local = props.transcription.localModelManagement;
  const isChecking = !local.modelStatusesLoaded && local.modelStatusesLoading;
  const showNoneHint =
    !props.hasAnyDownloadedModel &&
    !local.modelStatusesLoading &&
    !local.modelStatusesError;
  const border = props.isDark ? hairline.dark(0.08) : hairline.light(0.08);

  return (
    <Stack spacing={1.5}>
      <LocalCapabilityHeader
        loading={props.capabilitiesLoading}
        summary={props.capabilitySummary}
      />
      <LocalStatusNotices
        isChecking={isChecking}
        error={local.modelStatusesError}
      />
      <Box sx={{ borderTop: border, borderBottom: border }}>
        <LocalModelRow
          option={props.recommendedOption}
          isRecommended={Boolean(props.recommendedModel)}
          hasTopBorder={false}
          transcription={props.transcription}
          selectedModel={props.selectedModel}
          capabilities={props.capabilities}
          isDark={props.isDark}
          intl={props.intl}
          onSelect={props.onSelect}
          onDelete={props.onDelete}
          onDownload={props.onDownload}
        />
        <Collapse in={props.showAllModels} unmountOnExit>
          {props.otherModels.map((o) => (
            <LocalModelRow
              key={o.value}
              option={o}
              isRecommended={false}
              hasTopBorder
              transcription={props.transcription}
              selectedModel={props.selectedModel}
              capabilities={props.capabilities}
              isDark={props.isDark}
              intl={props.intl}
              onSelect={props.onSelect}
              onDelete={props.onDelete}
              onDownload={props.onDownload}
            />
          ))}
        </Collapse>
      </Box>
      {showNoneHint && (
        <Typography
          variant="caption"
          sx={{ color: "text.secondary", lineHeight: 1.5 }}
        >
          <FormattedMessage defaultMessage="No local model is downloaded yet. Nothing will download in the background; start a download above or set one up later in Settings." />
        </Typography>
      )}
      {props.transcription.availableDevices.length > 1 && (
        <LocalDeviceSelect
          devices={props.transcription.availableDevices}
          value={props.transcription.device || CPU_DEVICE_VALUE}
          intl={props.intl}
          onChange={props.onDeviceChange}
        />
      )}
      <ToggleModelsButton
        showAllModels={props.showAllModels}
        onToggle={props.onToggleShowAll}
      />
    </Stack>
  );
};

const ApiProvidersSection = ({
  usableCount,
  attentionKeys,
  selectedApiKeyId,
  disclosure,
  isDark,
  onApiKeyChange,
  onOpenQuickSetup,
}: {
  usableCount: number;
  attentionKeys: Array<{
    provider: Parameters<typeof getProviderDisplayName>[0];
  }>;
  selectedApiKeyId: string | null;
  disclosure: ReturnType<typeof getTranscriptionAudioDisclosure>;
  isDark: boolean;
  onApiKeyChange: (id: string | null) => void;
  onOpenQuickSetup: () => void;
}) => (
  <Stack spacing={2}>
    {usableCount > 0 && (
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <Check size={15} strokeWidth={2.2} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 540 }}>
          <FormattedMessage
            defaultMessage="Detected {count, plural, one {# saved API key} other {# saved API keys}}. Select one below to reuse it."
            values={{ count: usableCount }}
          />
        </Typography>
      </Stack>
    )}

    {attentionKeys.length > 0 && (
      <Alert
        severity="warning"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
      >
        <FormattedMessage
          defaultMessage="{count, plural, one {# saved key needs to be re-entered before use: {names}.} other {# saved keys need to be re-entered before use: {names}.}}"
          values={{
            count: attentionKeys.length,
            names: attentionKeys
              .map((key) =>
                getProviderDisplayName(key.provider, "transcription"),
              )
              .join(", "),
          }}
        />
      </Alert>
    )}

    <Stack
      direction="row"
      spacing={1}
      sx={{
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
      }}
    >
      <Typography variant="body2" sx={{ fontWeight: 560 }}>
        <FormattedMessage defaultMessage="Transcription providers" />
      </Typography>
      <Button
        size="small"
        variant="text"
        startIcon={<KeyRound size={14} strokeWidth={1.85} />}
        endIcon={<ArrowRight size={14} strokeWidth={1.85} />}
        onClick={onOpenQuickSetup}
        sx={{ ml: -0.75, px: 0.75, color: "text.secondary" }}
      >
        <FormattedMessage defaultMessage="Quick Deepgram / Groq setup" />
      </Button>
    </Stack>

    <ApiKeyList
      selectedApiKeyId={selectedApiKeyId}
      onChange={onApiKeyChange}
      context="transcription"
      compactCards
    />

    {disclosureIsVisible(disclosure) && (
      <Box
        sx={{
          pt: 1.5,
          borderTop: isDark ? hairline.dark(0.08) : hairline.light(0.08),
        }}
      >
        <AudioTransmissionDisclosure />
      </Box>
    )}
  </Stack>
);

const useTranscriptionSyncEffects = (
  effectiveMode: TranscriptionMode,
  apiKeysStatus: string,
  transcription: ReturnType<
    typeof useAppStore.getState
  >["settings"]["aiTranscription"],
  selectedModel: LocalWhisperModel,
) => {
  const statusesLoaded = transcription.localModelManagement.modelStatusesLoaded;
  useEffect(() => {
    if (effectiveMode === "api" && apiKeysStatus === "idle") {
      void loadApiKeys();
    }
  }, [effectiveMode, apiKeysStatus]);
  useEffect(() => {
    if (effectiveMode !== "local") return;
    void refreshLocalTranscriptionDevices();
    void refreshLocalTranscriptionModelStatuses();
  }, [effectiveMode]);
  useEffect(() => {
    if (effectiveMode !== "local" || !statusesLoaded) return;
    if (isLocalTranscriptionModelSelectable(transcription, selectedModel)) {
      return;
    }
    void selectValidLocalTranscriptionFallbackModel().catch((error) => {
      console.error("Local transcription model fallback failed", error);
    });
  }, [effectiveMode, statusesLoaded, selectedModel, transcription]);
};

const useLocalModelActions = (
  transcription: ReturnType<
    typeof useAppStore.getState
  >["settings"]["aiTranscription"],
  intl: ReturnType<typeof useIntl>,
) => {
  const localManagement = transcription.localModelManagement;
  const handleSelectModel = useCallback(
    (model: LocalWhisperModel) => {
      if (!isLocalTranscriptionModelSelectable(transcription, model)) {
        showErrorSnackbar(
          intl.formatMessage({
            defaultMessage: "Download this model before selecting it.",
          }),
        );
        return;
      }
      void setPreferredTranscriptionModelSize(model).catch(() => {});
    },
    [intl, transcription],
  );
  const handleDownloadModel = useCallback(
    (model: LocalWhisperModel) => {
      if (
        isLocalTranscriptionModelDownloadInProgress(
          localManagement.modelDownloads[model],
        )
      ) {
        return;
      }
      void downloadLocalTranscriptionModel(model);
    },
    [localManagement.modelDownloads],
  );
  const handleDeleteModel = useCallback(
    (model: LocalWhisperModel) => {
      if (localManagement.modelDeletes[model]) return;
      void (async () => {
        const statuses = await deleteLocalTranscriptionModel(model);
        const activeModel = normalizeLocalWhisperModel(
          useAppStore.getState().settings.aiTranscription.modelSize,
        );
        if (activeModel === model && statuses) {
          await selectValidLocalTranscriptionFallbackModel();
        }
      })().catch((error) => {
        console.error("Local transcription model delete failed", error);
      });
    },
    [localManagement.modelDeletes],
  );
  return { handleSelectModel, handleDownloadModel, handleDeleteModel };
};

const useTranscriptionKeySummary = (
  apiKeyById: ReturnType<typeof useAppStore.getState>["apiKeyById"],
  selectedApiKeyId: string | null,
) => {
  const transcriptionKeys = useMemo(
    () =>
      Object.values(apiKeyById).filter((key) =>
        TRANSCRIPTION_CAPABLE_PROVIDERS.has(key.provider),
      ),
    [apiKeyById],
  );
  const usableCount = useMemo(
    () => transcriptionKeys.filter(isApiKeyUsable).length,
    [transcriptionKeys],
  );
  const attentionKeys = useMemo(
    () => transcriptionKeys.filter(apiKeyNeedsReentry),
    [transcriptionKeys],
  );
  const selectedApiKeyUsable = selectedApiKeyId
    ? isApiKeyUsable(apiKeyById[selectedApiKeyId])
    : false;
  return { usableCount, attentionKeys, selectedApiKeyUsable };
};

const useRecommendedModelPartition = (
  recommendedModel: LocalWhisperModel | null,
  selectedModel: LocalWhisperModel,
) => {
  const recommendedOption = useMemo(
    () =>
      LOCAL_MODEL_OPTIONS.find(
        (o) => o.value === (recommendedModel ?? selectedModel),
      ) ?? LOCAL_MODEL_OPTIONS[0],
    [recommendedModel, selectedModel],
  );
  const otherModels = useMemo(
    () =>
      LOCAL_MODEL_OPTIONS.filter((o) => o.value !== recommendedOption.value),
    [recommendedOption.value],
  );
  return { recommendedOption, otherModels };
};

const useTranscriptionStoreState = () => ({
  transcription: useAppStore((state) => state.settings.aiTranscription),
  apiKeysStatus: useAppStore((state) => state.settings.apiKeysStatus),
  apiKeyById: useAppStore((state) => state.apiKeyById),
  effectiveMode: useAppStore(getEffectiveTranscriptionMode),
  disclosure: useAppStore(getTranscriptionAudioDisclosure),
  postProcessingMode: useAppStore(getEffectivePostProcessingMode),
  agentMode: useAppStore(getEffectiveAgentMode),
});

const useTranscriptionViewModel = () => {
  const intl = useIntl();
  const s = useTranscriptionStoreState();
  const { capabilities, loading: capabilitiesLoading } = useSystemCapabilities(
    s.effectiveMode === "local",
  );
  const selectedModel = normalizeLocalWhisperModel(s.transcription.modelSize);
  const recommendedModel = useMemo(
    () => (capabilities ? getRecommendedModel(capabilities) : null),
    [capabilities],
  );
  useTranscriptionSyncEffects(
    s.effectiveMode,
    s.apiKeysStatus,
    s.transcription,
    selectedModel,
  );
  const modelActions = useLocalModelActions(s.transcription, intl);
  const keySummary = useTranscriptionKeySummary(
    s.apiKeyById,
    s.transcription.selectedApiKeyId,
  );
  const partition = useRecommendedModelPartition(
    recommendedModel,
    selectedModel,
  );
  const hasAnyDownloadedModel = useMemo(
    () =>
      LOCAL_MODEL_OPTIONS.some((o) =>
        isLocalTranscriptionModelSelectable(s.transcription, o.value),
      ),
    [s.transcription],
  );

  return {
    intl,
    transcription: s.transcription,
    effectiveMode: s.effectiveMode,
    disclosure: s.disclosure,
    capabilities,
    capabilitiesLoading,
    selectedModel,
    recommendedModel,
    ...partition,
    modelActions,
    ...keySummary,
    hasAnyDownloadedModel,
    hasExternalText: s.postProcessingMode === "api" || s.agentMode === "api",
    needsKey: s.effectiveMode === "api" && !keySummary.selectedApiKeyUsable,
  };
};

export const ChooseTranscriptionForm = () => {
  const isDark = useIsDarkMode();
  const modeRadioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [showAllModels, setShowAllModels] = useState(false);
  const vm = useTranscriptionViewModel();

  const handleModeChange = useCallback((nextMode: TranscriptionMode) => {
    trackButtonClick("onboarding_transcription_mode", { mode: nextMode });
    void setPreferredTranscriptionMode(nextMode).catch(() => {});
  }, []);
  const handleContinue = () => {
    trackButtonClick("onboarding_transcription_continue", {
      mode: vm.effectiveMode,
    });
    if (vm.needsKey) {
      goToOnboardingPage("personalCredentials");
      return;
    }
    goToOnboardingPage(isMacOS() ? "micPerms" : "keybindings");
  };

  const continueLabel = vm.needsKey ? (
    <FormattedMessage defaultMessage="Connect API key" />
  ) : (
    <FormattedMessage defaultMessage="Continue" />
  );

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <OnboardingContinueButton
          onClick={handleContinue}
          label={continueLabel}
        />
      }
    >
      <Stack spacing={2.75}>
        <OnboardingFormHeader
          title={
            <FormattedMessage defaultMessage="Choose how speech is processed" />
          }
          subtitle={
            <FormattedMessage defaultMessage="Run a private model on this computer or bring your own API key." />
          }
        />
        <ModeToggleGroup
          effectiveMode={vm.effectiveMode}
          isDark={isDark}
          intl={vm.intl}
          onModeChange={handleModeChange}
          modeRadioRefs={modeRadioRefs}
        />
        {vm.effectiveMode === "local" ? (
          <LocalModelsSection
            transcription={vm.transcription}
            selectedModel={vm.selectedModel}
            recommendedOption={vm.recommendedOption}
            recommendedModel={vm.recommendedModel}
            otherModels={vm.otherModels}
            capabilities={vm.capabilities}
            capabilitiesLoading={vm.capabilitiesLoading}
            capabilitySummary={formatCapabilitySummary(vm.capabilities)}
            hasAnyDownloadedModel={vm.hasAnyDownloadedModel}
            showAllModels={showAllModels}
            onToggleShowAll={() => setShowAllModels((open) => !open)}
            isDark={isDark}
            intl={vm.intl}
            onSelect={vm.modelActions.handleSelectModel}
            onDelete={vm.modelActions.handleDeleteModel}
            onDownload={vm.modelActions.handleDownloadModel}
            onDeviceChange={(deviceId) =>
              void setPreferredTranscriptionDevice(deviceId).catch(() => {})
            }
          />
        ) : (
          <ApiProvidersSection
            usableCount={vm.usableCount}
            attentionKeys={vm.attentionKeys}
            selectedApiKeyId={vm.transcription.selectedApiKeyId}
            disclosure={vm.disclosure}
            isDark={isDark}
            onApiKeyChange={(id) =>
              void setPreferredTranscriptionApiKeyId(id).catch(() => {})
            }
            onOpenQuickSetup={() => {
              trackButtonClick("onboarding_open_quick_api_setup");
              goToOnboardingPage("personalCredentials");
            }}
          />
        )}
        {vm.hasExternalText && (
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Note: AI post-processing or Assistant Mode sends transcript text to its configured provider." />
          </Typography>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  return <DualPaneLayout left={form} right={<DataFlowStage />} />;
};
