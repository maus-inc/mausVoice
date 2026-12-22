import { RADIUS_CARD, RADIUS_INPUT } from "../../styles/radii";
import { ArrowRight, Check, Mic, RefreshCw, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Stack,
  Typography,
  useTheme,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  goToOnboardingPage,
  setOnboardingPreferredMicrophone,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useAppStore } from "../../store";
import { cssTransition, duration } from "../../styles/motion";
import { ink } from "../../styles/palette";
import { flatCtaShadowSx, hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import { AudioWaveform } from "../common/AudioWaveform";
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

const MicCardHeading = ({
  isStarting,
  signalDetected,
  startError,
}: {
  isStarting: boolean;
  signalDetected: boolean;
  startError: string | null;
}) => {
  if (isStarting) {
    return (
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", color: "text.secondary" }}
      >
        <CircularProgress size={14} aria-hidden="true" />
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          <FormattedMessage defaultMessage="Opening microphone..." />
        </Typography>
      </Stack>
    );
  }
  if (signalDetected) {
    return (
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <Check size={16} strokeWidth={2.2} aria-hidden="true" />
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          <FormattedMessage defaultMessage="Signal detected" />
        </Typography>
      </Stack>
    );
  }
  if (startError) {
    return (
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: "error.main" }}
      >
        <TriangleAlert size={16} strokeWidth={2} aria-hidden="true" />
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          <FormattedMessage defaultMessage="Unavailable" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
      <FormattedMessage defaultMessage="Do the waves respond to your voice?" />
    </Typography>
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

const MicCheckAlerts = ({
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

const MicWaveformWell = ({
  audioLevels,
  isRecording,
  isStarting,
  startError,
  signalDetected,
  isDark,
}: {
  audioLevels: number[];
  isRecording: boolean;
  isStarting: boolean;
  startError: string | null;
  signalDetected: boolean;
  isDark: boolean;
}) => {
  const theme = useTheme();
  const canvasColor = theme.vars?.palette.background.default;
  const rail = isDark ? hairline.dark(0.1) : hairline.light(0.1);
  return (
    <Box
      sx={{
        py: 2.5,
        position: "relative",
        overflow: "hidden",
        borderTop: rail,
        borderBottom: rail,
      }}
    >
      <Box
        sx={{
          position: "relative",
          width: "100%",
          height: 120,
          display: "flex",
          alignItems: "center",
        }}
      >
        <AudioWaveform
          levels={audioLevels}
          active={isRecording}
          processing={isStarting || (!isRecording && !startError)}
          width={280}
          height={84}
          strokeWidth={1.75}
          strokeColor={
            signalDetected
              ? theme.vars?.palette.success.main
              : theme.vars?.palette.primary.main
          }
          style={{ width: "100%", height: "100%" }}
        />
        <Box
          aria-hidden="true"
          sx={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: -1,
            right: -1,
            pointerEvents: "none",
            background: `linear-gradient(90deg, ${canvasColor} 0%, transparent 18%, transparent 82%, ${canvasColor} 100%)`,
          }}
        />
      </Box>
    </Box>
  );
};

const MicSelectorCard = ({
  cardSx,
  preferredMicrophone,
  onDevicesKnown,
  onMicSelected,
}: {
  cardSx: Record<string, unknown>;
  preferredMicrophone: string | null;
  onDevicesKnown: (devices: MicrophoneOption[]) => void;
  onMicSelected: () => void;
}) => (
  <Stack spacing={2.5} sx={cardSx}>
    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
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
        sx={(t) => ({
          borderRadius: RADIUS_INPUT,
          ...flatCtaShadowSx(t),
        })}
      >
        <FormattedMessage defaultMessage="Use this mic" />
      </Button>
    </Stack>
  </Stack>
);

const MicCardFooter = ({
  activeDeviceLabel,
  startError,
  isStopping,
  onRetry,
  onChangeMic,
}: {
  activeDeviceLabel?: string;
  startError: string | null;
  isStopping: boolean;
  onRetry: () => void;
  onChangeMic: () => void;
}) => (
  <Stack
    direction="row"
    spacing={1.5}
    sx={{ alignItems: "center", justifyContent: "space-between" }}
  >
    <Stack
      direction="row"
      spacing={0.75}
      sx={{ alignItems: "center", minWidth: 0, color: "text.secondary" }}
    >
      <Mic size={13} strokeWidth={1.85} aria-hidden="true" />
      <Typography variant="caption" noWrap>
        {activeDeviceLabel ?? (
          <FormattedMessage defaultMessage="Default system microphone" />
        )}
      </Typography>
    </Stack>

    <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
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
      <Button
        size="small"
        variant="text"
        disabled={isStopping}
        onClick={onChangeMic}
        sx={{ color: "text.primary", fontWeight: 540 }}
      >
        <FormattedMessage defaultMessage="Try another mic" />
      </Button>
    </Stack>
  </Stack>
);

const MicCheckCard = ({
  showMicSelector,
  preferredMicrophone,
  onDevicesKnown,
  onMicSelected,
  onChangeMic,
  isStopping,
  isDark,
  isStarting,
  signalDetected,
  isRecording,
  startError,
  audioLevels,
  activeDeviceLabel,
  quietWarning,
  onRetry,
}: {
  showMicSelector: boolean;
  preferredMicrophone: string | null;
  onDevicesKnown: (devices: MicrophoneOption[]) => void;
  onMicSelected: () => void;
  onChangeMic: () => void;
  isStopping: boolean;
  isDark: boolean;
  isStarting: boolean;
  signalDetected: boolean;
  isRecording: boolean;
  startError: string | null;
  audioLevels: number[];
  activeDeviceLabel?: string;
  quietWarning: boolean;
  onRetry: () => void;
}) => {
  const cardSx = {
    bgcolor: "level1",
    borderRadius: RADIUS_CARD,
    border: isDark ? hairline.dark(0.08) : hairline.light(0.07),
    boxShadow: isDark
      ? `0 18px 40px -24px ${ink(0.75)}`
      : `0 16px 36px -24px ${ink(0.16)}`,
    p: 3.5,
    maxWidth: 420,
    width: "100%",
  };

  if (showMicSelector) {
    return (
      <MicSelectorCard
        cardSx={cardSx}
        preferredMicrophone={preferredMicrophone}
        onDevicesKnown={onDevicesKnown}
        onMicSelected={onMicSelected}
      />
    );
  }

  return (
    <Stack spacing={2} sx={{ width: "100%", maxWidth: 440, px: 1.5, py: 2 }}>
      <Stack spacing={2.25}>
        <Box sx={{ display: "flex", justifyContent: "center" }}>
          <MicCardHeading
            isStarting={isStarting}
            signalDetected={signalDetected}
            startError={startError}
          />
        </Box>
        <MicWaveformWell
          audioLevels={audioLevels}
          isRecording={isRecording}
          isStarting={isStarting}
          startError={startError}
          signalDetected={signalDetected}
          isDark={isDark}
        />
        <MicCardFooter
          activeDeviceLabel={activeDeviceLabel}
          startError={startError}
          isStopping={isStopping}
          onRetry={onRetry}
          onChangeMic={onChangeMic}
        />
      </Stack>

      <MicCheckAlerts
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
  };
};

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
            <FormattedMessage defaultMessage="Say something and watch the waves respond to your voice." />
          }
        />
        {Boolean(m.activeDevice?.bluetooth) && (
          <Alert
            severity="info"
            sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
          >
            <FormattedMessage defaultMessage="Bluetooth headsets can pause briefly before capturing audio. A wired or built-in mic usually responds faster." />
          </Alert>
        )}
        {m.devices !== null && m.devices.length === 0 && !m.showMicSelector && (
          <Alert
            severity="warning"
            sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
          >
            <FormattedMessage defaultMessage="No microphones were detected. Connect an input device, then select Try another mic to refresh." />
          </Alert>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      flex={[0.92, 1.08]}
      left={form}
      right={
        <MicCheckCard
          showMicSelector={m.showMicSelector}
          preferredMicrophone={m.preferredMicrophone}
          onDevicesKnown={m.setDevices}
          onMicSelected={() => {
            trackButtonClick("onboarding_use_this_mic");
            m.setShowMicSelector(false);
          }}
          onChangeMic={() => void handleChangeMic()}
          isStopping={isStopping}
          isDark={isDark}
          isStarting={m.recordingState === "starting"}
          signalDetected={m.signalDetected}
          isRecording={m.isRecording}
          startError={m.startError}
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
