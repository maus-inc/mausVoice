import { invoke } from "@tauri-apps/api/core";
import {
  Eye,
  Gauge,
  HardDrive,
  MessageSquare,
  Mic,
  Play,
  RefreshCw,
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
  replaceVoiceActivationSample,
  resetVoiceActivationPhrases,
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
  DEFAULT_VOICE_ACTIVATION_START_PHRASE,
  DEFAULT_VOICE_ACTIVATION_STOP_PHRASE,
  effectiveVoiceActivationStartPhrase,
  effectiveVoiceActivationStopPhrase,
  MAX_VOICE_ACTIVATION_PHRASE_CHARS,
  MAX_VOICE_ACTIVATION_SAMPLES,
  MIN_VOICE_ACTIVATION_PHRASE_CHARS,
  parseVoiceActivationSamples,
  sampleMatchesPhrase,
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
import { ConfirmDialog } from "../common/ConfirmDialog";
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
  dirty: boolean,
  start: string,
  stop: string,
): boolean =>
  error !== null && (dirty || (start.length > 0 && stop.length > 0));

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
  /** When on, a recorded sample is saved so it can be replayed and counted. */
  retain: boolean;
  /** Saved clips, used to count the samples recorded for this phrase. */
  samples: VoiceActivationSample[];
};

const MIN_PHRASE_SAMPLES = 3;

/**
 * Tests a phrase and records pronunciation samples. A test clip is transient.
 * A recorded sample is kept when retention is on, so three of them confirm the
 * phrase works with this voice, and the saved list can replay or delete each.
 */
const PhrasePractice = ({
  kind,
  phrase,
  enabled,
  retain,
  samples,
}: PhrasePracticeProps) => {
  const intl = useIntl();
  const [running, setRunning] = useState<"test" | "record" | null>(null);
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

  const detectedCount = samples.filter(
    (sample) =>
      sample.kind === kind &&
      sampleMatchesPhrase(sample, phrase) &&
      sample.detected !== false,
  ).length;

  const run = async (mode: "test" | "record") => {
    setRunning(mode);
    setError(null);
    setOutcome(null);
    try {
      const result =
        mode === "record"
          ? await recordVoiceActivationSample(kind, phrase)
          : await testVoiceActivationPhrase(phrase);
      setOutcome({ detected: result.detected, heard: result.heard });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setRunning(null);
    }
  };

  const title =
    kind === "start"
      ? intl.formatMessage({ defaultMessage: "Start phrase" })
      : intl.formatMessage({ defaultMessage: "Stop phrase" });
  const disabled = isPracticeDisabled(enabled, running !== null, phrase);
  const confirmed = detectedCount >= MIN_PHRASE_SAMPLES;

  return (
    <Stack spacing={0.5}>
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
          onClick={() => void run("test")}
          disabled={disabled}
        >
          {practiceButtonLabel(intl, running === "test")}
        </Button>
        <Button
          size="small"
          variant="outlined"
          onClick={() => void run("record")}
          disabled={disabled || !retain}
        >
          {running === "record" ? (
            <FormattedMessage defaultMessage="Recording..." />
          ) : (
            <FormattedMessage defaultMessage="Record sample" />
          )}
        </Button>
        {outcome ? (
          <PracticeResult
            text={practiceOutcomeText(intl, outcome)}
            detected={outcome.detected}
          />
        ) : null}
        <PracticeError message={error} />
      </Stack>
      <Typography
        variant="caption"
        color={confirmed ? "success.main" : "text.secondary"}
        sx={{ pl: 11 }}
      >
        {confirmed ? (
          <FormattedMessage
            defaultMessage="Confirmed with {count} samples."
            values={{ count: detectedCount }}
          />
        ) : (
          <FormattedMessage
            defaultMessage="Recorded {count} of {min} samples."
            values={{ count: detectedCount, min: MIN_PHRASE_SAMPLES }}
          />
        )}
      </Typography>
      {!retain ? (
        <Typography variant="caption" color="text.secondary" sx={{ pl: 11 }}>
          <FormattedMessage defaultMessage="Turn on Keep recordings to save samples for the three-sample check." />
        </Typography>
      ) : null}
    </Stack>
  );
};

