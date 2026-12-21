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
  Chip,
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
} from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";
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
import { showErrorSnackbar } from "../../actions/app.actions";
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
import { cssTransition, reducedMotionQuery } from "../../styles/motion";
import { hairline, premiumSurface } from "../../styles/shadows";
import { selectedOutlineSx } from "../../styles/selection";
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
  OnboardingStageCard,
} from "./OnboardingCommon";
import { useMediaQuery } from "@mui/material";
import { motion } from "framer-motion";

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

const getFitBadge = (
  fit: ModelFit | null,
  intl: IntlShape,
): { label: string; color: "default" | "success" | "warning" | "error" } => {
  if (!fit) {
    return {
      label: intl.formatMessage({ defaultMessage: "Local model" }),
      color: "default",
    };
  }
  switch (fit.level) {
    case "recommended":
      return {
        label: intl.formatMessage({ defaultMessage: "Good fit" }),
        color: "success",
      };
    case "acceptable":
      return {
        label: intl.formatMessage({ defaultMessage: "Fits device" }),
        color: "default",
      };
    case "caution":
      return {
        label: intl.formatMessage({ defaultMessage: "May be slow" }),
        color: "warning",
      };
    case "discouraged":
      return {
        label: intl.formatMessage({ defaultMessage: "Heavy for device" }),
        color: "error",
      };
  }
};

const DataFlowStage = () => {
  const isDark = useIsDarkMode();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const effectiveMode = useAppStore(getEffectiveTranscriptionMode);
  const disclosure = useAppStore(getTranscriptionAudioDisclosure);
  const postProcessingMode = useAppStore(getEffectivePostProcessingMode);
  const agentMode = useAppStore(getEffectiveAgentMode);
  const hasExternalPostProcessing = postProcessingMode === "api";
  const hasExternalAgent = agentMode === "api";
  const isLocal = effectiveMode === "local";

  const nodes = isLocal
    ? [
        {
          key: "mic",
          icon: <Mic size={16} strokeWidth={1.9} />,
          title: <FormattedMessage defaultMessage="Microphone" />,
          detail: <FormattedMessage defaultMessage="Captures speech" />,
        },
        {
          key: "engine",
          icon: <Cpu size={16} strokeWidth={1.9} />,
          title: <FormattedMessage defaultMessage="On-device model" />,
          detail: (
            <FormattedMessage defaultMessage="Audio stays on this computer" />
          ),
        },
        {
          key: "text",
          icon: <Type size={16} strokeWidth={1.9} />,
          title: <FormattedMessage defaultMessage="Inserted text" />,
          detail: <FormattedMessage defaultMessage="Typed at your cursor" />,
        },
      ]
    : [
        {
          key: "mic",
          icon: <Mic size={16} strokeWidth={1.9} />,
          title: <FormattedMessage defaultMessage="Microphone" />,
          detail: <FormattedMessage defaultMessage="Captures speech" />,
        },
        {
          key: "engine",
          icon: disclosure.provider ? (
            <ProviderLogo provider={disclosure.provider} size={16} />
          ) : (
            <Cloud size={16} strokeWidth={1.9} />
          ),
          title:
            disclosure.providerName ??
            ((
              <FormattedMessage defaultMessage="Selected provider" />
            ) as React.ReactNode),
          detail:
            disclosure.kind === "live-streaming" ? (
              <FormattedMessage defaultMessage="Live streaming audio" />
            ) : (
              <FormattedMessage defaultMessage="Uploaded in chunks" />
            ),
        },
        {
          key: "text",
          icon: <Type size={16} strokeWidth={1.9} />,
          title: <FormattedMessage defaultMessage="Inserted text" />,
          detail: <FormattedMessage defaultMessage="Typed at your cursor" />,
        },
      ];

  return (
    <OnboardingStageCard>
      <Stack spacing={2}>
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            <FormattedMessage defaultMessage="Where your audio goes" />
          </Typography>
          <Chip
            size="small"
            icon={
              isLocal ? (
                <Lock size={12} strokeWidth={2} />
              ) : (
                <Cloud size={12} strokeWidth={2} />
              )
            }
            label={
              isLocal ? (
                <FormattedMessage defaultMessage="Private" />
              ) : (
                <FormattedMessage defaultMessage="Cloud API" />
              )
            }
          />
        </Stack>

        <Stack spacing={0.75}>
          {nodes.map((node, index) => (
            <Box key={node.key}>
              <motion.div
                initial={reducedMotion ? false : { opacity: 0.7, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reducedMotion ? { duration: 0 } : { duration: 0.2 }}
              >
                <Stack
                  direction="row"
                  spacing={1.5}
                  sx={{
                    alignItems: "center",
                    p: 1.5,
                    borderRadius: 2,
                    bgcolor: "level1",
                    border: isDark ? hairline.dark(0.07) : hairline.light(0.07),
                  }}
                >
                  <Box
                    aria-hidden="true"
                    sx={{
                      width: 30,
                      height: 30,
                      borderRadius: 1.5,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      bgcolor: "action.selected",
                      color: "text.primary",
                      flexShrink: 0,
                    }}
                  >
                    {node.icon}
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {node.title}
                    </Typography>
                    <Typography
                      variant="caption"
                      sx={{ color: "text.secondary", display: "block" }}
                    >
                      {node.detail}
                    </Typography>
                  </Box>
                </Stack>
              </motion.div>
              {index < nodes.length - 1 && (
                <Box
                  aria-hidden="true"
                  sx={{
                    width: "1px",
                    height: 14,
                    ml: "30px",
                    my: 0.25,
                    bgcolor: "divider",
                  }}
                />
              )}
            </Box>
          ))}
        </Stack>

        {(hasExternalPostProcessing || hasExternalAgent) && (
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
              pt: 1.5,
              borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.07),
            }}
          >
            <FormattedMessage defaultMessage="AI post-processing or Assistant Mode is enabled and may send transcript text to your selected cloud provider." />
          </Typography>
        )}
      </Stack>
    </OnboardingStageCard>
  );
};

