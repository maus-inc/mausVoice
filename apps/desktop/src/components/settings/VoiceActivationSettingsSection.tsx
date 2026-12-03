import { invoke } from "@tauri-apps/api/core";
import {
  Eye,
  Gauge,
  HardDrive,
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
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  TextField,
  Typography,
  type Theme,
} from "@mui/material";
import type { SystemStyleObject } from "@mui/system";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";

import {
  clearVoiceActivationSamples,
  deleteVoiceActivationSample,
  loadVoiceActivationSampleAudio,
  recordVoiceActivationSample,
  replaceVoiceActivationSample,
  resetVoiceActivationPhrases,
  retagVoiceActivationSamples,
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
  derivePhraseFromTranscripts,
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
  settingsCardSx,
  settingsRowLeadingSlotFloor,
  settingGlyphProps,
} from "./setting-row-chassis";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { SegmentedControl } from "../common/SegmentedControl";
import { SettingGroup, SettingRow, SettingToggleRow } from "./SettingRow";
import { SettingSelect } from "./SettingRowControls";

/**
 * The dialog is the one floating surface. The cards inside it are in-flow
 * faces, so they keep the hairline and the level1 fill without the
 * `premiumSurface` lift that would stack a second elevation on the paper.
 */
const dialogCardSx = (theme: Theme): SystemStyleObject<Theme> => ({
  ...settingsCardSx(theme),
  boxShadow: "none",
  ...theme.applyStyles("dark", { boxShadow: "none" }),
});

const SENSITIVITIES = ["low", "balanced", "high"] as const;

const PHRASE_ERROR_ID = "voice-activation-phrase-error";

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
  /** Saved clips, used to count the samples recorded for this phrase. */
  samples: VoiceActivationSample[];
  /** Saves the phrase the recording flow derived. */
  onPhrase: (phrase: string) => void;
};

const MIN_PHRASE_SAMPLES = 3;

type PhraseRecorderDialogProps = {
  kind: VoiceActivationSampleKind;
  open: boolean;
  /** The typed phrase, used only as the target for the detection report. */
  draftPhrase: string;
  onClose: () => void;
  onUse: (phrase: string) => void;
};

const defaultPhraseFor = (kind: VoiceActivationSampleKind): string =>
  kind === "start"
    ? DEFAULT_VOICE_ACTIVATION_START_PHRASE
    : DEFAULT_VOICE_ACTIVATION_STOP_PHRASE;

/**
 * Records the phrase by voice. Three recordings are required, the phrase is
 * derived from what the model heard, and the user can edit it before saving.
 * This is the recording-based configuration flow, separate from typing.
 */