type SavedRecordingsProps = {
  samples: VoiceActivationSample[];
  currentStart: string;
  currentStop: string;
};

const sampleKindLabel = (
  intl: IntlShape,
  kind: VoiceActivationSampleKind,
): string =>
  kind === "start"
    ? intl.formatMessage({ defaultMessage: "Start" })
    : intl.formatMessage({ defaultMessage: "Stop" });

const playLabel = (intl: IntlShape, kind: VoiceActivationSampleKind): string =>
  kind === "start"
    ? intl.formatMessage({ defaultMessage: "Play start recording" })
    : intl.formatMessage({ defaultMessage: "Play stop recording" });

const deleteLabel = (
  intl: IntlShape,
  kind: VoiceActivationSampleKind,
): string =>
  kind === "start"
    ? intl.formatMessage({ defaultMessage: "Delete start recording" })
    : intl.formatMessage({ defaultMessage: "Delete stop recording" });

const replaceLabel = (
  intl: IntlShape,
  kind: VoiceActivationSampleKind,
): string =>
  kind === "start"
    ? intl.formatMessage({ defaultMessage: "Record a new start sample" })
    : intl.formatMessage({ defaultMessage: "Record a new stop sample" });

type SavedRecordingRowProps = {
  sample: VoiceActivationSample;
  currentStart: string;
  currentStop: string;
  replacing: boolean;
  onPlay: () => void;
  onReplace: () => void;
  onDelete: () => void;
};

const SavedRecordingRow = ({
  sample,
  currentStart,
  currentStop,
  replacing,
  onPlay,
  onReplace,
  onDelete,
}: SavedRecordingRowProps) => {
  const intl = useIntl();
  const stale = !sampleMatchesPhrase(
    sample,
    sample.kind === "start" ? currentStart : currentStop,
  );
  const recordedAt = intl.formatDate(sample.createdAt, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <Stack spacing={0.25}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <Typography variant="body2" sx={{ minWidth: 48 }}>
          {sampleKindLabel(intl, sample.kind)}
        </Typography>
        <IconButton
          size="small"
          aria-label={playLabel(intl, sample.kind)}
          onClick={onPlay}
        >
          <Play {...settingGlyphProps} />
        </IconButton>
        <IconButton
          size="small"
          aria-label={replaceLabel(intl, sample.kind)}
          onClick={onReplace}
          disabled={replacing}
        >
          <RefreshCw {...settingGlyphProps} />
        </IconButton>
        <IconButton
          size="small"
          aria-label={deleteLabel(intl, sample.kind)}
          onClick={onDelete}
        >
          <Trash2 {...settingGlyphProps} />
        </IconButton>
        <Typography variant="caption" color="text.secondary">
          {(sample.durationMs / 1000).toFixed(1)}s
        </Typography>
      </Stack>
      <Typography variant="caption" color="text.secondary" sx={{ pl: 7 }}>
        {sample.transcript ? (
          <>
            <FormattedMessage
              defaultMessage="Heard: {text}"
              values={{ text: sample.transcript }}
            />
            {" · "}
          </>
        ) : sample.phrase ? (
          `${sample.phrase} · `
        ) : null}
        {recordedAt}
        {sample.detected === false ? (
          <>
            {" · "}
            <FormattedMessage defaultMessage="Not detected" />
          </>
        ) : null}
        {stale ? (
          <>
            {" · "}
            <FormattedMessage defaultMessage="Recorded for a different phrase" />
          </>
        ) : null}
      </Typography>
    </Stack>
  );
};

