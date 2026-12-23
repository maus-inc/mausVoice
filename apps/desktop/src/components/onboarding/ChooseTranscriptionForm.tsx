import {
  RADIUS_CARD,
  RADIUS_CONTROL,
  RADIUS_INPUT,
  RADIUS_PILL,
} from "../../styles/radii";
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Cpu,
  KeyRound,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Collapse,
  FormControl,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Skeleton,
  Stack,
  Typography,
  useTheme,
} from "@mui/material";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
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
  springSnappy,
} from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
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
import { ApiKeyList } from "../settings/ApiKeyList";
import { AudioTransmissionDisclosure } from "../settings/AudioTransmissionDisclosure";
import { useMediaQuery } from "@mui/material";
import {
  getProviderDisplayName,
  getProviderTransportScheme,
} from "../settings/api-key-provider-config";
import {
  BackButton,
  DualPaneLayout,
  OnboardingContinueButton,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";
import { ProcessingWireframe } from "./OnboardingWireframe";
import { getOnboardingStatusColors } from "./onboarding-styles";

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

const stripTrailingSize = (label: string): string => {
  const trimmedEnd = label.trimEnd();
  if (!trimmedEnd.endsWith(")")) {
    return label;
  }
  const openIndex = trimmedEnd.lastIndexOf("(");
  if (openIndex === -1) {
    return label;
  }
  const parenContent = trimmedEnd.slice(openIndex + 1, -1).toUpperCase();
  if (!parenContent.includes("MB") && !parenContent.includes("GB")) {
    return label;
  }
  return trimmedEnd.slice(0, openIndex).trimEnd();
};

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
  minWidth,
}: {
  label: string;
  value: number;
  isDark: boolean;
  minWidth?: number;
}) => {
  const intl = useIntl();
  const filledColor = isDark ? highlight(0.86) : ink(0.82);
  const emptyColor = isDark ? highlight(0.14) : ink(0.13);
  return (
    <Stack
      direction="row"
      spacing={0.85}
      sx={{ alignItems: "center", minWidth }}
      title={intl.formatMessage(
        { defaultMessage: "{label}: {value} of {max}" },
        { label, value, max: 6 },
      )}
    >
      <Typography
        variant="caption"
        sx={{
          fontFamily: "var(--font-data)",
          letterSpacing: "0.02em",
          color: "text.secondary",
          lineHeight: 1,
        }}
      >
        {label}
      </Typography>
      <Stack direction="row" spacing={0.35} aria-hidden="true">
        {[1, 2, 3, 4, 5, 6].map((pip) => (
          <Box
            key={pip}
            sx={{
              width: 3.5,
              height: 10,
              borderRadius: RADIUS_PILL,
              bgcolor: pip <= value ? filledColor : emptyColor,
              "@media (forced-colors: active)": {
                bgcolor: pip <= value ? "CanvasText" : "transparent",
                border:
                  pip <= value ? "1px solid CanvasText" : "1px solid GrayText",
              },
            }}
          />
        ))}
      </Stack>
    </Stack>
  );
};

const resolveModelTier = (
  model: LocalWhisperModel,
): "fast" | "balanced" | "accurate" => {
  const { speed, accuracy } = MODEL_SPECS[model];
  if (speed >= 5 && accuracy <= 3) return "fast";
  if (accuracy >= 6) return "accurate";
  return "balanced";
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
      sx={{
        ml: 0.5,
        "&:hover": { color: "error.main" },
      }}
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
      startIcon={isActive ? <Check size={13} strokeWidth={1.9} /> : null}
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
        <Skeleton variant="circular" width={14} height={14} />
      ) : (
        <Trash2 size={14} strokeWidth={1.9} />
      )}
    </IconButton>
  </>
);