const PhraseRecorderDialog = ({
  kind,
  open,
  draftPhrase,
  onClose,
  onUse,
}: PhraseRecorderDialogProps) => {
  const intl = useIntl();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [recordings, setRecordings] = useState<
    { id: string | null; transcript: string }[]
  >([]);
  const [derived, setDerived] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRecordings([]);
    setDerived("");
    setError(null);
  }, [open]);

  const trimmedDraft = draftPhrase.trim();
  const target =
    trimmedDraft.length >= MIN_VOICE_ACTIVATION_PHRASE_CHARS
      ? trimmedDraft
      : defaultPhraseFor(kind);

  const record = async () => {
    setBusy(true);
    setError(null);
    try {
      const sample = await recordVoiceActivationSample(kind, target);
      const next = [
        ...recordings,
        {
          id: sample.id,
          transcript: sample.heard,
        },
      ];
      setRecordings(next);
      setDerived(
        derivePhraseFromTranscripts(next.map((entry) => entry.transcript)),
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const enough = recordings.length >= MIN_PHRASE_SAMPLES;
  const phrase = derived.trim();
  const canUse =
    enough &&
    phrase.length >= MIN_VOICE_ACTIVATION_PHRASE_CHARS &&
    phrase.length <= MAX_VOICE_ACTIVATION_PHRASE_CHARS;

  const use = async () => {
    if (!canUse) return;
    const ids = recordings
      .map((entry) => entry.id)
      .filter((id): id is string => id !== null);
    await retagVoiceActivationSamples(ids, phrase).catch(() => undefined);
    onUse(phrase);
    onClose();
  };

  const title =
    kind === "start"
      ? intl.formatMessage({ defaultMessage: "Record the start phrase" })
      : intl.formatMessage({ defaultMessage: "Record the stop phrase" });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
    >
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5} sx={{ pt: 0.5 }}>
          <Typography variant="body2" color="text.secondary">
            <FormattedMessage defaultMessage="Say the phrase three times. The phrase is read from what the local model hears, and you can edit it before saving." />
          </Typography>
          <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
            <Button
              variant="contained"
              size="small"
              onClick={() => void record()}
              disabled={busy}
            >
              {busy ? (
                <FormattedMessage defaultMessage="Recording..." />
              ) : (
                <FormattedMessage defaultMessage="Record sample" />
              )}
            </Button>
            <Typography
              variant="caption"
              color="text.secondary"
              aria-live="polite"
            >
              <FormattedMessage
                defaultMessage="Recorded {count} of {min} samples."
                values={{ count: recordings.length, min: MIN_PHRASE_SAMPLES }}
              />
            </Typography>
          </Stack>
          {recordings.map((entry, index) => (
            <Typography
              key={`${entry.id ?? "transient"}-${index}`}
              variant="caption"
              color="text.secondary"
            >
              <FormattedMessage
                defaultMessage="Sample {index}: {text}"
                values={{
                  index: index + 1,
                  text:
                    entry.transcript ||
                    intl.formatMessage({ defaultMessage: "Nothing heard" }),
                }}
              />
            </Typography>
          ))}
          {enough ? (
            <TextField
              label={intl.formatMessage({ defaultMessage: "Phrase" })}
              value={derived}
              onChange={(event) => setDerived(event.target.value)}
              size="small"
              fullWidth
              slotProps={{
                htmlInput: { maxLength: MAX_VOICE_ACTIVATION_PHRASE_CHARS },
              }}
              helperText={
                <FormattedMessage defaultMessage="Edit the phrase if the model heard it wrong." />
              }
            />
          ) : null}
          {error ? <Alert severity="error">{error}</Alert> : null}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button onClick={() => void use()} disabled={!canUse}>
          <FormattedMessage defaultMessage="Use this phrase" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};

/**
 * Tests a phrase and opens the recording flow that configures it by voice.
 * The test clip is transient; the recording flow saves its samples when
 * retention is on, so the saved list can replay, replace or delete each.
 */
const PhrasePractice = ({
  kind,
  phrase,
  enabled,
  samples,
  onPhrase,
}: PhrasePracticeProps) => {
  const intl = useIntl();
  const [running, setRunning] = useState(false);
  const [recorderOpen, setRecorderOpen] = useState(false);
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

  const run = async () => {
    setRunning(true);
    setError(null);
    setOutcome(null);
    try {
      const result = await testVoiceActivationPhrase(phrase);
      setOutcome({ detected: result.detected, heard: result.heard });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setRunning(false);
    }
  };

  const testDisabled = isPracticeDisabled(enabled, running, phrase);
  // The record flow starts from an empty phrase on purpose: it derives the
  // phrase from the samples. It only needs the microphone, so it is blocked
  // while voice activation is on or a test is running.
  const recordDisabled = enabled || running;
  const confirmed = detectedCount >= MIN_PHRASE_SAMPLES;

  return (
    <Stack spacing={0.5}>
      <Stack
        direction="row"
        spacing={1.5}
        sx={{ alignItems: "center", flexWrap: "wrap" }}
      >
        <Button
          size="small"
          variant="outlined"
          onClick={() => void run()}
          disabled={testDisabled}
        >
          {practiceButtonLabel(intl, running)}
        </Button>
        <Button
          size="small"
          variant="outlined"
          onClick={() => setRecorderOpen(true)}
          disabled={recordDisabled}
        >
          <FormattedMessage defaultMessage="Record phrase" />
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
      <PhraseRecorderDialog
        kind={kind}
        open={recorderOpen}
        draftPhrase={phrase}
        onClose={() => setRecorderOpen(false)}
        onUse={onPhrase}
      />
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

const heardLabel = (sample: VoiceActivationSample) => {
  if (sample.transcript) {
    return (
      <>
        <FormattedMessage
          defaultMessage="Heard: {text}"
          values={{ text: sample.transcript }}
        />
        {" · "}
      </>
    );
  }
  if (sample.phrase) return `${sample.phrase} · `;
  return null;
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
        {heardLabel(sample)}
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
    return null;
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

type VoiceActivationTab = "phrases" | "behavior" | "recordings";

type PhraseInputProps = {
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
}: PhraseInputProps) => (
  <TextField
    fullWidth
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

type PhraseDialogProps = {
  kind: VoiceActivationSampleKind;
  open: boolean;
  title: ReactNode;
  description: ReactNode;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  placeholder: string;
  ariaLabel: string;
  invalid: boolean;
  enabled: boolean;
  samples: VoiceActivationSample[];
  onPhrase: (phrase: string) => void;
  onClose: () => void;
};

const PhraseDialog = ({
  kind,
  open,
  title,
  description,
  value,
  onChange,
  onBlur,
  placeholder,
  ariaLabel,
  invalid,
  enabled,
  samples,
  onPhrase,
  onClose,
}: PhraseDialogProps) => (
  <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
    <DialogTitle>{title}</DialogTitle>
    <DialogContent>
      <Stack spacing={1.5} sx={{ pt: 0.5 }}>
        <Typography variant="body2" color="text.secondary">
          {description}
        </Typography>
        <PhraseInput
          value={value}
          onChange={onChange}
          onBlur={onBlur}
          placeholder={placeholder}
          ariaLabel={ariaLabel}
          invalid={invalid}
        />
        <PhrasePractice
          kind={kind}
          phrase={value}
          enabled={enabled}
          samples={samples}
          onPhrase={onPhrase}
        />
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose}>
        <FormattedMessage defaultMessage="Done" />
      </Button>
    </DialogActions>
  </Dialog>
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
      sx={{ display: "block", px: 2, py: 1 }}
    >
      {getPhraseErrorMessage(intl, error)}
    </Typography>
  );
};

const RowNote = ({ children }: { children: ReactNode }) => (
  <Box sx={{ display: "flex", gap: 2, px: 2, py: 1.5 }}>
    <Box
      aria-hidden
      sx={{ width: settingsRowLeadingSlotFloor, flexShrink: 0 }}
    />
    <Typography variant="caption" color="text.secondary">
      {children}
    </Typography>
  </Box>
);

// Empty drafts read as "Not set". An explicit length check keeps the fallback
// distinct from a null check, so the same value stays a string for validation.
const phraseDisplayValue = (value: string): ReactNode =>
  value.length > 0 ? value : <FormattedMessage defaultMessage="Not set" />;

const RetentionNote = ({
  retain,
  empty,
}: {
  retain: boolean;
  empty: boolean;
}) => {
  if (!retain) {
    return (
      <FormattedMessage defaultMessage="New test clips are not saved while keeping recordings is off. Existing recordings stay until you delete them." />
    );
  }
  if (empty) {
    return (
      <>
        <FormattedMessage
          defaultMessage="Up to {max} clips are kept."
          values={{ max: MAX_VOICE_ACTIVATION_SAMPLES }}
        />{" "}
        <FormattedMessage defaultMessage="No recordings yet. Test a phrase to save one." />
      </>
    );
  }
  return (
    <FormattedMessage
      defaultMessage="Up to {max} clips are kept. Recording another removes the oldest."
      values={{ max: MAX_VOICE_ACTIVATION_SAMPLES }}
    />
  );
};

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
    <Box sx={dialogCardSx}>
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
      <RowNote>
        <RetentionNote retain={retain} empty={samples.length === 0} />
      </RowNote>
      <SavedRecordings
        samples={samples}
        currentStart={currentStart}
        currentStop={currentStop}
      />
      {samples.length > 0 ? (
        <SettingRow
          settingKey="voice_activation_delete_recordings"
          title={<FormattedMessage defaultMessage="Delete recordings" />}
          description={
            <FormattedMessage defaultMessage="The clips are removed from this device. Your phrases and settings stay." />
          }
          icon={<Trash2 {...settingGlyphProps} />}
          action={{ label: <FormattedMessage defaultMessage="Delete all" /> }}
          onClick={() => setConfirmClear(true)}
        />
      ) : null}
      {clearError ? (
        <Typography
          variant="caption"
          color="error"
          role="alert"
          sx={{ px: 2, pb: 1 }}
        >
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
}) => {
  const hasContent =
    (!canEnable && !showError) || saveError !== null || !usingDefaults;
  if (!hasContent) {
    return null;
  }
  return (
    <Box sx={{ px: 2, py: 1.5 }}>
      {!canEnable && !showError ? (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block", mb: 1 }}
        >
          <FormattedMessage defaultMessage="Set both phrases to turn voice activation on." />
        </Typography>
      ) : null}
      {saveError ? (
        <Alert severity="error" sx={{ mb: 1 }}>
          {saveError}
        </Alert>
      ) : null}
      {!usingDefaults ? (
        <Button size="small" color="inherit" onClick={onReset}>
          <FormattedMessage defaultMessage="Use default phrases" />
        </Button>
      ) : null}
    </Box>
  );
};

type VoiceActivationSensitivityValue = (typeof SENSITIVITIES)[number];

const persistPhrase = (
  save: () => Promise<void>,
  setSaveError: (value: string | null) => void,
) => {
  setSaveError(null);
  void save().catch((cause) => setSaveError(errorText(cause)));
};

const persistDraft = (
  draft: string,
  saved: string,
  save: (value: string) => Promise<void>,
  persist: (run: () => Promise<void>) => void,
) => {
  if (draft !== saved) {
    persist(() => save(draft));
  }
};

const applyEnableChange = (
  next: boolean,
  setEnableError: (value: boolean) => void,
) => {
  setEnableError(false);
  void setVoiceActivationEnabled(next).then((ok) => {
    if (next && !ok) setEnableError(true);
  });
};

const resetPhrasesToDefault = (
  persist: (run: () => Promise<void>) => void,
  setStart: (value: string) => void,
  setStop: (value: string) => void,
) =>
  persist(async () => {
    await resetVoiceActivationPhrases();
    setStart(DEFAULT_VOICE_ACTIVATION_START_PHRASE);
    setStop(DEFAULT_VOICE_ACTIVATION_STOP_PHRASE);
  });

const EnableCard = ({
  enabled,
  canEnable,
  enableError,
  status,
  onEnableChange,
}: {
  enabled: boolean;
  canEnable: boolean;
  enableError: boolean;
  status: string;
  onEnableChange: (next: boolean) => void;
}) => (
  <Box sx={dialogCardSx}>
    <SettingToggleRow
      settingKey="voice_activation_enabled"
      title={<FormattedMessage defaultMessage="Hands-free voice activation" />}
      description={
        <FormattedMessage defaultMessage="Say a phrase to start and stop dictating. Detection runs on this device." />
      }
      checked={enabled}
      disabled={!canEnable && !enabled}
      icon={<Mic {...settingGlyphProps} />}
      onChange={(event) => onEnableChange(event.target.checked)}
    />
    <EnableAlerts enableError={enableError} enabled={enabled} status={status} />
    {enabled ? (
      <RowNote>
        <FormattedMessage defaultMessage="The microphone stays active while this is on. On a Bluetooth headset, holding it switches to the call profile, so playback sounds like a phone call and the battery drains faster." />
      </RowNote>
    ) : null}
  </Box>
);

const PhrasesTab = ({
  startDraft,
  stopDraft,
  error,
  showError,
  saveError,
  canEnable,
  usingDefaults,
  onEdit,
  onReset,
}: {
  startDraft: string;
  stopDraft: string;
  error: VoiceActivationPhraseError | null;
  showError: boolean;
  saveError: string | null;
  canEnable: boolean;
  usingDefaults: boolean;
  onEdit: (kind: VoiceActivationSampleKind) => void;
  onReset: () => void;
}) => (
  <Box sx={dialogCardSx}>
    <SettingRow
      settingKey="voice_activation_start_phrase"
      title={<FormattedMessage defaultMessage="Start phrase" />}
      description={
        <FormattedMessage defaultMessage="Say this to begin dictating." />
      }
      icon={<Play {...settingGlyphProps} />}
      value={phraseDisplayValue(startDraft)}
      action={{ label: <FormattedMessage defaultMessage="Edit" /> }}
      onClick={() => onEdit("start")}
    />
    <SettingRow
      settingKey="voice_activation_stop_phrase"
      title={<FormattedMessage defaultMessage="Stop phrase" />}
      description={
        <FormattedMessage defaultMessage="Say this to finish dictating." />
      }
      icon={<Square {...settingGlyphProps} />}
      value={phraseDisplayValue(stopDraft)}
      action={{ label: <FormattedMessage defaultMessage="Edit" /> }}
      onClick={() => onEdit("stop")}
    />
    <PhraseErrorCaption error={showError ? error : null} />
    <PhraseFooter
      canEnable={canEnable}
      showError={showError}
      saveError={saveError}
      usingDefaults={usingDefaults}
      onReset={onReset}
    />
  </Box>
);

const BehaviorTab = ({
  sensitivity,
  visual,
  audible,
  onSensitivityChange,
  onVisualChange,
  onAudibleChange,
}: {
  sensitivity: VoiceActivationSensitivityValue;
  visual: boolean;
  audible: boolean;
  onSensitivityChange: (value: VoiceActivationSensitivityValue) => void;
  onVisualChange: (checked: boolean) => void;
  onAudibleChange: (checked: boolean) => void;
}) => {
  const intl = useIntl();
  const sensitivityLabels: Record<VoiceActivationSensitivityValue, string> = {
    low: intl.formatMessage({ defaultMessage: "Low" }),
    balanced: intl.formatMessage({ defaultMessage: "Balanced" }),
    high: intl.formatMessage({ defaultMessage: "High" }),
  };
  return (
    <Box sx={dialogCardSx}>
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
            onChange={onSensitivityChange}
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
        onChange={(event) => onVisualChange(event.target.checked)}
      />
      <SettingToggleRow
        settingKey="voice_activation_audible_feedback"
        title={<FormattedMessage defaultMessage="Play a sound" />}
        description={
          <FormattedMessage defaultMessage="Play a short cue when a phrase is detected." />
        }
        checked={audible}
        icon={<Volume2 {...settingGlyphProps} />}
        onChange={(event) => onAudibleChange(event.target.checked)}
      />
    </Box>
  );
};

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
  const [editingPhrase, setEditingPhrase] =
    useState<VoiceActivationSampleKind | null>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<VoiceActivationTab>("phrases");

  const error = validateVoiceActivationPhrases(startDraft, stopDraft);
  const canEnable = error === null;
  const dirty = startDraft !== startPhrase || stopDraft !== stopPhrase;
  const showError = shouldShowPhraseError(error, dirty, startDraft, stopDraft);
  const invalid = showError && Boolean(error);
  const usingDefaults =
    startDraft === DEFAULT_VOICE_ACTIVATION_START_PHRASE &&
    stopDraft === DEFAULT_VOICE_ACTIVATION_STOP_PHRASE;

  const savePhrase = (save: () => Promise<void>) =>
    persistPhrase(save, setSaveError);

  const onEnableChange = (next: boolean) =>
    applyEnableChange(next, setEnableError);

  const saveStart = () =>
    persistDraft(
      startDraft,
      startPhrase,
      setVoiceActivationStartPhrase,
      savePhrase,
    );

  const saveStop = () =>
    persistDraft(
      stopDraft,
      stopPhrase,
      setVoiceActivationStopPhrase,
      savePhrase,
    );

  const resetPhrases = () =>
    resetPhrasesToDefault(savePhrase, setStartDraft, setStopDraft);

  const editStart = (phrase: string) => {
    setStartDraft(phrase);
    savePhrase(() => setVoiceActivationStartPhrase(phrase));
  };

  const editStop = (phrase: string) => {
    setStopDraft(phrase);
    savePhrase(() => setVoiceActivationStopPhrase(phrase));
  };

  const tabContent = {
    phrases: (
      <PhrasesTab
        startDraft={startDraft}
        stopDraft={stopDraft}
        error={error}
        showError={showError}
        saveError={saveError}
        canEnable={canEnable}
        usingDefaults={usingDefaults}
        onEdit={setEditingPhrase}
        onReset={resetPhrases}
      />
    ),
    behavior: (
      <BehaviorTab
        sensitivity={sensitivity}
        visual={visual}
        audible={audible}
        onSensitivityChange={(value) =>
          void setVoiceActivationSensitivity(value)
        }
        onVisualChange={(checked) =>
          void setVoiceActivationVisualFeedback(checked)
        }
        onAudibleChange={(checked) =>
          void setVoiceActivationAudibleFeedback(checked)
        }
      />
    ),
    recordings: (
      <SavedRecordingsSection
        samples={samples}
        retain={retain}
        currentStart={startPhrase}
        currentStop={stopPhrase}
      />
    ),
  };

  return (
    <>
      <SettingGroup
        title={<FormattedMessage defaultMessage="Voice activation" />}
      >
        <SettingRow
          settingKey="voice_activation"
          title={
            <FormattedMessage defaultMessage="Hands-free voice activation" />
          }
          description={
            <FormattedMessage defaultMessage="Say a phrase to start and stop dictating. Detection runs on this device." />
          }
          icon={<Mic {...settingGlyphProps} />}
          control={enabled ? <StatusChip status={status} /> : undefined}
          action={{ label: <FormattedMessage defaultMessage="Configure" /> }}
          onClick={() => setOpen(true)}
        />
      </SettingGroup>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>
          <FormattedMessage defaultMessage="Voice activation" />
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            <EnableCard
              enabled={enabled}
              canEnable={canEnable}
              enableError={enableError}
              status={status}
              onEnableChange={onEnableChange}
            />
            <SegmentedControl
              value={tab}
              options={[
                {
                  value: "phrases",
                  label: intl.formatMessage({ defaultMessage: "Phrases" }),
                },
                {
                  value: "behavior",
                  label: intl.formatMessage({ defaultMessage: "Behavior" }),
                },
                {
                  value: "recordings",
                  label: intl.formatMessage({ defaultMessage: "Recordings" }),
                },
              ]}
              onChange={setTab}
              align="center"
              ariaLabel={intl.formatMessage({
                defaultMessage: "Voice activation sections",
              })}
            />
            {tabContent[tab]}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>
            <FormattedMessage defaultMessage="Done" />
          </Button>
        </DialogActions>
      </Dialog>

      <PhraseDialog
        kind="start"
        open={editingPhrase === "start"}
        title={<FormattedMessage defaultMessage="Start phrase" />}
        description={
          <FormattedMessage defaultMessage="Say this to begin dictating." />
        }
        value={startDraft}
        onChange={setStartDraft}
        onBlur={saveStart}
        placeholder={intl.formatMessage({ defaultMessage: "Hey Maus" })}
        ariaLabel={intl.formatMessage({ defaultMessage: "Start phrase" })}
        invalid={invalid}
        enabled={enabled}
        samples={samples}
        onPhrase={editStart}
        onClose={() => setEditingPhrase(null)}
      />
      <PhraseDialog
        kind="stop"
        open={editingPhrase === "stop"}
        title={<FormattedMessage defaultMessage="Stop phrase" />}
        description={
          <FormattedMessage defaultMessage="Say this to finish dictating." />
        }
        value={stopDraft}
        onChange={setStopDraft}
        onBlur={saveStop}
        placeholder={intl.formatMessage({ defaultMessage: "Stop listening" })}
        ariaLabel={intl.formatMessage({ defaultMessage: "Stop phrase" })}
        invalid={invalid}
        enabled={enabled}
        samples={samples}
        onPhrase={editStop}
        onClose={() => setEditingPhrase(null)}
      />
    </>
  );
};
