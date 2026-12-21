import { RADIUS_CARD, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import { ArrowRight, Check, Mic, RefreshCw, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Stack,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  goToOnboardingPage,
  setOnboardingPreferredMicrophone,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import {
  cssTransition,
  duration,
  reducedMotionQuery,
} from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { flatCtaShadowSx, hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import {
  MicrophoneSelector,
  type MicrophoneOption,
} from "../microphone/MicrophoneSelector";
import {
  BackButton,
  DualPaneLayout,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";
import { useMicCheckRecording } from "./useMicCheckRecording";

const SIGNAL_THRESHOLD = 0.08;
const QUIET_HINT_DELAY_MS = 4_000;
const METER_BAR_COUNT = 32;

const IDLE_PROFILE = Array.from({ length: METER_BAR_COUNT }, (_, idx) => {
  const center = (METER_BAR_COUNT - 1) / 2;
  const dist = Math.abs(idx - center) / center;
  return 0.16 + Math.pow(1 - dist, 1.8) * 0.22;
});

const DB_MARKS = ["-24", "-12", "-6", "0 dB"] as const;

const PrecisionLevelMeter = ({
  levels,
  active,
  signalDetected,
  isDark,
}: {
  levels: number[];
  active: boolean;
  signalDetected: boolean;
  isDark: boolean;
}) => {
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const bars = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < METER_BAR_COUNT; i += 1) {
      const sampleIndex =
        levels.length > 0
          ? Math.max(0, levels.length - METER_BAR_COUNT + i)
          : -1;
      const raw = sampleIndex >= 0 ? (levels[sampleIndex] ?? 0) : 0;
      const clamped = Math.max(0, Math.min(1, raw));
      out.push(active ? Math.max(0.16, clamped) : (IDLE_PROFILE[i] ?? 0.16));
    }
    return out;
  }, [levels, active]);

  const idleBarColor = isDark ? highlight(0.2) : ink(0.2);
  const liveBarColor = isDark ? highlight(0.88) : ink(0.84);

  return (
    <Stack spacing={1.25} sx={{ width: "100%" }}>
      <Box
        role="img"
        aria-label="Live microphone input level meter"
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "4px",
          width: "100%",
          height: 88,
          px: 0.5,
        }}
      >
        {bars.map((heightRatio, index) => {
          const isLiveBar = active && heightRatio >= SIGNAL_THRESHOLD;
          return (
            <Box
              key={index}
              sx={{
                flex: 1,
                height: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Box
                sx={{
                  width: "100%",
                  maxWidth: 4.5,
                  height: "100%",
                  borderRadius: RADIUS_PILL,
                  bgcolor: isLiveBar
                    ? signalDetected
                      ? "success.main"
                      : liveBarColor
                    : idleBarColor,
                  transform: `scaleY(${heightRatio})`,
                  transformOrigin: "center",
                  transition: reducedMotion
                    ? "none"
                    : cssTransition("transform", duration.instant),
                }}
              />
            </Box>
          );
        })}
      </Box>
      <Stack
        direction="row"
        aria-hidden="true"
        sx={{
          justifyContent: "space-between",
          px: 0.5,
          pt: 0.75,
          borderTop: isDark ? hairline.dark(0.07) : hairline.light(0.07),
        }}
      >
        {DB_MARKS.map((mark) => (
          <Typography
            key={mark}
            variant="caption"
            sx={{
              fontFamily: "var(--font-data)",
              fontVariantNumeric: "tabular-nums",
              fontSize: "0.64rem",
              color: "text.secondary",
              opacity: 0.72,
            }}
          >
            {mark}
          </Typography>
        ))}
      </Stack>
    </Stack>
  );
};

const MicStatusLine = ({
  isStarting,
  signalDetected,
  isRecording,
  startError,
}: {
  isStarting: boolean;
  signalDetected: boolean;
  isRecording: boolean;
  startError: string | null;
}) => {
  if (isStarting) {
    return (
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: "text.secondary" }}
      >
        <CircularProgress size={11} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 540 }}>
          <FormattedMessage defaultMessage="Opening microphone..." />
        </Typography>
      </Stack>
    );
  }
  if (signalDetected) {
    return (
      <Stack
        direction="row"
        spacing={0.6}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <Check size={14} strokeWidth={2.2} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Signal detected" />
        </Typography>
      </Stack>
    );
  }
  if (startError) {
    return (
      <Stack
        direction="row"
        spacing={0.6}
        sx={{ alignItems: "center", color: "error.main" }}
      >
        <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Unavailable" />
        </Typography>
      </Stack>
    );
  }
  if (isRecording) {
    return (
      <Stack
        direction="row"
        spacing={0.6}
        sx={{ alignItems: "center", color: "text.secondary" }}
      >
        <Mic size={13} strokeWidth={1.85} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 540 }}>
          <FormattedMessage defaultMessage="Listening for speech" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Stack
      direction="row"
      spacing={0.6}
      sx={{ alignItems: "center", color: "text.secondary" }}
    >
      <Mic size={13} strokeWidth={1.85} aria-hidden="true" />
      <Typography variant="caption" sx={{ fontWeight: 540 }}>
        <FormattedMessage defaultMessage="Waiting for microphone" />
      </Typography>
    </Stack>
  );
};

