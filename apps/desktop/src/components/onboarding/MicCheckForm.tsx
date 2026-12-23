import { RADIUS_INPUT } from "../../styles/radii";
import { ArrowRight, Check, Mic, RefreshCw, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Skeleton,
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
import { highlight, ink } from "../../styles/palette";
import { flatCtaShadowSx, hairline } from "../../styles/shadows";
import { commands } from "@maus-inc/desktop-native-apis";
import { subscribeDeviceChange } from "../../utils/device-change.utils";
import { trackButtonClick } from "../../utils/analytics.utils";
import { AudioWaveform } from "../common/AudioWaveform";
import {
  MicrophoneSelector,
  type MicrophoneOption,
} from "../microphone/MicrophoneSelector";
import {
  getOnboardingPrimaryButtonSx,
  getOnboardingStageCardSx,
  getOnboardingStageSecondaryButtonSx,
} from "./onboarding-styles";
import {
  BackButton,
  DualPaneLayout,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";
import { useMicCheckRecording } from "./useMicCheckRecording";

const SIGNAL_THRESHOLD = 0.08;
const QUIET_HINT_DELAY_MS = 4_000;

const getTickColor = (isMajor: boolean, isDark: boolean): string => {
  if (isMajor) {
    return isDark ? highlight(0.2) : ink(0.2);
  }
  return isDark ? highlight(0.1) : ink(0.1);
};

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
        <Skeleton
          variant="circular"
          width={14}
          height={14}
          aria-hidden="true"
        />
        <Typography variant="body2" sx={{ fontWeight: 520 }}>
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
        <Check size={15} strokeWidth={1.9} aria-hidden="true" />
        <Typography variant="body2" sx={{ fontWeight: 560 }}>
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
        <TriangleAlert size={15} strokeWidth={1.9} aria-hidden="true" />
        <Typography variant="body2" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Unavailable" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Typography
      variant="body2"
      sx={{ fontWeight: 520, color: "text.secondary" }}
    >
      <FormattedMessage defaultMessage="Do the waves respond to your voice?" />
    </Typography>
  );
};

const MicCheckActions = ({
  isStopping,
  confirmDisabled,
  isDark,
  onSkip,
  onConfirm,
}: {
  isStopping: boolean;
  confirmDisabled: boolean;
  isDark: boolean;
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
      endIcon={<ArrowRight size={16} strokeWidth={1.9} />}
      sx={(theme) => getOnboardingPrimaryButtonSx(isDark, theme)}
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
  const wellBg = isDark ? highlight(0.025) : ink(0.02);
  return (
    <Box
      sx={{
        px: 2,
        py: 3,
        position: "relative",
        overflow: "hidden",
        borderRadius: RADIUS_INPUT,
        bgcolor: wellBg,
        border: isDark ? hairline.dark(0.06) : hairline.light(0.05),
      }}
    >
      {/* Delicate acoustic centerline reticle */}
      <Box
        aria-hidden="true"
        sx={{
          position: "absolute",
          left: 20,
          right: 20,
          top: "50%",
          height: "1px",
          borderTop: `1px dashed ${isDark ? highlight(0.085) : ink(0.085)}`,
          pointerEvents: "none",
        }}
      />
      {/* Precision baseline calibration ticks */}
      <Box
        aria-hidden="true"
        sx={{
          position: "absolute",
          bottom: 10,
          left: 20,
          right: 20,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-end",
          pointerEvents: "none",
        }}
      >
        {Array.from({ length: 17 }, (_, i) => {
          const isMajor = i % 4 === 0;
          return (
            <Box
              key={i}
              sx={{
                width: "1px",
                height: isMajor ? "8px" : "4px",
                bgcolor: getTickColor(isMajor, isDark),
              }}
            />
          );
        })}
      </Box>
      <Box
        sx={{
          position: "relative",
          width: "100%",
          height: 156,
          display: "flex",
          alignItems: "center",
          maskImage:
            "linear-gradient(90deg, transparent 0%, #000 14%, #000 86%, transparent 100%)",
          WebkitMaskImage:
            "linear-gradient(90deg, transparent 0%, #000 14%, #000 86%, transparent 100%)",
        }}
      >
        <AudioWaveform
          levels={audioLevels}
          active={isRecording}
          processing={isStarting || (!isRecording && !startError)}
          width={320}
          height={96}
          strokeWidth={1.85}
          strokeColor={
            signalDetected
              ? theme.vars?.palette.success.main
              : theme.vars?.palette.primary.main
          }
          style={{ width: "100%", height: "100%" }}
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
        endIcon={<Check size={16} strokeWidth={1.9} />}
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
  isDark,
  onRetry,
  onChangeMic,
}: {
  activeDeviceLabel?: string;
  startError: string | null;
  isStopping: boolean;
  isDark: boolean;
  onRetry: () => void;
  onChangeMic: () => void;
}) => (
  <Stack
    direction="row"
    spacing={1.5}
    sx={{ alignItems: "center", justifyContent: "space-between", pt: 0.5 }}
  >
    <Stack
      direction="row"
      spacing={0.75}
      sx={{ alignItems: "center", minWidth: 0, color: "text.secondary" }}
    >
      <Mic size={13} strokeWidth={1.9} aria-hidden="true" />
      <Typography variant="labelSmall" noWrap sx={{ fontWeight: 400 }}>
        {activeDeviceLabel ?? (
          <FormattedMessage defaultMessage="Default system microphone" />
        )}
      </Typography>
    </Stack>

    <Stack direction="row" spacing={0.75} sx={{ flexShrink: 0 }}>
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
        variant="outlined"
        disabled={isStopping}
        onClick={onChangeMic}
        sx={getOnboardingStageSecondaryButtonSx(isDark)}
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
    ...getOnboardingStageCardSx(isDark),
    p: 2.5,
    maxWidth: 440,
    width: "100%",
  };

  if (showMicSelector) {
    return (
      <MicSelectorCard
        cardSx={{ ...cardSx, p: 3.5 }}
        preferredMicrophone={preferredMicrophone}
        onDevicesKnown={onDevicesKnown}
        onMicSelected={onMicSelected}
      />
    );
  }

  return (
    <Stack spacing={2} sx={cardSx}>
      <Box
        role="status"
        aria-live="polite"
        aria-atomic="true"
        sx={{ display: "flex", justifyContent: "center", pt: 0.25 }}
      >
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
        isDark={isDark}
        onRetry={onRetry}
        onChangeMic={onChangeMic}
      />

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
    if (showMicSelector) return;
    let active = true;
    const refreshDevices = async () => {
      try {
        const result = await commands.listMicrophones();
        if (!active || !Array.isArray(result)) return;
        setDevices(
          result.map((device) => ({
            value: device.label,
            label: device.label,
            isDefault: device.isDefault,
            caution: device.caution,
            bluetooth: device.bluetooth,
          })),
        );
      } catch {
        // Leave devices as last known state; MicrophoneSelector surfaces errors when opened.
      }
    };
    void refreshDevices();
    const unsubscribe = subscribeDeviceChange(navigator.mediaDevices, () => {
      void refreshDevices();
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [showMicSelector]);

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
      isDark={isDark}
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