export const ChooseTranscriptionForm = () => {
  const intl = useIntl();
  const isDark = useIsDarkMode();
  const modeRadioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [showAllModels, setShowAllModels] = useState(false);

  const transcription = useAppStore((state) => state.settings.aiTranscription);
  const apiKeyById = useAppStore((state) => state.apiKeyById);
  const effectiveMode = useAppStore(getEffectiveTranscriptionMode);
  const disclosure = useAppStore(getTranscriptionAudioDisclosure);
  const postProcessingMode = useAppStore(getEffectivePostProcessingMode);
  const agentMode = useAppStore(getEffectiveAgentMode);
  const { capabilities, loading: capabilitiesLoading } = useSystemCapabilities(
    effectiveMode === "local",
  );

  const localManagement = transcription.localModelManagement;
  const selectedModel = normalizeLocalWhisperModel(transcription.modelSize);
  const recommendedModel = useMemo(
    () => (capabilities ? getRecommendedModel(capabilities) : null),
    [capabilities],
  );
  const capabilitySummary = formatCapabilitySummary(capabilities);

  useEffect(() => {
    if (effectiveMode !== "local") return;
    void refreshLocalTranscriptionDevices();
    void refreshLocalTranscriptionModelStatuses();
  }, [effectiveMode]);

  useEffect(() => {
    if (effectiveMode !== "local" || !localManagement.modelStatusesLoaded) {
      return;
    }
    if (isLocalTranscriptionModelSelectable(transcription, selectedModel)) {
      return;
    }
    void selectValidLocalTranscriptionFallbackModel().catch((error) => {
      console.error("Local transcription model fallback failed", error);
    });
  }, [
    effectiveMode,
    localManagement.modelStatusesLoaded,
    selectedModel,
    transcription,
  ]);

  const transcriptionKeys = useMemo(
    () =>
      Object.values(apiKeyById).filter((key) =>
        TRANSCRIPTION_CAPABLE_PROVIDERS.has(key.provider),
      ),
    [apiKeyById],
  );
  const usableTranscriptionKeys = useMemo(
    () => transcriptionKeys.filter((key) => isApiKeyUsable(key)),
    [transcriptionKeys],
  );
  const attentionKeys = useMemo(
    () => transcriptionKeys.filter((key) => apiKeyNeedsReentry(key)),
    [transcriptionKeys],
  );

  const hasAnyDownloadedModel = useMemo(
    () =>
      LOCAL_MODEL_OPTIONS.some((option) =>
        isLocalTranscriptionModelSelectable(transcription, option.value),
      ),
    [transcription],
  );

  const selectedApiKeyUsable = useMemo(() => {
    if (!transcription.selectedApiKeyId) return false;
    return isApiKeyUsable(apiKeyById[transcription.selectedApiKeyId]);
  }, [apiKeyById, transcription.selectedApiKeyId]);

  const handleModeChange = useCallback((nextMode: TranscriptionMode) => {
    trackButtonClick("onboarding_transcription_mode", { mode: nextMode });
    void setPreferredTranscriptionMode(nextMode).catch(() => {});
  }, []);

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

  const handleDeviceChange = useCallback((deviceId: string) => {
    void setPreferredTranscriptionDevice(deviceId).catch(() => {});
  }, []);

  const handleApiKeyChange = useCallback((id: string | null) => {
    void setPreferredTranscriptionApiKeyId(id).catch(() => {});
  }, []);

  const handleOpenQuickSetup = () => {
    trackButtonClick("onboarding_open_quick_api_setup");
    goToOnboardingPage("personalCredentials");
  };

  const handleContinue = () => {
    trackButtonClick("onboarding_transcription_continue", {
      mode: effectiveMode,
    });
    if (effectiveMode === "api" && !selectedApiKeyUsable) {
      goToOnboardingPage("personalCredentials");
      return;
    }
    goToOnboardingPage(isMacOS() ? "micPerms" : "keybindings");
  };

  const recommendedOption = useMemo(
    () =>
      LOCAL_MODEL_OPTIONS.find(
        (option) => option.value === (recommendedModel ?? selectedModel),
      ) ?? LOCAL_MODEL_OPTIONS[0],
    [recommendedModel, selectedModel],
  );

  const otherModels = useMemo(
    () =>
      LOCAL_MODEL_OPTIONS.filter(
        (option) => option.value !== recommendedOption.value,
      ),
    [recommendedOption.value],
  );

  const renderModelCard = (
    option: LocalModelOption,
    isRecommended: boolean,
  ) => {
    const model = option.value;
    const status = localManagement.modelStatuses[model];
    const snapshot = localManagement.modelDownloads[model];
    const downloading = isLocalTranscriptionModelDownloadInProgress(snapshot);
    const paused = isLocalTranscriptionModelDownloadPaused(snapshot);
    const selectable = isLocalTranscriptionModelSelectable(
      transcription,
      model,
    );
    const deleting = Boolean(localManagement.modelDeletes[model]);
    const isActive = selectedModel === model && selectable;
    const fit = capabilities ? getModelFit(capabilities, model) : null;
    const fitBadge = getFitBadge(fit, intl);
    const progressPercent = getDownloadPercent(snapshot?.progress);
    const progressText = formatDownloadMeta(snapshot, intl);
    const validationError = status?.validationError || null;

    return (
      <Box
        key={model}
        sx={(theme) => ({
          borderRadius: 2.5,
          border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
          bgcolor: "level1",
          p: 1.75,
          transition: cssTransition("border-color"),
          ...(isActive ? selectedOutlineSx(theme) : null),
        })}
      >
        <Stack spacing={1.25}>
          <Stack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "flex-start", justifyContent: "space-between" }}
          >
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Stack
                direction="row"
                spacing={0.75}
                useFlexGap
                sx={{ alignItems: "center", flexWrap: "wrap", mb: 0.25 }}
              >
                <Typography variant="body2" sx={{ fontWeight: 600 }}>
                  {intl.formatMessage(option.label)}
                </Typography>
                {isRecommended && (
                  <Chip
                    size="small"
                    color="primary"
                    label={<FormattedMessage defaultMessage="Recommended" />}
                  />
                )}
                {fit && (
                  <Chip
                    size="small"
                    color={fitBadge.color}
                    variant="outlined"
                    label={fitBadge.label}
                  />
                )}
              </Stack>
              <Typography
                variant="caption"
                sx={{ color: "text.secondary", display: "block" }}
              >
                {intl.formatMessage(option.helper)}
              </Typography>
              {validationError && !downloading && !paused && !selectable && (
                <Stack
                  direction="row"
                  spacing={0.5}
                  sx={{ alignItems: "center", mt: 0.5, color: "error.main" }}
                >
                  <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />
                  <Typography variant="caption" color="error">
                    {validationError}
                  </Typography>
                </Stack>
              )}
            </Box>

            <Stack
              direction="row"
              spacing={0.5}
              sx={{ alignItems: "center", flexShrink: 0 }}
            >
              {selectable && !downloading && !paused && (
                <>
                  <Button
                    size="small"
                    variant={isActive ? "contained" : "outlined"}
                    onClick={() => handleSelectModel(model)}
                    startIcon={
                      isActive ? <Check size={14} strokeWidth={2.2} /> : null
                    }
                  >
                    {isActive ? (
                      <FormattedMessage defaultMessage="Selected" />
                    ) : (
                      <FormattedMessage defaultMessage="Use" />
                    )}
                  </Button>
                  <IconButton
                    size="small"
                    disabled={deleting}
                    aria-label={intl.formatMessage(
                      { defaultMessage: "Delete {model}" },
                      { model: intl.formatMessage(option.label) },
                    )}
                    onClick={() => handleDeleteModel(model)}
                  >
                    {deleting ? (
                      <CircularProgress size={14} />
                    ) : (
                      <Trash2 size={15} strokeWidth={1.9} />
                    )}
                  </IconButton>
                </>
              )}

              {!selectable && !downloading && !paused && (
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={
                    validationError ? (
                      <RefreshCw size={14} strokeWidth={1.9} />
                    ) : (
                      <ArrowDownToLine size={14} strokeWidth={1.9} />
                    )
                  }
                  onClick={() => handleDownloadModel(model)}
                >
                  {validationError ? (
                    <FormattedMessage defaultMessage="Retry" />
                  ) : (
                    <FormattedMessage defaultMessage="Download" />
                  )}
                </Button>
              )}

              {downloading && (
                <>
                  <IconButton
                    size="small"
                    aria-label={intl.formatMessage({
                      defaultMessage: "Pause download",
                    })}
                    onClick={() =>
                      void pauseLocalTranscriptionModelDownload(model)
                    }
                  >
                    <Pause size={15} strokeWidth={1.9} />
                  </IconButton>
                  <IconButton
                    size="small"
                    aria-label={intl.formatMessage({
                      defaultMessage: "Cancel download",
                    })}
                    onClick={() =>
                      void cancelLocalTranscriptionModelDownload(model)
                    }
                  >
                    <X size={15} strokeWidth={1.9} />
                  </IconButton>
                </>
              )}

              {paused && (
                <>
                  <IconButton
                    size="small"
                    aria-label={intl.formatMessage({
                      defaultMessage: "Resume download",
                    })}
                    onClick={() =>
                      void resumeLocalTranscriptionModelDownload(model)
                    }
                  >
                    <Play size={15} strokeWidth={1.9} />
                  </IconButton>
                  <IconButton
                    size="small"
                    aria-label={intl.formatMessage({
                      defaultMessage: "Cancel download",
                    })}
                    onClick={() =>
                      void cancelLocalTranscriptionModelDownload(model)
                    }
                  >
                    <X size={15} strokeWidth={1.9} />
                  </IconButton>
                </>
              )}
            </Stack>
          </Stack>

          {(downloading || paused) && (
            <Stack spacing={0.5}>
              <LinearProgress
                color={paused ? "warning" : "primary"}
                variant={
                  progressPercent != null ? "determinate" : "indeterminate"
                }
                value={progressPercent ?? undefined}
                sx={{ borderRadius: 999, height: 4 }}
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
          )}
        </Stack>
      </Box>
    );
  };

  const modeCards: Array<{
    mode: TranscriptionMode;
    icon: typeof Cpu;
    title: React.ReactNode;
    detail: React.ReactNode;
    meta: React.ReactNode;
  }> = [
    {
      mode: "local",
      icon: Cpu,
      title: <FormattedMessage defaultMessage="On your device" />,
      detail: (
        <FormattedMessage defaultMessage="Private and works offline. Downloads a model once." />
      ),
      meta: hasAnyDownloadedModel ? (
        <FormattedMessage defaultMessage="Model ready" />
      ) : (
        <FormattedMessage defaultMessage="No API key needed" />
      ),
    },
    {
      mode: "api",
      icon: Cloud,
      title: <FormattedMessage defaultMessage="Your own API key" />,
      detail: (
        <FormattedMessage defaultMessage="Fastest accuracy with no large model download." />
      ),
      meta:
        usableTranscriptionKeys.length > 0 ? (
          <FormattedMessage
            defaultMessage="{count, plural, one {# key connected} other {# keys connected}}"
            values={{ count: usableTranscriptionKeys.length }}
          />
        ) : (
          <FormattedMessage defaultMessage="Deepgram, Groq, OpenAI, and more" />
        ),
    },
  ];

  const hasExternalTextProcessing =
    postProcessingMode === "api" || agentMode === "api";
  const continueLabel =
    effectiveMode === "api" && !selectedApiKeyUsable ? (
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
      <Stack spacing={2.5}>
        <OnboardingFormHeader
          title={
            <FormattedMessage defaultMessage="Choose how speech is processed" />
          }
          subtitle={
            <FormattedMessage defaultMessage="Pick local processing for privacy or your own API key for speed. You can switch any time in Settings." />
          }
        />

        <Box
          role="radiogroup"
          aria-label={intl.formatMessage({
            defaultMessage: "Processing mode",
          })}
          sx={{
            display: "grid",
            gridTemplateColumns: { xs: "1fr", sm: "repeat(2, minmax(0, 1fr))" },
            gap: 1.5,
          }}
        >
          {modeCards.map(({ mode, icon: Icon, title, detail, meta }, index) => {
            const selected = effectiveMode === mode;
            const handleKeyDown = (
              event: React.KeyboardEvent<HTMLButtonElement>,
            ) => {
              if (
                event.key !== "ArrowRight" &&
                event.key !== "ArrowDown" &&
                event.key !== "ArrowLeft" &&
                event.key !== "ArrowUp"
              ) {
                return;
              }
              event.preventDefault();
              const delta =
                event.key === "ArrowRight" || event.key === "ArrowDown"
                  ? 1
                  : -1;
              const nextIndex =
                (index + delta + modeCards.length) % modeCards.length;
              const nextMode = modeCards[nextIndex].mode;
              handleModeChange(nextMode);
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
                onClick={() => handleModeChange(mode)}
                onKeyDown={handleKeyDown}
                sx={(theme) => ({
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "flex-start",
                  textAlign: "left",
                  p: 2,
                  borderRadius: 3,
                  border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
                  bgcolor: "level1",
                  boxShadow: selected
                    ? isDark
                      ? premiumSurface.dark.selected
                      : premiumSurface.light.selected
                    : "none",
                  transition: cssTransition("border-color"),
                  "&:hover": { bgcolor: "action.hover" },
                  ...(selected ? selectedOutlineSx(theme) : null),
                })}
              >
                <Stack
                  direction="row"
                  spacing={1}
                  sx={{
                    width: "100%",
                    alignItems: "center",
                    justifyContent: "space-between",
                    mb: 1,
                  }}
                >
                  <Box
                    aria-hidden="true"
                    sx={{
                      color: "text.primary",
                      display: "inline-flex",
                    }}
                  >
                    <Icon size={18} strokeWidth={1.9} />
                  </Box>
                  {selected && (
                    <Check size={16} strokeWidth={2.2} aria-hidden="true" />
                  )}
                </Stack>
                <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.25 }}>
                  {title}
                </Typography>
                <Typography
                  variant="caption"
                  sx={{ color: "text.secondary", mb: 1 }}
                >
                  {detail}
                </Typography>
                <Typography
                  variant="caption"
                  sx={{
                    color: selected ? "text.primary" : "text.secondary",
                    fontWeight: 500,
                  }}
                >
                  {meta}
                </Typography>
              </ButtonBase>
            );
          })}
        </Box>

        {effectiveMode === "local" ? (
          <Stack spacing={1.5}>
            <Stack
              direction="row"
              spacing={1}
              sx={{
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
              }}
            >
              <Stack
                direction="row"
                spacing={0.75}
                sx={{ alignItems: "center" }}
              >
                <ShieldCheck size={15} strokeWidth={1.9} aria-hidden="true" />
                <Typography variant="caption" sx={{ color: "text.secondary" }}>
                  <FormattedMessage defaultMessage="Audio stays on this device." />
                </Typography>
              </Stack>
              {capabilitiesLoading ? (
                <CircularProgress size={13} aria-hidden="true" />
              ) : (
                capabilitySummary && (
                  <Typography
                    variant="caption"
                    sx={{
                      color: "text.secondary",
                      fontFamily: "var(--font-data)",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {capabilitySummary}
                  </Typography>
                )
              )}
            </Stack>

            {renderModelCard(recommendedOption, Boolean(recommendedModel))}

            {!hasAnyDownloadedModel &&
              !localManagement.modelStatusesLoading && (
                <Alert
                  severity="info"
                  sx={{
                    boxShadow: "none",
                    bgcolor: "level1",
                    color: "text.secondary",
                    border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
                    "& .MuiAlert-icon": { color: "text.secondary" },
                  }}
                >
                  <FormattedMessage defaultMessage="No local model is downloaded yet. Nothing will download in the background; start a download above or set one up later in Settings." />
                </Alert>
              )}

            {transcription.availableDevices.length > 1 && (
              <FormControl fullWidth size="small">
                <InputLabel id="onboarding-device-label">
                  <FormattedMessage defaultMessage="Processing device" />
                </InputLabel>
                <Select
                  labelId="onboarding-device-label"
                  label={
                    <FormattedMessage defaultMessage="Processing device" />
                  }
                  value={transcription.device || CPU_DEVICE_VALUE}
                  onChange={(event) =>
                    handleDeviceChange(String(event.target.value))
                  }
                >
                  {transcription.availableDevices.map((device) => (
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
            )}

            <Button
              size="small"
              variant="text"
              onClick={() => setShowAllModels((open) => !open)}
              endIcon={
                showAllModels ? (
                  <ChevronUp size={15} strokeWidth={1.9} />
                ) : (
                  <ChevronDown size={15} strokeWidth={1.9} />
                )
              }
              sx={{ alignSelf: "flex-start", color: "text.secondary" }}
            >
              {showAllModels ? (
                <FormattedMessage defaultMessage="Hide other models" />
              ) : (
                <FormattedMessage defaultMessage="Browse all local models" />
              )}
            </Button>

            <Collapse in={showAllModels} unmountOnExit>
              <Stack spacing={1.25}>
                {otherModels.map((o) => renderModelCard(o, false))}
              </Stack>
            </Collapse>
          </Stack>
        ) : (
          <Stack spacing={1.75}>
            {usableTranscriptionKeys.length > 0 && (
              <Alert
                severity="success"
                icon={<Check size={16} strokeWidth={2.2} />}
                sx={{ boxShadow: "none" }}
              >
                <FormattedMessage
                  defaultMessage="Detected {count, plural, one {# saved API key} other {# saved API keys}}. Select one below to reuse it."
                  values={{ count: usableTranscriptionKeys.length }}
                />
              </Alert>
            )}

            {attentionKeys.length > 0 && (
              <Alert severity="warning" sx={{ boxShadow: "none" }}>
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
              <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                <FormattedMessage defaultMessage="Transcription providers" />
              </Typography>
              <Button
                size="small"
                variant="text"
                startIcon={<KeyRound size={14} strokeWidth={1.9} />}
                endIcon={<ArrowRight size={14} strokeWidth={1.9} />}
                onClick={handleOpenQuickSetup}
              >
                <FormattedMessage defaultMessage="Quick Deepgram / Groq setup" />
              </Button>
            </Stack>

            <ApiKeyList
              selectedApiKeyId={transcription.selectedApiKeyId}
              onChange={handleApiKeyChange}
              context="transcription"
              compactCards
            />

            {disclosureIsVisible(disclosure) && (
              <Box
                sx={{
                  borderRadius: 2,
                  border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
                  bgcolor: "level1",
                  px: 1.75,
                  py: 1.25,
                }}
              >
                <AudioTransmissionDisclosure />
              </Box>
            )}
          </Stack>
        )}

        {hasExternalTextProcessing && (
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Note: AI post-processing or Assistant Mode sends transcript text to its configured provider." />
          </Typography>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  return <DualPaneLayout left={form} right={<DataFlowStage />} />;
};