const MicCheckActions = ({
  isStopping,
  confirmDisabled,
  onSkip,
  onConfirm,
}: {
  isStopping: boolean;
  confirmDisabled: boolean;
  onSkip: () => void;
  onConfirm: () => void;
}) => (
  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
    <Button
      variant="text"
      disabled={isStopping}
      onClick={onSkip}
      sx={{ color: "text.secondary" }}
    >
      <FormattedMessage defaultMessage="Skip for now" />
    </Button>
    <Button
      variant="contained"
      disabled={confirmDisabled}
      onClick={onConfirm}
      endIcon={<ArrowRight size={16} strokeWidth={1.85} />}
      sx={(theme) => ({
        borderRadius: RADIUS_INPUT,
        px: 2.5,
        py: 1,
        fontWeight: 560,
        letterSpacing: "-0.01em",
        whiteSpace: "nowrap",
        transition: cssTransition("transform", duration.instant),
        ...flatCtaShadowSx(theme),
        "&:active": { boxShadow: "none", transform: "scale(0.975)" },
      })}
    >
      <FormattedMessage defaultMessage="Looks good" />
    </Button>
  </Stack>
);

const MicMeterAlerts = ({
  startError,
  quietWarning,
  signalDetected,
}: {
  startError: string | null;
  quietWarning: boolean;
  signalDetected: boolean;
}) => (
  <>
    {startError && (
      <Alert
        severity="error"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
      >
        <FormattedMessage
          defaultMessage="Could not start the microphone test: {error}"
          values={{ error: startError }}
        />
      </Alert>
    )}
    {!startError && quietWarning && !signalDetected && (
      <Alert
        severity="warning"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
      >
        <FormattedMessage defaultMessage="No voice detected yet. Check that your microphone is unmuted or pick a different input device." />
      </Alert>
    )}
  </>
);

const MicMeterFooter = ({
  activeDeviceLabel,
  startError,
  onRetry,
}: {
  activeDeviceLabel?: string;
  startError: string | null;
  onRetry: () => void;
}) => (
  <Stack
    direction="row"
    spacing={1}
    sx={{ alignItems: "center", justifyContent: "space-between" }}
  >
    <Typography variant="caption" sx={{ color: "text.secondary" }} noWrap>
      {activeDeviceLabel ?? (
        <FormattedMessage defaultMessage="Default system microphone" />
      )}
    </Typography>
    {startError && (
      <Button
        size="small"
        variant="text"
        startIcon={<RefreshCw size={13} strokeWidth={1.9} />}
        onClick={onRetry}
      >
        <FormattedMessage defaultMessage="Retry" />
      </Button>
    )}
  </Stack>
);

