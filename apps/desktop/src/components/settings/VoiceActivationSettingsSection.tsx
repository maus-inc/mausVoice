import { invoke } from "@tauri-apps/api/core";
import {
  Eye,
  Gauge,
  HardDrive,
  MessageSquare,
  Mic,
  Play,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  Stack,
  TextField,
  Typography,
  type Theme,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";

import {
  clearVoiceActivationSamples,
  deleteVoiceActivationSample,
  loadVoiceActivationSampleAudio,
  recordVoiceActivationSample,
  setVoiceActivationAudibleFeedback,
  setVoiceActivationEnabled,
  setVoiceActivationRetainSamples,
  setVoiceActivationSensitivity,
  setVoiceActivationStartPhrase,
  setVoiceActivationStopPhrase,
  setVoiceActivationVisualFeedback,
  testVoiceActivationPhrase,
} from "../../actions/voice-activation.actions";
import { useAppStore } from "../../store";
import { getMyUserPreferences } from "../../utils/user.utils";
import type { AppState } from "../../state/app.state";
import {
  effectiveVoiceActivationStartPhrase,
  effectiveVoiceActivationStopPhrase,
  MAX_VOICE_ACTIVATION_SAMPLES,
  parseVoiceActivationSamples,
  validateVoiceActivationPhrases,
  type VoiceActivationPhraseError,
  type VoiceActivationSample,
  type VoiceActivationSampleKind,
} from "../../utils/voice-activation.utils";
import {
  settingsCardContentInset,
  settingsRowLeadingSlotFloor,
  settingGlyphProps,
} from "./setting-row-chassis";
import { SettingGroup, SettingRow, SettingToggleRow } from "./SettingRow";
import { SettingSelect } from "./SettingRowControls";

const SENSITIVITIES = ["low", "balanced", "high"] as const;

const PHRASE_ERROR_ID = "voice-activation-phrase-error";

/**
 * The row text lane: the card inset plus the leading slot and its gap. Sub
 * sections that sit between rows use it so their words line up with the row
 * titles instead of floating at the card edge.
 */
const rowTextInset = (theme: Theme): string =>
  `calc(${settingsCardContentInset(theme)} + ${settingsRowLeadingSlotFloor}px + ${theme.spacing(2)})`;

const useVoiceActivationStatus = (enabled: boolean): string => {
  const [status, setStatus] = useState("Disabled");
  useEffect(() => {
    if (!enabled) {
      setStatus("Disabled");
      return;
    }
    let active = true;
    const poll = () => {
      void invoke<string>("voice_activation_status")
        .then((next) => {
          if (active) setStatus(next);
        })
        .catch(() => {
          if (active) setStatus("Unavailable");
        });
    };
    poll();
    const id = setInterval(poll, 1_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [enabled]);
  return status;
};

type StatusLabel = (intl: IntlShape) => string;

const OFF_LABEL: StatusLabel = (intl) =>
  intl.formatMessage({ defaultMessage: "Off" });

/**
 * Each builder calls `formatMessage` with an inline descriptor so the build
 * injects an id. A shared descriptor object passed by reference gets no id and
 * throws at runtime.
 */
const STATUS_LABELS: Record<string, StatusLabel> = {
  Armed: (intl) => intl.formatMessage({ defaultMessage: "Listening" }),
  Dictating: (intl) => intl.formatMessage({ defaultMessage: "Dictating" }),
  Recovering: (intl) => intl.formatMessage({ defaultMessage: "Recovering" }),
  Unavailable: (intl) => intl.formatMessage({ defaultMessage: "Unavailable" }),
  Initialising: (intl) => intl.formatMessage({ defaultMessage: "Starting" }),
  WakeDetected: (intl) => intl.formatMessage({ defaultMessage: "Starting" }),
  Starting: (intl) => intl.formatMessage({ defaultMessage: "Starting" }),
  StopDetected: (intl) => intl.formatMessage({ defaultMessage: "Finalising" }),
  Finalising: (intl) => intl.formatMessage({ defaultMessage: "Finalising" }),
};

const getStatusLabel = (intl: IntlShape, status: string): string =>
  (STATUS_LABELS[status] ?? OFF_LABEL)(intl);

type StatusChipColor = "default" | "primary" | "success" | "error";

const STATUS_CHIP_COLOR: Record<string, StatusChipColor> = {
  Armed: "success",
  Dictating: "primary",
  Unavailable: "error",
};

/** The live state, shown on the group heading so it is visible without scrolling. */
const StatusChip = ({ status }: { status: string }) => {
  const intl = useIntl();
  return (
    <Chip
      size="small"
      color={STATUS_CHIP_COLOR[status] ?? "default"}
      label={getStatusLabel(intl, status)}
      role="status"
      aria-live="polite"
    />
  );
};

const getPhraseErrorMessage = (
  intl: IntlShape,
  value: VoiceActivationPhraseError,
): string => {
  switch (value) {
    case "empty-start":
      return intl.formatMessage({ defaultMessage: "Enter a start phrase." });
    case "empty-stop":
      return intl.formatMessage({ defaultMessage: "Enter a stop phrase." });
    case "no-letters":
      return intl.formatMessage({
        defaultMessage: "Use at least one letter or number in each phrase.",
      });
    case "same":
      return intl.formatMessage({
        defaultMessage: "The start and stop phrases must differ.",
      });
    case "too-short":
      return intl.formatMessage({
        defaultMessage: "Use at least two characters.",
      });
    case "too-long":
      return intl.formatMessage({
        defaultMessage: "Use 64 characters or fewer.",
      });
    default:
      return "";
  }
};

const useSyncedDraft = (value: string): [string, (next: string) => void] => {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  return [draft, setDraft];
};

const shouldShowPhraseError = (
  error: VoiceActivationPhraseError | null,
  start: string,
  stop: string,
): boolean => error !== null && start.length > 0 && stop.length > 0;

const runPractice = (
  kind: VoiceActivationSampleKind,
  phrase: string,
  retain: boolean,
) =>
  retain
    ? recordVoiceActivationSample(kind, phrase)
    : testVoiceActivationPhrase(phrase);

const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const isPracticeDisabled = (
  enabled: boolean,
  busy: boolean,
  phrase: string,
): boolean => enabled || busy || phrase.trim().length === 0;

const practiceButtonLabel = (intl: IntlShape, busy: boolean): string =>
  busy
    ? intl.formatMessage({ defaultMessage: "Testing..." })
    : intl.formatMessage({ defaultMessage: "Test" });

const practiceOutcomeText = (
  intl: IntlShape,
  outcome: { detected: boolean; heard: string },
): string => {
  if (outcome.detected) {
    return intl.formatMessage({
      defaultMessage: "Detected. This phrase works.",
    });
  }
  if (outcome.heard) {
    return intl.formatMessage(
      { defaultMessage: "Not detected. We heard: {heard}" },
      { heard: outcome.heard },
    );
  }
  return intl.formatMessage({
    defaultMessage: "Not detected. No speech was heard.",
  });
};

const PracticeResult = ({
  text,
  detected,
}: {
  text: string;
  detected: boolean;
}) => (
  <Typography
    variant="caption"
    role="status"
    sx={{ color: detected ? "success.main" : "text.secondary" }}
  >
    {text}
  </Typography>
);

const PracticeError = ({ message }: { message: string | null }) =>
  message ? (
    <Typography variant="caption" color="error" role="alert">
      {message}
    </Typography>
  ) : null;

type PhrasePracticeProps = {
  kind: VoiceActivationSampleKind;
  phrase: string;
  /** True while voice activation is on: the worker owns the microphone then. */
  enabled: boolean;
  /** When on, a practice clip is saved for replay; when off it is transient. */
  retain: boolean;
};

/**
 * Records a short clip and reports whether the phrase was recognised, so the
 * user can confirm it works with their voice and accent before enabling. This
 * is the one place a phrase is tested; saving the clip is the only difference
 * between the retained and transient paths.
 */
const PhrasePractice = ({
  kind,
  phrase,
  enabled,
  retain,
}: PhrasePracticeProps) => {
  const intl = useIntl();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{
    detected: boolean;
    heard: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A result belongs to the phrase it was measured against, so clear it when
  // the phrase changes instead of showing a stale verdict.
  useEffect(() => {
    setOutcome(null);
    setError(null);
  }, [phrase]);

  const run = async () => {
    setBusy(true);
    setError(null);
    setOutcome(null);
    try {
      const result = await runPractice(kind, phrase, retain);
      setOutcome({ detected: result.detected, heard: result.heard });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const title =
    kind === "start"
      ? intl.formatMessage({ defaultMessage: "Start phrase" })
      : intl.formatMessage({ defaultMessage: "Stop phrase" });

  return (
    <Stack
      direction="row"
      spacing={1.5}
      sx={{ alignItems: "center", minHeight: 40, flexWrap: "wrap" }}
    >
      <Typography variant="body2" sx={{ minWidth: 88 }}>
        {title}
      </Typography>
      <Button
        size="small"
        variant="outlined"
        onClick={() => void run()}
        disabled={isPracticeDisabled(enabled, busy, phrase)}
      >
        {practiceButtonLabel(intl, busy)}
      </Button>
      {outcome ? (
        <PracticeResult
          text={practiceOutcomeText(intl, outcome)}
          detected={outcome.detected}
        />
      ) : null}
      <PracticeError message={error} />
    </Stack>
  );
};

type SavedRecordingsProps = {
  samples: VoiceActivationSample[];
};

/** Replays and deletes the clips saved by testing while retention is on. */
const SavedRecordings = ({ samples }: SavedRecordingsProps) => {
  const intl = useIntl();
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const report = (text: string, isError = false) => {
    setMessage(text);
    setFailed(isError);
  };

  const play = async (id: string) => {
    try {
      const blob = await loadVoiceActivationSampleAudio(id);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      if (!audioRef.current) audioRef.current = new Audio();
      audioRef.current.src = url;
      await audioRef.current.play();
    } catch (cause) {
      report(errorText(cause), true);
    }
  };

  const remove = async (id: string) => {
    try {
      await deleteVoiceActivationSample(id);
    } catch (cause) {
      report(errorText(cause), true);
    }
  };

  if (samples.length === 0) {
    return (
      <Typography variant="caption" color="text.secondary">
        <FormattedMessage defaultMessage="No recordings yet. Test a phrase to save one." />
      </Typography>
    );
  }

  return (
    <Stack spacing={0.5}>
      {samples.map((sample) => (
        <Stack
          key={sample.id}
          direction="row"
          spacing={1}
          sx={{ alignItems: "center" }}
        >
          <Typography variant="body2" sx={{ minWidth: 48 }}>
            {sample.kind === "start"
              ? intl.formatMessage({ defaultMessage: "Start" })
              : intl.formatMessage({ defaultMessage: "Stop" })}
          </Typography>
          <IconButton
            size="small"
            aria-label={
              sample.kind === "start"
                ? intl.formatMessage({ defaultMessage: "Play start recording" })
                : intl.formatMessage({ defaultMessage: "Play stop recording" })
            }
            onClick={() => void play(sample.id)}
          >
            <Play {...settingGlyphProps} />
          </IconButton>
          <IconButton
            size="small"
            aria-label={
              sample.kind === "start"
                ? intl.formatMessage({
                    defaultMessage: "Delete start recording",
                  })
                : intl.formatMessage({
                    defaultMessage: "Delete stop recording",
                  })
            }
            onClick={() => void remove(sample.id)}
          >
            <Trash2 {...settingGlyphProps} />
          </IconButton>
          <Typography variant="caption" color="text.secondary">
            {(sample.durationMs / 1000).toFixed(1)}s
          </Typography>
        </Stack>
      ))}
      {message ? (
        <Typography
          variant="caption"
          role={failed ? "alert" : undefined}
          sx={{ color: failed ? "error.main" : "text.secondary" }}
        >
          {message}
        </Typography>
      ) : null}
    </Stack>
  );
};

const selectVoiceActivationSettings = (state: AppState) => {
  const prefs = getMyUserPreferences(state);
  return {
    enabled: prefs?.voiceActivationEnabled ?? false,
    startPhrase: effectiveVoiceActivationStartPhrase(
      prefs?.voiceActivationStartPhrase,
    ),
    stopPhrase: effectiveVoiceActivationStopPhrase(
      prefs?.voiceActivationStopPhrase,
    ),
    sensitivity: prefs?.voiceActivationSensitivity ?? "balanced",
    visual: prefs?.voiceActivationVisualFeedback ?? true,
    audible: prefs?.voiceActivationAudibleFeedback ?? true,
    retain: prefs?.voiceActivationRetainSamples ?? true,
    samplesJson: prefs?.voiceActivationSamples ?? "[]",
  };
};

type PhraseRowProps = {
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  placeholder: string;
  ariaLabel: string;
  invalid: boolean;
};

const PhraseInput = ({
  value,
  onChange,
  onBlur,
  placeholder,
  ariaLabel,
  invalid,
}: PhraseRowProps) => (
  <TextField
    size="small"
    value={value}
    onChange={(event) => onChange(event.target.value)}
    onBlur={onBlur}
    placeholder={placeholder}
    slotProps={{
      htmlInput: {
        "aria-label": ariaLabel,
        "aria-invalid": invalid,
        "aria-describedby": invalid ? PHRASE_ERROR_ID : undefined,
      },
    }}
  />
);

const StartPhraseRow = (props: PhraseRowProps) => (
  <SettingRow
    settingKey="voice_activation_start_phrase"
    title={<FormattedMessage defaultMessage="Start phrase" />}
    description={
      <FormattedMessage defaultMessage="Say this to begin dictating." />
    }
    icon={<MessageSquare {...settingGlyphProps} />}
    control={<PhraseInput {...props} />}
  />
);

const StopPhraseRow = (props: PhraseRowProps) => (
  <SettingRow
    settingKey="voice_activation_stop_phrase"
    title={<FormattedMessage defaultMessage="Stop phrase" />}
    description={
      <FormattedMessage defaultMessage="Say this to finish dictating." />
    }
    icon={<Square {...settingGlyphProps} />}
    control={<PhraseInput {...props} />}
  />
);

const EnableAlerts = ({
  enableError,
  enabled,
  status,
}: {
  enableError: boolean;
  enabled: boolean;
  status: string;
}) => {
  if (enableError) {
    return (
      <Alert severity="warning" sx={{ mx: 2, mb: 1 }}>
        <FormattedMessage defaultMessage="Voice activation could not start. Check that the local model is downloaded and a microphone is available, then try again." />
      </Alert>
    );
  }
  if (enabled && status === "Unavailable") {
    return (
      <Alert severity="warning" sx={{ mx: 2, mb: 1 }}>
        <FormattedMessage defaultMessage="Voice activation stopped listening. Turn it off and on again. If it keeps failing, check the microphone and the local model." />
      </Alert>
    );
  }
  return null;
};

const PhraseErrorCaption = ({
  error,
}: {
  error: VoiceActivationPhraseError | null;
}) => {
  const intl = useIntl();
  if (!error) return null;
  return (
    <Typography
      id={PHRASE_ERROR_ID}
      role="alert"
      variant="caption"
      color="error"
      sx={{ display: "block", px: 2, pb: 1 }}
    >
      {getPhraseErrorMessage(intl, error)}
    </Typography>
  );
};

const sectionSx = (theme: Theme) => ({
  pl: rowTextInset(theme),
  pr: rowTextInset(theme),
  pb: 1,
  pt: 0.5,
});

const TryPhrasesSection = ({
  startPhrase,
  stopPhrase,
  enabled,
  retain,
}: {
  startPhrase: string;
  stopPhrase: string;
  enabled: boolean;
  retain: boolean;
}) => (
  <Box sx={sectionSx}>
    <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
      <FormattedMessage defaultMessage="Try your phrases" />
    </Typography>
    <Typography
      variant="caption"
      color="text.secondary"
      sx={{ display: "block", mb: 1 }}
    >
      <FormattedMessage defaultMessage="Record a short clip and check that the phrase is recognised before you turn this on." />
    </Typography>
    <Stack spacing={0.5}>
      <PhrasePractice
        kind="start"
        phrase={startPhrase}
        enabled={enabled}
        retain={retain}
      />
      <PhrasePractice
        kind="stop"
        phrase={stopPhrase}
        enabled={enabled}
        retain={retain}
      />
    </Stack>
    {enabled ? (
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", mt: 0.5 }}
      >
        <FormattedMessage defaultMessage="Turn voice activation off to test phrases." />
      </Typography>
    ) : null}
  </Box>
);

const SavedRecordingsSection = ({
  samples,
  retain,
}: {
  samples: VoiceActivationSample[];
  retain: boolean;
}) => (
  <Box sx={(theme) => ({ ...sectionSx(theme), pb: 1.5 })}>
    <Stack
      direction="row"
      sx={{
        alignItems: "baseline",
        justifyContent: "space-between",
        gap: 1,
        mb: 0.5,
      }}
    >
      <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
        <FormattedMessage defaultMessage="Saved recordings" />
      </Typography>
      {samples.length > 0 ? (
        <Button
          size="small"
          color="inherit"
          onClick={() => void clearVoiceActivationSamples()}
        >
          <FormattedMessage defaultMessage="Delete all" />
        </Button>
      ) : null}
    </Stack>
    <Typography
      variant="caption"
      color="text.secondary"
      sx={{ display: "block", mb: 1 }}
    >
      {retain ? (
        <FormattedMessage
          defaultMessage="Up to {max} clips are kept. Recording another removes the oldest."
          values={{ max: MAX_VOICE_ACTIVATION_SAMPLES }}
        />
      ) : (
        <FormattedMessage defaultMessage="New test clips are not saved while keeping recordings is off. Existing recordings stay until you delete them." />
      )}
    </Typography>
    <SavedRecordings samples={samples} />
  </Box>
);

export const VoiceActivationSettingsSection = () => {
  const intl = useIntl();
  const {
    enabled,
    startPhrase,
    stopPhrase,
    sensitivity,
    visual,
    audible,
    retain,
    samplesJson,
  } = useAppStore(selectVoiceActivationSettings);
  const samples = parseVoiceActivationSamples(samplesJson);

  const status = useVoiceActivationStatus(enabled);

  const [startDraft, setStartDraft] = useSyncedDraft(startPhrase);
  const [stopDraft, setStopDraft] = useSyncedDraft(stopPhrase);
  const [enableError, setEnableError] = useState(false);

  const error = validateVoiceActivationPhrases(startDraft, stopDraft);
  const canEnable = error === null;
  const showError = shouldShowPhraseError(error, startDraft, stopDraft);
  const invalid = showError && Boolean(error);

  const sensitivityLabels = {
    low: intl.formatMessage({ defaultMessage: "Low" }),
    balanced: intl.formatMessage({ defaultMessage: "Balanced" }),
    high: intl.formatMessage({ defaultMessage: "High" }),
  };

  const onEnableChange = (next: boolean) => {
    setEnableError(false);
    void setVoiceActivationEnabled(next).then((ok) => {
      if (next && !ok) setEnableError(true);
    });
  };

  return (
    <SettingGroup
      title={<FormattedMessage defaultMessage="Voice activation" />}
      action={enabled ? <StatusChip status={status} /> : undefined}
    >
      <SettingToggleRow
        settingKey="voice_activation_enabled"
        title={
          <FormattedMessage defaultMessage="Hands-free voice activation" />
        }
        description={
          <FormattedMessage defaultMessage="Start dictating when you say the start phrase, and stop when you say the stop phrase. Detection runs on this device, and the microphone stays active while this is on." />
        }
        checked={enabled}
        disabled={!canEnable && !enabled}
        icon={<Mic {...settingGlyphProps} />}
        onChange={(event) => onEnableChange(event.target.checked)}
      />
      <EnableAlerts
        enableError={enableError}
        enabled={enabled}
        status={status}
      />
      <StartPhraseRow
        value={startDraft}
        onChange={setStartDraft}
        onBlur={() => {
          if (startDraft !== startPhrase) {
            void setVoiceActivationStartPhrase(startDraft);
          }
        }}
        placeholder={intl.formatMessage({ defaultMessage: "Hey Maus" })}
        ariaLabel={intl.formatMessage({ defaultMessage: "Start phrase" })}
        invalid={invalid}
      />
      <StopPhraseRow
        value={stopDraft}
        onChange={setStopDraft}
        onBlur={() => {
          if (stopDraft !== stopPhrase) {
            void setVoiceActivationStopPhrase(stopDraft);
          }
        }}
        placeholder={intl.formatMessage({ defaultMessage: "Stop listening" })}
        ariaLabel={intl.formatMessage({ defaultMessage: "Stop phrase" })}
        invalid={invalid}
      />
      <PhraseErrorCaption error={showError ? error : null} />
      <TryPhrasesSection
        startPhrase={startDraft}
        stopPhrase={stopDraft}
        enabled={enabled}
        retain={retain}
      />
      <SettingRow
        settingKey="voice_activation_sensitivity"
        title={<FormattedMessage defaultMessage="Sensitivity" />}
        description={
          <FormattedMessage defaultMessage="Higher sensitivity reacts to quieter speech and finishes sooner, but can trigger on background noise." />
        }
        icon={<Gauge {...settingGlyphProps} />}
        control={
          <SettingSelect
            value={sensitivity}
            options={SENSITIVITIES.map((value) => ({
              value,
              label: sensitivityLabels[value],
            }))}
            onChange={(value) => void setVoiceActivationSensitivity(value)}
            ariaLabel={intl.formatMessage({
              defaultMessage: "Voice activation sensitivity",
            })}
          />
        }
      />
      <SettingToggleRow
        settingKey="voice_activation_visual_feedback"
        title={<FormattedMessage defaultMessage="Show a visual cue" />}
        description={
          <FormattedMessage defaultMessage="Show the dictation pill when a phrase is detected." />
        }
        checked={visual}
        icon={<Eye {...settingGlyphProps} />}
        onChange={(event) =>
          void setVoiceActivationVisualFeedback(event.target.checked)
        }
      />
      <SettingToggleRow
        settingKey="voice_activation_audible_feedback"
        title={<FormattedMessage defaultMessage="Play a sound" />}
        description={
          <FormattedMessage defaultMessage="Play a short cue when a phrase is detected." />
        }
        checked={audible}
        icon={<Volume2 {...settingGlyphProps} />}
        onChange={(event) =>
          void setVoiceActivationAudibleFeedback(event.target.checked)
        }
      />
      <SettingToggleRow
        settingKey="voice_activation_retain_samples"
        title={
          <FormattedMessage defaultMessage="Keep recordings on this device" />
        }
        description={
          <FormattedMessage defaultMessage="Save the clips you test so you can replay them. Recordings never leave this device." />
        }
        checked={retain}
        icon={<HardDrive {...settingGlyphProps} />}
        onChange={(event) =>
          void setVoiceActivationRetainSamples(event.target.checked)
        }
      />
      <SavedRecordingsSection samples={samples} retain={retain} />
    </SettingGroup>
  );
};
