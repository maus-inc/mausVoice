import { ArrowRight, Check, Mic, RefreshCw, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Stack,
  Typography,
  useTheme,
} from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage } from "react-intl";
import {
  goToOnboardingPage,
  setOnboardingPreferredMicrophone,
} from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { produceAppState, useAppStore } from "../../store";
import { hairline, premiumSurface } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import { isLocalDataClearRequested } from "../../utils/local-data-write-gate";
import {
  stopAdmittedRecording,
  type NativeRecordingHandle,
} from "../../utils/native-recording-session";
import { AudioWaveform } from "../common/AudioWaveform";
import {
  MicrophoneSelector,
  type MicrophoneOption,
} from "../microphone/MicrophoneSelector";
import {
  runGuardedRecordingStart,
  subscribeRecordingAbortForClear,
} from "../root/recording-start-gate";
import {
  BackButton,
  DualPaneLayout,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";

type RecordingState = "idle" | "starting" | "recording" | "stopping";

const SIGNAL_THRESHOLD = 0.08;
const QUIET_HINT_DELAY_MS = 4_000;

const useMicCheckRecording = (preferredMicrophone: string | null) => {
  const [recordingState, setRecordingState] = useState<RecordingState>("idle");
  const [startError, setStartError] = useState<string | null>(null);
  const overlayPhase = useAppStore((state) => state.overlayPhase);
  const isGlobalRecording =
    overlayPhase === "recording" || overlayPhase === "loading";
  const isRecording = recordingState === "recording";
  const isStarting = recordingState === "starting";
  const mountedRef = useRef(true);
  const opIdRef = useRef(0);
  const recordingStateRef = useRef(recordingState);
  const handleRef = useRef<NativeRecordingHandle | null>(null);
  recordingStateRef.current = recordingState;

  const setSyncedRecordingState = useCallback((next: RecordingState) => {
    recordingStateRef.current = next;
    if (mountedRef.current) {
      setRecordingState(next);
    }
  }, []);

  const startRecording = useCallback(() => {
    if (mountedRef.current) {
      setStartError(null);
    }
    return runGuardedRecordingStart({
      isBlocked: () =>
        isGlobalRecording || recordingStateRef.current !== "idle",
      ownership: {
        isMounted: () => mountedRef.current,
        currentOpId: () => opIdRef.current,
      },
      opIdRef,
      handleRef,
      preferredMicrophone,
      setState: setSyncedRecordingState,
      onError: (error) => {
        console.error("Failed to start recording", error);
        if (mountedRef.current) {
          setStartError(error instanceof Error ? error.message : String(error));
        }
      },
    });
  }, [isGlobalRecording, preferredMicrophone, setSyncedRecordingState]);

  const stopRecording = useCallback(async () => {
    const currentState = recordingStateRef.current;
    if (currentState !== "recording" && currentState !== "starting") {
      return;
    }

    opIdRef.current += 1;
    setSyncedRecordingState("stopping");

    // Stop the recording this form admitted. A global stop would reach whatever
    // session is current, which a later start may own. The admission is retained
    // before capture starts, so this reaches the device even while the start reply
    // is still pending; the bumped op id keeps a late reply from publishing over
    // the stop.
    const handle = handleRef.current;
    handleRef.current = null;
    try {
      await stopAdmittedRecording(handle);
    } catch (error) {
      console.error("Failed to stop recording", error);
    } finally {
      setSyncedRecordingState("idle");
      if (!isLocalDataClearRequested()) {
        produceAppState((draft) => {
          draft.audioLevels = [];
        });
      }
    }
  }, [setSyncedRecordingState]);

  const stopRecordingRef = useRef(stopRecording);
  useEffect(() => {
    stopRecordingRef.current = stopRecording;
  }, [stopRecording]);

  useEffect(() => {
    mountedRef.current = true;
    const unsubscribeClear = subscribeRecordingAbortForClear(
      () =>
        recordingStateRef.current === "starting" ||
        recordingStateRef.current === "recording",
      () => stopRecordingRef.current(),
    );
    return () => {
      mountedRef.current = false;
      unsubscribeClear();
    };
  }, []);

  useEffect(() => {
    if (isGlobalRecording && (isRecording || isStarting)) {
      void stopRecording();
    }
  }, [isGlobalRecording, isRecording, isStarting, stopRecording]);

  return { recordingState, startError, startRecording, stopRecording };
};

export const MicCheckForm = () => {
  const theme = useTheme();
  const isDark = useIsDarkMode();

  const [showMicSelector, setShowMicSelector] = useState(false);
  const [devices, setDevices] = useState<MicrophoneOption[] | null>(null);
  const [signalDetected, setSignalDetected] = useState(false);
  const [quietWarning, setQuietWarning] = useState(false);

  const preferredMicrophone = useAppStore(
    (state) => state.onboarding.preferredMicrophone,
  );
  const audioLevels = useAppStore((state) => state.audioLevels);
  const { recordingState, startError, startRecording, stopRecording } =
    useMicCheckRecording(preferredMicrophone);
  const isRecording = recordingState === "recording";
  const isStarting = recordingState === "starting";

  const selectedDeviceIsBluetooth = useMemo(() => {
    if (!devices) return false;
    const match = preferredMicrophone
      ? devices.find((device) => device.value === preferredMicrophone)
      : devices.find((device) => device.isDefault);
    return Boolean(match?.bluetooth);
  }, [devices, preferredMicrophone]);

  const noDevicesDetected = devices !== null && devices.length === 0;

  useEffect(() => {
    setSignalDetected(false);
    setQuietWarning(false);
    if (!showMicSelector) {
      void startRecording();
    }

    return () => {
      void stopRecording();
    };
  }, [showMicSelector, preferredMicrophone]);

  useEffect(() => {
    if (!isRecording) return;
    if (audioLevels.some((level) => level >= SIGNAL_THRESHOLD)) {
      setSignalDetected(true);
      setQuietWarning(false);
    }
  }, [audioLevels, isRecording]);

  useEffect(() => {
    if (!isRecording || signalDetected) return;
    const timer = window.setTimeout(() => {
      setQuietWarning(true);
    }, QUIET_HINT_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isRecording, signalDetected]);

  const handleChangeMicrophone = async () => {
    trackButtonClick("onboarding_try_another_mic");
    await stopRecording();
    setShowMicSelector(true);
  };

  const handleMicSelected = () => {
    trackButtonClick("onboarding_use_this_mic");
    setShowMicSelector(false);
  };

  const handleRetry = async () => {
    trackButtonClick("onboarding_mic_check_retry");
    setQuietWarning(false);
    setSignalDetected(false);
    await stopRecording();
    void startRecording();
  };

  const handleConfirm = async () => {
    trackButtonClick("onboarding_mic_looks_good");
    await stopRecording();
    goToOnboardingPage("tutorial");
  };

  const handleSkip = async () => {
    trackButtonClick("onboarding_mic_check_skip");
    await stopRecording();
    goToOnboardingPage("tutorial", "skip");
  };

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <Button
          variant="text"
          disabled={recordingState === "stopping"}
          onClick={() => void handleSkip()}
          sx={{ color: "text.secondary" }}
        >
          <FormattedMessage defaultMessage="Skip for now" />
        </Button>
      }
    >
      <Stack spacing={2.25}>
        <OnboardingFormHeader
          title={<FormattedMessage defaultMessage="Test your microphone" />}
          subtitle={
            <FormattedMessage defaultMessage="Say a quick sentence and watch the waveform react to confirm the right input is active." />
          }
        />

        {selectedDeviceIsBluetooth && (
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
            <FormattedMessage defaultMessage="Bluetooth headsets can pause briefly before capturing audio. A wired or built-in mic usually responds faster." />
          </Alert>
        )}

        {noDevicesDetected && !showMicSelector && (
          <Alert severity="warning" sx={{ boxShadow: "none" }}>
            <FormattedMessage defaultMessage="No microphones were detected. Connect an input device, then select Try another mic to refresh." />
          </Alert>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  const statusChip = isStarting ? (
    <Chip
      size="small"
      icon={<CircularProgress size={11} aria-hidden="true" />}
      label={<FormattedMessage defaultMessage="Opening mic" />}
    />
  ) : signalDetected ? (
    <Chip
      size="small"
      color="success"
      icon={<Check size={12} strokeWidth={2.2} />}
      label={<FormattedMessage defaultMessage="Signal detected" />}
    />
  ) : isRecording ? (
    <Chip
      size="small"
      icon={<Mic size={12} strokeWidth={1.9} />}
      label={<FormattedMessage defaultMessage="Listening for audio" />}
    />
  ) : startError ? (
    <Chip
      size="small"
      color="error"
      icon={<TriangleAlert size={12} strokeWidth={2} />}
      label={<FormattedMessage defaultMessage="Unavailable" />}
    />
  ) : null;

  const rightContent = (
    <Stack
      spacing={2.5}
      sx={{
        bgcolor: "background.default",
        border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
        boxShadow: isDark
          ? premiumSurface.dark.rest
          : premiumSurface.light.rest,
        borderRadius: 3,
        p: { xs: 2.5, sm: 3.5 },
        width: "100%",
        maxWidth: 420,
      }}
    >
      {showMicSelector ? (
        <>
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            <FormattedMessage defaultMessage="Choose a different microphone" />
          </Typography>
          <MicrophoneSelector
            value={preferredMicrophone}
            onChange={(value) => {
              setOnboardingPreferredMicrophone(value);
            }}
            onDevicesKnown={setDevices}
          />
          <Stack direction="row" sx={{ justifyContent: "flex-end" }}>
            <Button
              variant="contained"
              onClick={handleMicSelected}
              endIcon={<Check size={16} strokeWidth={2.1} />}
            >
              <FormattedMessage defaultMessage="Use this mic" />
            </Button>
          </Stack>
        </>
      ) : (
        <>
          <Stack
            direction="row"
            spacing={1}
            sx={{ alignItems: "center", justifyContent: "space-between" }}
          >
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              <FormattedMessage defaultMessage="Do the waves respond to your voice?" />
            </Typography>
            {statusChip}
          </Stack>

          <Box
            sx={{
              bgcolor: "level2",
              borderRadius: 2.5,
              p: 2,
              position: "relative",
              overflow: "hidden",
            }}
          >
            <Box
              sx={{
                position: "relative",
                width: "100%",
                height: 84,
                display: "flex",
                alignItems: "center",
              }}
            >
              <AudioWaveform
                levels={audioLevels}
                active={isRecording}
                processing={isStarting}
                style={{ width: "100%", height: "100%" }}
              />
              <Box
                sx={{
                  position: "absolute",
                  top: 0,
                  bottom: 0,
                  left: -1,
                  right: -1,
                  pointerEvents: "none",
                  background: `linear-gradient(90deg, ${theme.vars?.palette.level2} 0%, transparent 18%, transparent 82%, ${theme.vars?.palette.level2} 100%)`,
                }}
              />
            </Box>
          </Box>

          {startError && (
            <Alert
              severity="error"
              sx={{ boxShadow: "none" }}
              action={
                <Button
                  color="inherit"
                  size="small"
                  startIcon={<RefreshCw size={13} strokeWidth={1.9} />}
                  onClick={() => void handleRetry()}
                >
                  <FormattedMessage defaultMessage="Retry" />
                </Button>
              }
            >
              <FormattedMessage
                defaultMessage="Could not start the microphone test: {error}"
                values={{ error: startError }}
              />
            </Alert>
          )}

          {!startError && quietWarning && !signalDetected && (
            <Alert severity="warning" sx={{ boxShadow: "none" }}>
              <FormattedMessage defaultMessage="No voice detected yet. Check that your microphone is unmuted or pick a different input device." />
            </Alert>
          )}

          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            sx={{ justifyContent: "flex-end", flexWrap: "wrap" }}
          >
            <Button
              variant="text"
              disabled={recordingState === "stopping"}
              onClick={() => void handleChangeMicrophone()}
            >
              <FormattedMessage defaultMessage="Try another mic" />
            </Button>
            <Button
              variant="contained"
              disabled={recordingState === "stopping"}
              onClick={() => void handleConfirm()}
              endIcon={<ArrowRight size={17} strokeWidth={1.9} />}
            >
              <FormattedMessage defaultMessage="Looks good" />
            </Button>
          </Stack>
        </>
      )}
    </Stack>
  );

  return (
    <DualPaneLayout
      flex={[1, 1.15]}
      left={form}
      right={rightContent}
      rightSx={{ bgcolor: "level1" }}
      stackBelowMd
    />
  );
};