const MicCheckStage = ({
  showMicSelector,
  preferredMicrophone,
  onDevicesKnown,
  onMicSelected,
  isDark,
  isStarting,
  signalDetected,
  isRecording,
  startError,
  peakPercent,
  audioLevels,
  activeDeviceLabel,
  quietWarning,
  onRetry,
}: {
  showMicSelector: boolean;
  preferredMicrophone: string | null;
  onDevicesKnown: (devices: MicrophoneOption[]) => void;
  onMicSelected: () => void;
  isDark: boolean;
  isStarting: boolean;
  signalDetected: boolean;
  isRecording: boolean;
  startError: string | null;
  peakPercent: number;
  audioLevels: number[];
  activeDeviceLabel?: string;
  quietWarning: boolean;
  onRetry: () => void;
}) => {
  if (showMicSelector) {
    return (
      <Stack spacing={2.25} sx={{ width: "100%", maxWidth: 400 }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Choose a different microphone" />
        </Typography>
        <MicrophoneSelector
          value={preferredMicrophone}
          onChange={setOnboardingPreferredMicrophone}
          onDevicesKnown={onDevicesKnown}
        />
        <Stack direction="row" sx={{ justifyContent: "flex-end" }}>
          <Button
            variant="contained"
            onClick={onMicSelected}
            endIcon={<Check size={16} strokeWidth={2.1} />}
            sx={{ borderRadius: RADIUS_INPUT }}
          >
            <FormattedMessage defaultMessage="Use this mic" />
          </Button>
        </Stack>
      </Stack>
    );
  }

  const meterBorder = isDark ? hairline.dark(0.09) : hairline.light(0.085);
  return (
    <Stack spacing={2} sx={{ width: "100%", maxWidth: 400 }}>
      <Stack
        spacing={2.25}
        sx={{
          p: 2.5,
          borderRadius: RADIUS_CARD,
          bgcolor: isDark ? highlight(0.03) : highlight(0.88),
          border: meterBorder,
        }}
      >
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <MicStatusLine
            isStarting={isStarting}
            signalDetected={signalDetected}
            isRecording={isRecording}
            startError={startError}
          />
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
              fontFamily: "var(--font-data)",
              fontVariantNumeric: "tabular-nums",
              fontSize: "0.75rem",
            }}
          >
            {isRecording ? `${peakPercent}%` : "0%"}
          </Typography>
        </Stack>
        <PrecisionLevelMeter
          levels={audioLevels}
          active={isRecording}
          signalDetected={signalDetected}
          isDark={isDark}
        />
        <Box sx={{ pt: 0.5, borderTop: meterBorder }}>
          <Box sx={{ pt: 1.5 }}>
            <MicMeterFooter
              activeDeviceLabel={activeDeviceLabel}
              startError={startError}
              onRetry={onRetry}
            />
          </Box>
        </Box>
      </Stack>
      <MicMeterAlerts
        startError={startError}
        quietWarning={quietWarning}
        signalDetected={signalDetected}
      />
    </Stack>
  );
};