/** Replays and deletes the clips saved by testing while retention is on. */
const SavedRecordings = ({
  samples,
  currentStart,
  currentStop,
}: SavedRecordingsProps) => {
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const playTokenRef = useRef(0);

  useEffect(
    () => () => {
      // Stop the detached element and drop the object URL, so a clip cannot
      // keep playing after the settings pane unmounts.
      playTokenRef.current += 1;
      audioRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  const report = (text: string, isError = false) => {
    setMessage(text);
    setFailed(isError);
  };

  const play = async (id: string) => {
    const token = ++playTokenRef.current;
    try {
      const blob = await loadVoiceActivationSampleAudio(id);
      if (token !== playTokenRef.current) return;
      audioRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(blob);
      urlRef.current = url;
      if (!audioRef.current) audioRef.current = new Audio();
      audioRef.current.src = url;
      await audioRef.current.play();
    } catch (cause) {
      if (token === playTokenRef.current) report(errorText(cause), true);
    }
  };

  const remove = async (id: string) => {
    try {
      await deleteVoiceActivationSample(id);
    } catch (cause) {
      report(errorText(cause), true);
    }
  };

  const replace = async (sample: VoiceActivationSample) => {
    // Record against the phrase configured now, not the one the old clip was
    // saved for, so replacing a stale clip clears the stale marker.
    const phrase = sample.kind === "start" ? currentStart : currentStop;
    setReplacingId(sample.id);
    try {
      await replaceVoiceActivationSample(sample.kind, phrase, sample.id);
    } catch (cause) {
      report(errorText(cause), true);
    } finally {
      setReplacingId(null);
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
    <Stack spacing={1}>
      {samples.map((sample) => (
        <SavedRecordingRow
          key={sample.id}
          sample={sample}
          currentStart={currentStart}
          currentStop={currentStop}
          replacing={replacingId === sample.id}
          onPlay={() => void play(sample.id)}
          onReplace={() => void replace(sample)}
          onDelete={() => void remove(sample.id)}
        />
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

const pick = <T,>(value: T | null | undefined, fallback: T): T =>
  value ?? fallback;

const selectVoiceActivationSettings = (state: AppState) => {
  const prefs = getMyUserPreferences(state);
  return {
    enabled: pick(prefs?.voiceActivationEnabled, false),
    startPhrase: effectiveVoiceActivationStartPhrase(
      prefs?.voiceActivationStartPhrase,
    ),
    stopPhrase: effectiveVoiceActivationStopPhrase(
      prefs?.voiceActivationStopPhrase,
    ),
    sensitivity: pick(prefs?.voiceActivationSensitivity, "balanced" as const),
    visual: pick(prefs?.voiceActivationVisualFeedback, true),
    audible: pick(prefs?.voiceActivationAudibleFeedback, true),
    retain: pick(prefs?.voiceActivationRetainSamples, true),
    samplesJson: pick(prefs?.voiceActivationSamples, "[]"),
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
        maxLength: MAX_VOICE_ACTIVATION_PHRASE_CHARS,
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
  samples,
}: {
  startPhrase: string;
  stopPhrase: string;
  enabled: boolean;
  retain: boolean;
  samples: VoiceActivationSample[];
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
        samples={samples}
      />
      <PhrasePractice
        kind="stop"
        phrase={stopPhrase}
        enabled={enabled}
        retain={retain}
        samples={samples}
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
  currentStart,
  currentStop,
}: {
  samples: VoiceActivationSample[];
  retain: boolean;
  currentStart: string;
  currentStop: string;
}) => {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearError, setClearError] = useState(false);
  return (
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
            onClick={() => setConfirmClear(true)}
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
      <SavedRecordings
        samples={samples}
        currentStart={currentStart}
        currentStop={currentStop}
      />
      {clearError ? (
        <Typography variant="caption" color="error" role="alert">
          <FormattedMessage defaultMessage="Could not delete every recording. Try again." />
        </Typography>
      ) : null}
      <ConfirmDialog
        isOpen={confirmClear}
        destructive
        title={
          <FormattedMessage defaultMessage="Delete all saved recordings?" />
        }
        content={
          <FormattedMessage defaultMessage="The clips are removed from this device. Your phrases and settings stay." />
        }
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setConfirmClear(false);
          setClearError(false);
          void clearVoiceActivationSamples().catch(() => setClearError(true));
        }}
        confirmLabel={<FormattedMessage defaultMessage="Delete recordings" />}
      />
    </Box>
  );
};

const PhraseFooter = ({
  canEnable,
  showError,
  saveError,
  usingDefaults,
  onReset,
}: {
  canEnable: boolean;
  showError: boolean;
  saveError: string | null;
  usingDefaults: boolean;
  onReset: () => void;
}) => (
  <>
    {!showError && !saveError ? (
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", px: 2, pb: 1 }}
      >
        <FormattedMessage
          defaultMessage="Use {min} to {max} characters."
          values={{
            min: MIN_VOICE_ACTIVATION_PHRASE_CHARS,
            max: MAX_VOICE_ACTIVATION_PHRASE_CHARS,
          }}
        />
      </Typography>
    ) : null}
    {!canEnable && !showError ? (
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", px: 2, pb: 1 }}
      >
        <FormattedMessage defaultMessage="Set both phrases to turn voice activation on." />
      </Typography>
    ) : null}
    {saveError ? (
      <Alert severity="error" sx={{ mx: 2, mb: 1 }}>
        {saveError}
      </Alert>
    ) : null}
    {!usingDefaults ? (
      <Box sx={{ px: 2, pb: 1 }}>
        <Button size="small" color="inherit" onClick={onReset}>
          <FormattedMessage defaultMessage="Use default phrases" />
        </Button>
      </Box>
    ) : null}
  </>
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
  const [saveError, setSaveError] = useState<string | null>(null);

  const error = validateVoiceActivationPhrases(startDraft, stopDraft);
  const canEnable = error === null;
  const dirty = startDraft !== startPhrase || stopDraft !== stopPhrase;
  const showError = shouldShowPhraseError(error, dirty, startDraft, stopDraft);
  const invalid = showError && Boolean(error);
  const usingDefaults =
    startDraft === DEFAULT_VOICE_ACTIVATION_START_PHRASE &&
    stopDraft === DEFAULT_VOICE_ACTIVATION_STOP_PHRASE;

  const savePhrase = (save: () => Promise<void>) => {
    setSaveError(null);
    void save().catch((cause) => setSaveError(errorText(cause)));
  };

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
      {enabled ? (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block", px: 2, pb: 1 }}
        >
          <FormattedMessage defaultMessage="On a Bluetooth headset, holding the microphone switches it to its call profile, so playback sounds like a phone call and the battery drains faster." />
        </Typography>
      ) : null}
      <StartPhraseRow
        value={startDraft}
        onChange={setStartDraft}
        onBlur={() => {
          if (startDraft !== startPhrase) {
            savePhrase(() => setVoiceActivationStartPhrase(startDraft));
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
            savePhrase(() => setVoiceActivationStopPhrase(stopDraft));
          }
        }}
        placeholder={intl.formatMessage({ defaultMessage: "Stop listening" })}
        ariaLabel={intl.formatMessage({ defaultMessage: "Stop phrase" })}
        invalid={invalid}
      />
      <PhraseErrorCaption error={showError ? error : null} />
      <PhraseFooter
        canEnable={canEnable}
        showError={showError}
        saveError={saveError}
        usingDefaults={usingDefaults}
        onReset={() =>
          savePhrase(async () => {
            await resetVoiceActivationPhrases();
            setStartDraft(DEFAULT_VOICE_ACTIVATION_START_PHRASE);
            setStopDraft(DEFAULT_VOICE_ACTIVATION_STOP_PHRASE);
          })
        }
      />
      <TryPhrasesSection
        startPhrase={startDraft}
        stopPhrase={stopDraft}
        enabled={enabled}
        retain={retain}
        samples={samples}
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
      <SavedRecordingsSection
        samples={samples}
        retain={retain}
        currentStart={startPhrase}
        currentStop={stopPhrase}
      />
    </SettingGroup>
  );
};