const ModelDownloadButton = ({
  model,
  cleanName,
  hasErr,
  isDark,
  intl,
  onDownload,
}: {
  model: LocalWhisperModel;
  cleanName: string;
  hasErr: boolean;
  isDark: boolean;
  intl: ReturnType<typeof useIntl>;
  onDownload: (model: LocalWhisperModel) => void;
}) => {
  const label = hasErr
    ? intl.formatMessage(
        { defaultMessage: "Retry downloading {model}" },
        { model: cleanName },
      )
    : intl.formatMessage(
        { defaultMessage: "Download {model}" },
        { model: cleanName },
      );
  return (
    <Button
      size="small"
      variant="text"
      aria-label={label}
      onClick={() => onDownload(model)}
      startIcon={
        hasErr ? (
          <RefreshCw size={13} strokeWidth={1.9} />
        ) : (
          <ArrowDownToLine size={13} strokeWidth={1.9} />
        )
      }
      sx={{
        borderRadius: RADIUS_CONTROL,
        px: 1.35,
        py: 0.5,
        minWidth: 0,
        typography: "labelSmall",
        fontWeight: 560,
        whiteSpace: "nowrap",
        color: hasErr
          ? getOnboardingStatusColors(isDark).warningText
          : "text.primary",
        bgcolor: isDark ? highlight(0.1) : ink(0.065),
        border: isDark ? hairline.dark(0.12) : hairline.light(0.1),
        transition: cssTransition("background-color, transform", duration.fast),
        "&:hover": {
          bgcolor: isDark ? highlight(0.16) : ink(0.11),
        },
        "&:active": { transform: "scale(0.97)" },
      }}
    >
      {hasErr ? (
        <FormattedMessage defaultMessage="Retry" />
      ) : (
        <FormattedMessage defaultMessage="Download" />
      )}
    </Button>
  );
};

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
  return (
    <ModelDownloadButton
      model={props.model}
      cleanName={props.cleanName}
      hasErr={Boolean(props.validationError)}
      isDark={props.isDark}
      intl={props.intl}
      onDownload={props.onDownload}
    />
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
}) => {
  const statusColors = getOnboardingStatusColors(useIsDarkMode());
  return (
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
            color: paused ? statusColors.warningText : "text.secondary",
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
};

const ModelTagBadge = ({
  tag,
  isDark,
}: {
  tag: { label: string; tone: "neutral" | "caution" };
  isDark: boolean;
}) => {
  const isCaution = tag.tone === "caution";
  return (
    <Typography
      variant="caption"
      sx={{
        fontFamily: "var(--font-data)",
        fontSize: "0.7rem",
        fontWeight: 540,
        letterSpacing: "0.01em",
        whiteSpace: "nowrap",
        color: isCaution
          ? getOnboardingStatusColors(isDark).warningText
          : "text.secondary",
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
  isDark,
  intl,
}: {
  option: LocalModelOption;
  cleanName: string;
  rowTag: { label: string; tone: "neutral" | "caution" } | null;
  isDark: boolean;
  intl: ReturnType<typeof useIntl>;
}) => (
  <Box sx={{ minWidth: 0, flex: 1 }}>
    <Stack
      direction="row"
      spacing={0.75}
      useFlexGap
      sx={{ alignItems: "baseline", flexWrap: "wrap" }}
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
    <Box
      sx={{
        py: 1.75,
        "@media (max-height: 680px)": { py: 1.05 },
        borderTop: props.hasTopBorder ? topLine : "none",
      }}
    >
      <Stack spacing={1}>
        <Stack
          direction="row"
          spacing={1.25}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <ModelRowInfo
            option={props.option}
            cleanName={row.cleanName}
            rowTag={row.rowTag}
            isDark={props.isDark}
            intl={props.intl}
          />
          <Stack
            direction="row"
            spacing={1.25}
            sx={{ alignItems: "center", flexShrink: 0 }}
          >
            <Typography
              variant="caption"
              sx={{
                color: "text.secondary",
                fontFamily: "var(--font-data)",
                fontVariantNumeric: "tabular-nums",
                typography: "labelSmall",
                fontWeight: 400,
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
        <Stack
          direction="row"
          useFlexGap
          sx={{
            alignItems: "center",
            flexWrap: "wrap",
            columnGap: 2,
            rowGap: 0.4,
            pt: 0.25,
          }}
        >
          <SpecPips
            label={props.intl.formatMessage({ defaultMessage: "Speed" })}
            value={row.spec.speed}
            isDark={props.isDark}
          />
          <SpecPips
            label={props.intl.formatMessage({ defaultMessage: "Accuracy" })}
            value={row.spec.accuracy}
            isDark={props.isDark}
          />
        </Stack>
        {row.showValidationError && (
          <Stack
            direction="row"
            spacing={0.5}
            sx={{ alignItems: "center", color: "error.main" }}
          >
            <TriangleAlert size={13} strokeWidth={1.9} aria-hidden="true" />
            <Typography variant="caption" color="error">
              {row.validationError}
            </Typography>
          </Stack>
        )}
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
}) => {
  const theme = useTheme();
  const thumbId = useId();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const activeBg = isDark
    ? highlight(0.13)
    : (theme.vars?.palette.background.paper ?? theme.palette.background.paper);
  const activeShadow = isDark
    ? `inset 0 1px 0 ${highlight(0.12)}, 0 1px 2px ${ink(0.45)}`
    : `0 1px 2px ${ink(0.08)}, 0 0 0 0.5px ${ink(0.07)}`;

  return (
    <Box
      role="radiogroup"
      aria-label={intl.formatMessage({ defaultMessage: "Processing mode" })}
      sx={{
        display: "grid",
        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
        p: 0.5,
        borderRadius: RADIUS_INPUT,
        bgcolor: isDark ? highlight(0.055) : ink(0.048),
        border: isDark ? hairline.dark(0.075) : hairline.light(0.06),
        "@media (prefers-contrast: more)": {
          borderColor: isDark ? highlight(0.32) : ink(0.32),
        },
        "@media (forced-colors: active)": {
          border: "1px solid CanvasText",
        },
        width: "100%",
        maxWidth: 380,
      }}
    >
      {MODE_TABS.map(({ mode, icon: Icon, label }, index) => {
        const selected = effectiveMode === mode;
        const handleKeyDown = (
          event: React.KeyboardEvent<HTMLButtonElement>,
        ) => {
          const isNext =
            event.key === "ArrowRight" || event.key === "ArrowDown";
          const isPrev = event.key === "ArrowLeft" || event.key === "ArrowUp";
          if (!isNext && !isPrev) return;
          event.preventDefault();
          const delta = isNext ? 1 : -1;
          const nextIndex =
            (index + delta + MODE_TABS.length) % MODE_TABS.length;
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
              position: "relative",
              borderRadius: RADIUS_CONTROL,
              py: 0.85,
              px: 1.75,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 0.75,
              typography: "labelMedium",
              fontWeight: selected ? 580 : 500,
              color: selected ? "text.primary" : "text.secondary",
              whiteSpace: "nowrap",
              userSelect: "none",
              transition: cssTransition("color", duration.fast, easeOutQuint),
              "&:hover": {
                color: "text.primary",
              },
              "@media (forced-colors: active)": selected
                ? {
                    outline: "2px solid Highlight",
                    outlineOffset: "-2px",
                  }
                : undefined,
            }}
          >
            {selected && (
              <motion.span
                layoutId={`${thumbId}-thumb`}
                transition={reducedMotion ? { duration: 0 } : springSnappy}
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: 0,
                  borderRadius: RADIUS_CONTROL,
                  backgroundColor: activeBg,
                  boxShadow: activeShadow,
                  zIndex: 0,
                }}
              />
            )}
            <Box
              component="span"
              sx={{
                position: "relative",
                zIndex: 1,
                display: "inline-flex",
                alignItems: "center",
                gap: 0.75,
              }}
            >
              <Icon size={14} strokeWidth={1.9} aria-hidden="true" />
              <span>{label}</span>
            </Box>
          </ButtonBase>
        );
      })}
    </Box>
  );
};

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
      <ShieldCheck size={14} strokeWidth={1.9} aria-hidden="true" />
      <Typography variant="caption">
        <FormattedMessage defaultMessage="Audio stays on this device." />
      </Typography>
    </Stack>
    {loading ? (
      <Skeleton variant="text" width={88} height={16} aria-hidden="true" />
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
        <Skeleton
          variant="circular"
          width={13}
          height={13}
          aria-hidden="true"
        />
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
        <ChevronUp size={15} strokeWidth={1.9} />
      ) : (
        <ChevronDown size={15} strokeWidth={1.9} />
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
  return (
    <Stack
      spacing={1.25}
      useFlexGap
      sx={{ "@media (max-height: 680px)": { gap: 0.75 } }}
    >
      <LocalCapabilityHeader
        loading={props.capabilitiesLoading}
        summary={props.capabilitySummary}
      />
      <LocalStatusNotices
        isChecking={isChecking}
        error={local.modelStatusesError}
      />
      <Box
        sx={{
          borderRadius: RADIUS_CARD,
          px: 2.25,
          bgcolor: props.isDark ? "level1" : "background.paper",
          border: props.isDark ? hairline.dark(0.1) : hairline.light(0.085),
          boxShadow: props.isDark
            ? `inset 0 1px 0 ${highlight(0.065)}`
            : `inset 0 1px 0 ${highlight(0.9)}, 0 1px 2px ${ink(0.04)}, 0 8px 20px -14px ${ink(0.08)}`,
        }}
      >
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
          sx={{
            color: "text.secondary",
            lineHeight: 1.5,
            pt: 0.25,
            "@media (max-height: 680px)": { pt: 0, lineHeight: 1.35 },
          }}
        >
          <FormattedMessage defaultMessage="No local model is downloaded yet. Nothing will download in the background; start a download above or set one up later in Settings." />
        </Typography>
      )}
      <Box sx={{ pt: 0.25 }}>
        <ToggleModelsButton
          showAllModels={props.showAllModels}
          onToggle={props.onToggleShowAll}
        />
      </Box>
      {props.transcription.availableDevices.length > 1 && (
        <LocalDeviceSelect
          devices={props.transcription.availableDevices}
          value={props.transcription.device || CPU_DEVICE_VALUE}
          intl={props.intl}
          onChange={props.onDeviceChange}
        />
      )}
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
        sx={{
          alignItems: "center",
          color: getOnboardingStatusColors(isDark).success,
        }}
      >
        <Check size={15} strokeWidth={1.9} aria-hidden="true" />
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
        startIcon={<KeyRound size={14} strokeWidth={1.9} />}
        onClick={onOpenQuickSetup}
        sx={{ ml: -0.75, px: 0.75, color: "text.secondary", fontWeight: 520 }}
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

  const selectedApiKey = s.transcription.selectedApiKeyId
    ? (s.apiKeyById[s.transcription.selectedApiKeyId] ?? null)
    : null;
  const transportScheme = getProviderTransportScheme(
    selectedApiKey?.provider ?? s.disclosure.provider,
    selectedApiKey?.baseUrl,
  );

  return {
    intl,
    transcription: s.transcription,
    effectiveMode: s.effectiveMode,
    disclosure: s.disclosure,
    transportScheme,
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
  const reducedMotion = useMediaQuery(reducedMotionQuery);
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
      <Stack
        spacing={2.75}
        useFlexGap
        sx={{ "@media (max-height: 680px)": { gap: 1.25 } }}
      >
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
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={vm.effectiveMode}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={{
              duration: reducedMotion ? 0.08 : duration.base,
              ease: easeOutQuint,
            }}
          >
            {vm.effectiveMode === "local" ? (
              <LocalModelsSection
                transcription={vm.transcription}
                selectedModel={vm.selectedModel}
                recommendedOption={vm.recommendedOption}
                recommendedModel={vm.recommendedModel}
                otherModels={vm.otherModels}
                capabilities={vm.capabilities}
                capabilitiesLoading={vm.capabilitiesLoading}
                capabilitySummary={formatCapabilitySummary(vm.capabilities)
                  .replace(/\bno GPU\b/i, "CPU")
                  .replaceAll(", ", " · ")}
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
          </motion.div>
        </AnimatePresence>
        {vm.hasExternalText && (
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Note: AI post-processing or Assistant Mode sends transcript text to its configured provider." />
          </Typography>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  const displayModel = vm.hasAnyDownloadedModel
    ? vm.selectedModel
    : vm.recommendedOption.value;

  return (
    <DualPaneLayout
      left={form}
      right={
        <ProcessingWireframe
          mode={vm.effectiveMode}
          modelTier={resolveModelTier(displayModel)}
          isStreaming={vm.disclosure.kind === "live-streaming"}
          provider={vm.disclosure.provider}
          providerName={vm.disclosure.providerName}
          transportScheme={vm.transportScheme}
        />
      }
    />
  );
};
