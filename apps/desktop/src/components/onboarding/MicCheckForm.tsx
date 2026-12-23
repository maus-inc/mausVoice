import { RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import { ArrowRight, Check, Mic, RefreshCw, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Skeleton,
  Stack,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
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
import { commands } from "@maus-inc/desktop-native-apis";
import { subscribeDeviceChange } from "../../utils/device-change.utils";
import { trackButtonClick } from "../../utils/analytics.utils";
import {
  MicrophoneSelector,
  type MicrophoneOption,
} from "../microphone/MicrophoneSelector";
import {
  getOnboardingPrimaryButtonSx,
  getOnboardingStageCardSx,
  getOnboardingStageSecondaryButtonSx,
} from "./onboarding-styles";
import { getOnboardingStatusColors } from "./onboarding-styles";
import {
  BackButton,
  DualPaneLayout,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";
import { useMicCheckRecording } from "./useMicCheckRecording";

const SIGNAL_THRESHOLD = 0.08;
const QUIET_HINT_DELAY_MS = 4_000;
const METER_BAR_COUNT = 36;
const METER_ENVELOPE = Array.from({ length: METER_BAR_COUNT }, (_, i) => {
  const norm = Math.abs(
    (i - (METER_BAR_COUNT - 1) / 2) / ((METER_BAR_COUNT - 1) / 2),
  );
  const bell = Math.cos(norm * Math.PI * 0.48);
  const ripple = 0.72 + 0.28 * Math.sin(i * 1.15);
  return Math.max(0.18, bell * ripple);
});

const MicCardHeading = ({
  isStarting,
  signalDetected,
  startError,
}: {
  isStarting: boolean;
  signalDetected: boolean;
  startError: string | null;
}) => {
  const statusColors = getOnboardingStatusColors(useIsDarkMode());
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
        sx={{ alignItems: "center", color: statusColors.success }}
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
      <FormattedMessage defaultMessage="Listening" />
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

const MeterBar = ({
  index,
  pxHeight,
  isActiveBar,
  barBg,
  breathe,
  reducedMotion,
}: {
  index: number;
  pxHeight: number;
  isActiveBar: boolean;
  barBg: string;
  breathe: boolean;
  reducedMotion: boolean;
}) => {
  const scale = Math.max(0.08, Math.min(1, pxHeight / 148));
  return (
    <Box
      sx={{
        flex: "1 1 0",
        maxWidth: 5,
        minWidth: 2,
        height: "148px",
        borderRadius: RADIUS_PILL,
        bgcolor: barBg,
        opacity: isActiveBar ? 0.45 + METER_ENVELOPE[index] * 0.55 : 0.72,
        transformOrigin: "center",
        transform: `scaleY(${scale})`,
        "@keyframes micIdleWave": {
          "0%, 100%": {
            transform: `scaleY(${Math.max(0.06, scale * 0.65)})`,
          },
          "50%": {
            transform: `scaleY(${Math.min(0.45, scale * 1.45)})`,
          },
        },
        animation: breathe
          ? `micIdleWave ${1.6 + (index % 5) * 0.22}s ${(index * 0.06).toFixed(2)}s ease-in-out infinite`
          : "none",
        transition: reducedMotion
          ? "none"
          : cssTransition(
              "transform, background-color, opacity",
              duration.fast,
            ),
        "@media (forced-colors: active)": {
          border: isActiveBar ? "2px solid Highlight" : "1px solid CanvasText",
        },
      }}
    />
  );
};

const CalibrationTicks = ({ isDark }: { isDark: boolean }) => (
  <Box
    aria-hidden="true"
    sx={{
      width: "100%",
      maxWidth: 360,
      display: "flex",
      justifyContent: "space-between",
      alignItems: "flex-end",
    }}
  >
    {Array.from({ length: 17 }, (_, i) => {
      const isMajor = i % 4 === 0;
      return (
        <Box
          key={i}
          sx={{
            width: "1px",
            height: isMajor ? "9px" : "4px",
            bgcolor: isMajor
              ? isDark
                ? highlight(0.24)
                : ink(0.22)
              : isDark
                ? highlight(0.1)
                : ink(0.1),
            "@media (forced-colors: active)": {
              borderLeft: isMajor
                ? "1px solid CanvasText"
                : "1px solid GrayText",
            },
          }}
        />
      );
    })}
  </Box>
);

const resolveMeterA11y = ({
  energy,
  isRecording,
  isStarting,
  startError,
  intl,
}: {
  energy: number;
  isRecording: boolean;
  isStarting: boolean;
  startError: string | null;
  intl: ReturnType<typeof useIntl>;
}) => {
  if (startError) {
    return {
      percent: 0,
      valueText: intl.formatMessage({
        defaultMessage: "Unavailable",
      }),
    };
  }
  if (!isRecording || isStarting) {
    return {
      percent: 0,
      valueText: intl.formatMessage({
        defaultMessage: "Waiting for microphone",
      }),
    };
  }
  const percent = Math.round(energy * 100);
  return { percent, valueText: `${percent}%` };
};

const computeMeterLevels = ({
  audioLevels,
  isRecording,
  isStarting,
  startError,
}: {
  audioLevels: number[];
  isRecording: boolean;
  isStarting: boolean;
  startError: string | null;
}) => {
  const peak = audioLevels.reduce((max, v) => (v > max ? v : max), 0);
  const avg =
    audioLevels.length > 0
      ? audioLevels.reduce((sum, v) => sum + v, 0) / audioLevels.length
      : 0;
  const energy = Math.min(
    1,
    Math.sqrt(Math.max(0, avg * 0.9 + peak * 0.85)) * 1.4,
  );
  const barHeights = METER_ENVELOPE.map((shape, index) => {
    if (startError) return Math.round(6 + shape * 10);
    if (!isRecording || isStarting) return Math.round(8 + shape * 34);
    const sampleIdx =
      audioLevels.length > 0
        ? Math.floor((index / METER_BAR_COUNT) * audioLevels.length)
        : -1;
    const rawSample = sampleIdx >= 0 ? (audioLevels[sampleIdx] ?? 0) : 0;
    const barEnergy = Math.min(1, Math.max(energy * 0.68, rawSample * 1.8));
    return Math.round(10 + shape * (24 + barEnergy * 108));
  });
  return { energy, barHeights };
};

const AcousticBarMeter = ({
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
  const intl = useIntl();
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const { energy, barHeights } = computeMeterLevels({
    audioLevels,
    isRecording,
    isStarting,
    startError,
  });

  const activeColor = signalDetected
    ? "success.main"
    : isDark
      ? highlight(0.88)
      : ink(0.84);
  const restingColor = startError
    ? isDark
      ? highlight(0.16)
      : ink(0.16)
    : isDark
      ? highlight(0.28)
      : ink(0.22);
  const isActiveBar =
    isRecording && !startError && (energy > 0.04 || signalDetected);
  const breathe = isRecording && !startError && !isActiveBar && !reducedMotion;
  const meter = resolveMeterA11y({
    energy,
    isRecording,
    isStarting,
    startError,
    intl,
  });

  return (
    <Stack spacing={2.5} sx={{ width: "100%", alignItems: "center", py: 3 }}>
      <Box
        role="meter"
        aria-label={intl.formatMessage({
          defaultMessage: "Microphone input level",
        })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={meter.percent}
        aria-valuetext={meter.valueText}
        sx={{
          width: "100%",
          maxWidth: 360,
          height: 152,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "4px",
        }}
      >
        {barHeights.map((pxHeight, index) => (
          <MeterBar
            key={index}
            index={index}
            pxHeight={pxHeight}
            isActiveBar={isActiveBar}
            barBg={isActiveBar ? activeColor : restingColor}
            breathe={breathe}
            reducedMotion={reducedMotion}
          />
        ))}
      </Box>

      {/* Precision acoustic calibration ticks */}
      <CalibrationTicks isDark={isDark} />
    </Stack>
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
    sx={{
      alignItems: "center",
      justifyContent: "space-between",
      pt: 2,
      borderTop: isDark ? hairline.dark(0.08) : hairline.light(0.08),
    }}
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
    <Stack
      spacing={2.5}
      sx={{ width: "100%", maxWidth: 420, alignItems: "center" }}
    >
      <Box
        role="status"
        aria-live="polite"
        aria-atomic="true"
        sx={{ display: "flex", justifyContent: "center" }}
      >
        <MicCardHeading
          isStarting={isStarting}
          signalDetected={signalDetected}
          startError={startError}
        />
      </Box>
      <AcousticBarMeter
        audioLevels={audioLevels}
        isRecording={isRecording}
        isStarting={isStarting}
        startError={startError}
        signalDetected={signalDetected}
        isDark={isDark}
      />
      <Box sx={{ width: "100%", maxWidth: 360 }}>
        <MicCardFooter
          activeDeviceLabel={activeDeviceLabel}
          startError={startError}
          isStopping={isStopping}
          isDark={isDark}
          onRetry={onRetry}
          onChangeMic={onChangeMic}
        />
      </Box>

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