const useMicCheckModel = () => {
  const [showMicSelector, setShowMicSelector] = useState(false);
  const [devices, setDevices] = useState<MicrophoneOption[] | null>(null);
  const [signalDetected, setSignalDetected] = useState(false);
  const [quietWarning, setQuietWarning] = useState(false);
  const preferredMicrophone = useAppStore(
    (state) => state.onboarding.preferredMicrophone,
  );
  const audioLevels = useAppStore((state) => state.audioLevels);
  const recording = useMicCheckRecording(preferredMicrophone);
  const isRecording = recording.recordingState === "recording";

  const activeDevice = useMemo(() => {
    if (!devices?.length) return null;
    if (preferredMicrophone) {
      return devices.find((d) => d.value === preferredMicrophone) ?? null;
    }
    return devices.find((d) => d.isDefault) ?? devices[0] ?? null;
  }, [devices, preferredMicrophone]);

  const peakPercent = useMemo(() => {
    if (!audioLevels.length) return 0;
    return Math.round(Math.max(0, Math.min(1, Math.max(...audioLevels))) * 100);
  }, [audioLevels]);

  useEffect(() => {
    setSignalDetected(false);
    setQuietWarning(false);
    if (!showMicSelector) void recording.startRecording();
    return () => {
      void recording.stopRecording();
    };
  }, [showMicSelector, preferredMicrophone]);

  useEffect(() => {
    if (isRecording && audioLevels.some((l) => l >= SIGNAL_THRESHOLD)) {
      setSignalDetected(true);
      setQuietWarning(false);
    }
  }, [audioLevels, isRecording]);

  useEffect(() => {
    if (!isRecording || signalDetected) return;
    const timer = window.setTimeout(
      () => setQuietWarning(true),
      QUIET_HINT_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [isRecording, signalDetected]);

  return {
    ...recording,
    showMicSelector,
    setShowMicSelector,
    devices,
    setDevices,
    signalDetected,
    setSignalDetected,
    quietWarning,
    setQuietWarning,
    preferredMicrophone,
    audioLevels,
    isRecording,
    activeDevice,
    peakPercent,
  };
};

const MicCheckFormAlerts = ({
  isBluetooth,
  noDevices,
  showHint,
  isDark,
}: {
  isBluetooth: boolean;
  noDevices: boolean;
  showHint: boolean;
  isDark: boolean;
}) => (
  <>
    {isBluetooth && (
      <Alert
        severity="info"
        sx={{
          boxShadow: "none",
          borderRadius: RADIUS_INPUT,
          bgcolor: "transparent",
          color: "text.secondary",
          border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
          "& .MuiAlert-icon": { color: "text.secondary" },
        }}
      >
        <FormattedMessage defaultMessage="Bluetooth headsets can pause briefly before capturing audio. A wired or built-in mic usually responds faster." />
      </Alert>
    )}
    {noDevices && (
      <Alert
        severity="warning"
        sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
      >
        <FormattedMessage defaultMessage="No microphones were detected. Connect an input device, then select Try another mic to refresh." />
      </Alert>
    )}
    {showHint && (
      <Typography variant="caption" sx={{ color: "text.secondary" }}>
        <FormattedMessage defaultMessage="Speaking above the baseline enables Looks good. You can also skip this check." />
      </Typography>
    )}
  </>
);

export const MicCheckForm = () => {
  const isDark = useIsDarkMode();
  const m = useMicCheckModel();
  const isStopping = m.recordingState === "stopping";
  const confirmDisabled =
    isStopping ||
    !m.signalDetected ||
    Boolean(m.startError) ||
    m.showMicSelector;

  const handleChangeMic = async () => {
    trackButtonClick("onboarding_try_another_mic");
    await m.stopRecording();
    m.setShowMicSelector(true);
  };
  const handleRetry = async () => {
    trackButtonClick("onboarding_mic_check_retry");
    m.setQuietWarning(false);
    m.setSignalDetected(false);
    await m.stopRecording();
    void m.startRecording();
  };
  const handleConfirm = async () => {
    trackButtonClick("onboarding_mic_looks_good");
    await m.stopRecording();
    goToOnboardingPage("tutorial");
  };
  const handleSkip = async () => {
    trackButtonClick("onboarding_mic_check_skip");
    await m.stopRecording();
    goToOnboardingPage("tutorial", "skip");
  };

  const actions = (
    <MicCheckActions
      isStopping={isStopping}
      confirmDisabled={confirmDisabled}
      onSkip={() => void handleSkip()}
      onConfirm={() => void handleConfirm()}
    />
  );

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={actions}
      hideActionsBelowMd
    >
      <Stack spacing={2.5}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Test your microphone" />}
          subtitle={
            <FormattedMessage defaultMessage="Say a quick sentence to verify your input picks up speech cleanly." />
          }
        />
        <MicCheckFormAlerts
          isBluetooth={Boolean(m.activeDevice?.bluetooth)}
          noDevices={
            m.devices !== null && m.devices.length === 0 && !m.showMicSelector
          }
          showHint={!m.signalDetected && !m.startError}
          isDark={isDark}
        />
        {!m.showMicSelector && (
          <Box>
            <Button
              size="small"
              variant="text"
              disabled={isStopping}
              onClick={() => void handleChangeMic()}
              sx={{ ml: -0.75, px: 0.75, color: "text.secondary" }}
            >
              <FormattedMessage defaultMessage="Try another mic" />
            </Button>
          </Box>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      flex={[0.98, 1.02]}
      left={form}
      right={
        <MicCheckStage
          showMicSelector={m.showMicSelector}
          preferredMicrophone={m.preferredMicrophone}
          onDevicesKnown={m.setDevices}
          onMicSelected={() => {
            trackButtonClick("onboarding_use_this_mic");
            m.setShowMicSelector(false);
          }}
          isDark={isDark}
          isStarting={m.recordingState === "starting"}
          signalDetected={m.signalDetected}
          isRecording={m.isRecording}
          startError={m.startError}
          peakPercent={m.peakPercent}
          audioLevels={m.audioLevels}
          activeDeviceLabel={m.activeDevice?.label}
          quietWarning={m.quietWarning}
          onRetry={() => void handleRetry()}
        />
      }
      narrowActions={actions}
      stackBelowMd
    />
  );
};
