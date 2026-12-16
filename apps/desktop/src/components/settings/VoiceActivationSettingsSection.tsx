import {
  ChevronDown,
  Circle,
  CircleCheck,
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
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Stack,
  Switch,
  TextField,
  Typography,
  type Theme,
} from "@mui/material";
import type { SystemStyleObject } from "@mui/system";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";

import { showErrorSnackbar, showSnackbar } from "../../actions/app.actions";
import { VOICE_SAMPLE_UNDO_MS } from "../../utils/pending-voice-sample-delete";
import {
  RESTART_FAILED_FLAG,
  VOICE_ACTIVATION_STOPPED_FLAG,
  clearVoiceActivationSamples,
  deleteVoiceActivationSample,
  getVoiceActivationModelStatus,
  getVoiceActivationStatus,
  loadVoiceActivationSampleAudio,
  recordVoiceActivationSample,
  replaceVoiceActivationSample,
  resetVoiceActivationPhrases,
  retagVoiceActivationSamples,
  setVoiceActivationAudibleFeedback,
  setVoiceActivationEnabled,
  setVoiceActivationPhrases,
  setVoiceActivationRetainSamples,
  setVoiceActivationSensitivity,
  setVoiceActivationVisualFeedback,
  testVoiceActivationPhrase,
  undoVoiceActivationSampleDeletes,
} from "../../actions/voice-activation.actions";
import { useAppStore } from "../../store";
import { getMyUserPreferences } from "../../utils/user.utils";
import { getLogger } from "../../utils/log.utils";
import { logOnRejection } from "../../utils/promise.utils";
import type { AppState } from "../../state/app.state";
import { togglePageSetting } from "./toggle-page-setting";
import {
  DEFAULT_VOICE_ACTIVATION_START_PHRASE,
  DEFAULT_VOICE_ACTIVATION_STOP_PHRASE,
  derivePhraseFromTranscripts,
  effectiveVoiceActivationStartPhrase,
  effectiveVoiceActivationStopPhrase,
  isVoiceActivationPhraseUsable,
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
  controlColumnSx,
  rowSx,
  SettingRowLabel,
  SettingRowText,
  SettingRowValue,
  settingsCardSx,
  settingsRowLeadingSlotFloor,
  settingGlyphProps,
} from "./setting-row-chassis";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { progressBarSx } from "../common/progress-bar.styles";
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
      void getVoiceActivationStatus()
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

/**
 * Reports whether the activation model is missing while the feature is on, so
 * the card can offer a download instead of leaving the user with an enabled
 * switch that never listens. Re-checks after a download finishes (`enabling`
 * goes false), because the prompt should clear once the model is present.
 */
const useVoiceActivationModelMissing = (
  enabled: boolean,
  enabling: boolean,
): boolean => {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!enabled || enabling) return;
    let active = true;
    const check = () => {
      void getVoiceActivationModelStatus()
        .then((status) => {
          if (active) setMissing(!status.downloaded || !status.valid);
        })
        .catch((error: unknown) => {
          if (active) setMissing(false);
          getLogger().warning(
            `Voice activation model status check failed: ${String(error)}`,
          );
        });
    };
    check();
    // Re-check while the card is open so a model removed outside the app
    // surfaces as a download prompt instead of an enabled switch that never
    // listens. A download completion already re-runs this through `enabling`.
    const timer = setInterval(check, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [enabled, enabling]);
  return missing;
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
  Preparing: (intl) => intl.formatMessage({ defaultMessage: "Preparing" }),
};

const getStatusLabel = (intl: IntlShape, status: string): string =>
  (STATUS_LABELS[status] ?? OFF_LABEL)(intl);

type StatusChipColor = "default" | "primary" | "success" | "error";

const STATUS_CHIP_COLOR: Record<string, StatusChipColor> = {
  Armed: "success",
  Dictating: "primary",
  Unavailable: "error",
  Preparing: "primary",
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
    case "overlap":
      return intl.formatMessage({
        defaultMessage:
          "One phrase cannot contain the other. Use different words.",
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

type PhraseRecorderProps = {
  kind: VoiceActivationSampleKind;
  open: boolean;
  /** The typed phrase, used only as the target for the detection report. */
  draftPhrase: string;
  onClose: () => void;
  onUse: (phrase: string) => void;
  /** Reports how many clips this flow recorded, so the caption counts transient samples too. */
  onRecordedCount?: (count: number) => void;
};

const defaultPhraseFor = (kind: VoiceActivationSampleKind): string =>
  kind === "start"
    ? DEFAULT_VOICE_ACTIVATION_START_PHRASE
    : DEFAULT_VOICE_ACTIVATION_STOP_PHRASE;

const RecordedSamples = ({
  recordings,
}: {
  recordings: { id: string | null; transcript: string }[];
}) => {
  const intl = useIntl();
  return (
    <>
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
    </>
  );
};

const DerivedPhraseField = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) => {
  const intl = useIntl();
  return (
    <TextField
      label={intl.formatMessage({ defaultMessage: "Phrase" })}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      size="small"
      fullWidth
      slotProps={{
        htmlInput: { maxLength: MAX_VOICE_ACTIVATION_PHRASE_CHARS },
      }}
      helperText={
        <FormattedMessage defaultMessage="Edit the phrase if the model heard it wrong." />
      }
    />
  );
};

/**
 * Records the phrase by voice. Three recordings are required, the phrase is
 * derived from what the model heard, and the user can edit it before saving.
 * This is the recording-based configuration flow, separate from typing.
 */
const usePhraseRecorderState = (open: boolean) => {
  const panelRef = useRef<HTMLDivElement>(null);
  // Bumped on open and close, so a capture that finishes after the panel was
  // closed is discarded and its sample deleted instead of being saved.
  const generationRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [recordings, setRecordings] = useState<
    { id: string | null; transcript: string }[]
  >([]);
  const [derived, setDerived] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    generationRef.current += 1;
    if (!open) return;
    setRecordings([]);
    setDerived("");
    setError(null);
    // The panel opens below the phrase controls inside a scrolling dialog, so
    // bring it into view or the click looks like it did nothing.
    panelRef.current?.scrollIntoView({ block: "start" });
  }, [open]);

  return {
    panelRef,
    generationRef,
    busy,
    setBusy,
    recordings,
    setRecordings,
    derived,
    setDerived,
    error,
    setError,
  };
};

const usePhraseRecording = ({
  kind,
  draftPhrase,
  onUse,
  onClose,
  onRecordedCount,
  state,
}: {
  kind: VoiceActivationSampleKind;
  draftPhrase: string;
  onUse: (phrase: string) => void;
  onClose: () => void;
  onRecordedCount?: (count: number) => void;
  state: ReturnType<typeof usePhraseRecorderState>;
}) => {
  const {
    generationRef,
    busy,
    setBusy,
    recordings,
    setRecordings,
    derived,
    setDerived,
    error,
    setError,
  } = state;
  const trimmedDraft = draftPhrase.trim();
  const target =
    trimmedDraft.length >= MIN_VOICE_ACTIVATION_PHRASE_CHARS
      ? trimmedDraft
      : defaultPhraseFor(kind);

  const record = async () => {
    const generation = generationRef.current;
    setBusy(true);
    setError(null);
    try {
      const sample = await recordVoiceActivationSample(kind, target);
      if (generation !== generationRef.current) {
        if (sample.id) {
          void deleteVoiceActivationSample(sample.id).catch(() => undefined);
        }
        return;
      }
      const next = [...recordings, { id: sample.id, transcript: sample.heard }];
      setRecordings(next);
      onRecordedCount?.(next.length);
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
    try {
      await retagVoiceActivationSamples(ids, phrase);
    } catch (cause) {
      setError(errorText(cause));
      return;
    }
    onUse(phrase);
    onClose();
  };

  return { record, use, enough, canUse, busy, recordings, error };
};

const RecorderActions = ({
  busy,
  count,
  onRecord,
}: {
  busy: boolean;
  count: number;
  onRecord: () => void;
}) => (
  <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
    <Button variant="contained" size="small" onClick={onRecord} disabled={busy}>
      {busy ? (
        <FormattedMessage defaultMessage="Recording..." />
      ) : (
        <FormattedMessage defaultMessage="Record sample" />
      )}
    </Button>
    <Typography
      variant="caption"
      color="text.secondary"
      role="status"
      aria-live="polite"
    >
      <FormattedMessage
        defaultMessage="Recorded {count} of {min} samples."
        values={{ count, min: MIN_PHRASE_SAMPLES }}
      />
    </Typography>
  </Stack>
);

const RecorderFooter = ({
  onClose,
  onUse,
  canUse,
}: {
  onClose: () => void;
  onUse: () => void;
  canUse: boolean;
}) => (
  <Stack direction="row" spacing={1} sx={{ justifyContent: "flex-end" }}>
    <Button size="small" onClick={onClose}>
      <FormattedMessage defaultMessage="Cancel" />
    </Button>
    <Button size="small" variant="contained" onClick={onUse} disabled={!canUse}>
      <FormattedMessage defaultMessage="Use this phrase" />
    </Button>
  </Stack>
);

/**
 * Records the phrase by voice. Three recordings are required, the phrase is
 * derived from what the model heard, and the user can edit it before saving.
 * This is the recording-based configuration flow, separate from typing.
 */
const PhraseRecorder = ({
  kind,
  open,
  draftPhrase,
  onClose,
  onUse,
  onRecordedCount,
}: PhraseRecorderProps) => {
  const intl = useIntl();
  const titleId = useId();
  const state = usePhraseRecorderState(open);
  const { record, use, enough, canUse } = usePhraseRecording({
    kind,
    draftPhrase,
    onUse,
    onClose,
    onRecordedCount,
    state,
  });

  const title =
    kind === "start"
      ? intl.formatMessage({ defaultMessage: "Record the start phrase" })
      : intl.formatMessage({ defaultMessage: "Record the stop phrase" });

  if (!open) return null;

  return (
    <Box
      ref={state.panelRef}
      role="region"
      aria-labelledby={titleId}
      sx={(theme) => ({
        ...dialogCardSx(theme),
        p: 2,
        mt: 1,
        bgcolor: "level2",
      })}
    >
      <Stack spacing={1.5}>
        <Typography id={titleId} variant="subtitle2">
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          <FormattedMessage defaultMessage="Say the phrase three times. The phrase is read from what the local model hears, and you can edit it before saving." />
        </Typography>
        <RecorderActions
          busy={state.busy}
          count={state.recordings.length}
          onRecord={() => void record()}
        />
        <RecordedSamples recordings={state.recordings} />
        {enough ? (
          <DerivedPhraseField
            value={state.derived}
            onChange={state.setDerived}
          />
        ) : null}
        {state.error ? <Alert severity="error">{state.error}</Alert> : null}
      </Stack>
      <RecorderFooter
        onClose={onClose}
        onUse={() => void use()}
        canUse={canUse}
      />
    </Box>
  );
};

const practiceBlockedReason = (
  intl: IntlShape,
  enabled: boolean,
  phrase: string,
): string | null => {
  if (enabled) {
    return intl.formatMessage({
      defaultMessage: "Turn off voice activation to test or record a phrase.",
    });
  }
  if (phrase.trim().length === 0) {
    return intl.formatMessage({ defaultMessage: "Set a phrase first." });
  }
  return null;
};

const PracticeCaption = ({
  confirmed,
  count,
  recording,
}: {
  confirmed: boolean;
  count: number;
  recording: boolean;
}) => {
  if (recording) return null;
  return (
    <Typography
      variant="caption"
      color={confirmed ? "success.main" : "text.secondary"}
    >
      {confirmed ? (
        <FormattedMessage
          defaultMessage="Confirmed with {count} samples."
          values={{ count }}
        />
      ) : (
        <FormattedMessage
          defaultMessage="Recorded {count} of {min} samples."
          values={{ count, min: MIN_PHRASE_SAMPLES }}
        />
      )}
    </Typography>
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
  const [transientCount, setTransientCount] = useState(0);

  const phraseRef = useRef(phrase);
  // A result belongs to the phrase it was measured against, so clear it when
  // the phrase changes instead of showing a stale verdict.
  useEffect(() => {
    phraseRef.current = phrase;
    setOutcome(null);
    setError(null);
    setTransientCount(0);
  }, [phrase]);

  const detectedCount = samples.filter(
    (sample) =>
      sample.kind === kind &&
      sampleMatchesPhrase(sample, phrase) &&
      sample.detected === true,
  ).length;

  const run = async () => {
    const requested = phrase;
    setRunning(true);
    setError(null);
    setOutcome(null);
    try {
      const result = await testVoiceActivationPhrase(requested);
      if (phraseRef.current !== requested) return;
      setOutcome({ detected: result.detected, heard: result.heard });
    } catch (cause) {
      if (phraseRef.current !== requested) return;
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
  const blockedReason = practiceBlockedReason(intl, enabled, phrase);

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
      {blockedReason ? (
        <Typography variant="caption" color="text.secondary">
          {blockedReason}
        </Typography>
      ) : null}
      <PracticeCaption
        confirmed={confirmed}
        count={Math.max(detectedCount, transientCount)}
        recording={recorderOpen}
      />
      <PhraseRecorder
        kind={kind}
        open={recorderOpen}
        draftPhrase={phrase}
        onClose={() => setRecorderOpen(false)}
        onUse={onPhrase}
        onRecordedCount={setTransientCount}
      />
    </Stack>
  );
};

type SavedRecordingsProps = {
  samples: VoiceActivationSample[];
  currentStart: string;
  currentStop: string;
  activationEnabled: boolean;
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
  replaceDisabled: boolean;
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
  replaceDisabled,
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
          disabled={replaceDisabled}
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
          {intl.formatNumber(sample.durationMs / 1000, {
            style: "unit",
            unit: "second",
            unitDisplay: "narrow",
            maximumFractionDigits: 1,
          })}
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

/**
 * Offers Undo for a clip removal. The descriptor is already gone, so the action
 * restores it from the descriptor the deferred delete is holding.
 */
const showSamplesRemovedToast = (
  intl: IntlShape,
  ids: readonly string[],
): void => {
  if (ids.length === 0) return;
  const expiresAt = Date.now() + VOICE_SAMPLE_UNDO_MS;
  const seconds = VOICE_SAMPLE_UNDO_MS / 1000;
  showSnackbar(
    ids.length === 1
      ? intl.formatMessage(
          {
            defaultMessage:
              "Recording removed. Undo available for {seconds, plural, one {# second} other {# seconds}}.",
          },
          { seconds },
        )
      : intl.formatMessage(
          {
            defaultMessage:
              "Recordings removed. Undo available for {seconds, plural, one {# second} other {# seconds}}.",
          },
          { seconds },
        ),
    {
      mode: "success",
      duration: VOICE_SAMPLE_UNDO_MS,
      action: {
        label: intl.formatMessage({ defaultMessage: "Undo" }),
        expiresAt,
        onClick: () => {
          void undoVoiceActivationSampleDeletes(ids).then((restored) => {
            if (restored) return;
            showErrorSnackbar(
              intl.formatMessage({ defaultMessage: "Unable to undo delete." }),
            );
          });
        },
      },
    },
  );
};

/** Replays and deletes the clips saved by testing while retention is on. */
const SavedRecordings = ({
  samples,
  currentStart,
  currentStop,
  activationEnabled,
}: SavedRecordingsProps) => {
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const intl = useIntl();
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
      const removed = await deleteVoiceActivationSample(id);
      if (removed) showSamplesRemovedToast(intl, [id]);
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
          // Replacing while activation is on is rejected natively, so do not
          // offer it. Matches the phrase recorder, which is disabled then.
          replaceDisabled={activationEnabled || replacingId === sample.id}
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

type VoiceActivationPreferences = ReturnType<typeof getMyUserPreferences>;

const selectVoiceActivationPhraseSettings = (
  prefs: VoiceActivationPreferences,
) => ({
  enabled: prefs?.voiceActivationEnabled ?? false,
  startPhrase: effectiveVoiceActivationStartPhrase(
    prefs?.voiceActivationStartPhrase,
  ),
  stopPhrase: effectiveVoiceActivationStopPhrase(
    prefs?.voiceActivationStopPhrase,
  ),
  sensitivity: prefs?.voiceActivationSensitivity ?? "balanced",
});

const selectVoiceActivationFeedbackSettings = (
  prefs: VoiceActivationPreferences,
) => ({
  visual: prefs?.voiceActivationVisualFeedback ?? true,
  audible: prefs?.voiceActivationAudibleFeedback ?? true,
  retain: prefs?.voiceActivationRetainSamples ?? true,
  samplesJson: prefs?.voiceActivationSamples ?? "[]",
});

const selectVoiceActivationSettings = (state: AppState) => {
  const prefs = getMyUserPreferences(state);
  return {
    ...selectVoiceActivationPhraseSettings(prefs),
    ...selectVoiceActivationFeedbackSettings(prefs),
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
    error={invalid}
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

type PhraseAccordionProps = {
  kind: VoiceActivationSampleKind;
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
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
};

/**
 * One phrase, edited in place.
 *
 * The phrase editor used to open a second dialog from the settings dialog, and
 * the record flow opened a third. Nested modals lose the surrounding context
 * and make Escape ambiguous, so the editor is a disclosure inside the same
 * card instead: the summary states the current phrase and the panel holds the
 * input, the test and the recorder.
 */
const PhraseAccordion = ({
  kind,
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
  expanded,
  onExpandedChange,
}: PhraseAccordionProps) => {
  const id = useId();
  return (
    <Accordion
      data-phrase-kind={kind}
      expanded={expanded}
      onChange={(_event, next) => onExpandedChange(next)}
      disableGutters
      square
      elevation={0}
      sx={{
        bgcolor: "transparent",
        boxShadow: "none",
        borderRadius: 0,
        "&:before": { display: "none" },
        "&.Mui-expanded": { m: 0 },
      }}
    >
      <AccordionSummary
        id={`${id}-summary`}
        aria-controls={`${id}-panel`}
        expandIcon={<ChevronDown size={20} strokeWidth={1.9} />}
        sx={{
          ...rowSx,
          minHeight: 56,
          "&.Mui-expanded": { minHeight: 56 },
          "& .MuiAccordionSummary-content": {
            m: 0,
            alignItems: "center",
            gap: 2,
          },
          "& .MuiAccordionSummary-content.Mui-expanded": { m: 0 },
          "& .MuiAccordionSummary-expandIconWrapper": {
            color: "text.secondary",
          },
        }}
      >
        <SettingRowLabel
          icon={
            kind === "start" ? (
              <Play {...settingGlyphProps} />
            ) : (
              <Square {...settingGlyphProps} />
            )
          }
        >
          <SettingRowText
            title={title}
            description={description}
            rootComponent="span"
          />
        </SettingRowLabel>
        <Box sx={controlColumnSx}>
          <SettingRowValue value={phraseDisplayValue(value)} />
        </Box>
      </AccordionSummary>
      <AccordionDetails id={`${id}-panel`} sx={{ px: 2, pt: 0, pb: 2 }}>
        <Stack spacing={1.5}>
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
      </AccordionDetails>
    </Accordion>
  );
};

const EnableAlerts = ({
  enableError,
  disableError,
  enabled,
  status,
  modelMissing,
  onDownload,
}: {
  enableError: boolean;
  disableError: DisableFailure | null;
  enabled: boolean;
  status: string;
  modelMissing: boolean;
  onDownload: () => void;
}) => {
  if (enableError) {
    return (
      <Alert severity="warning" sx={{ mx: 2, mb: 1 }}>
        <FormattedMessage defaultMessage="Voice activation could not be enabled. Check that the local model is downloaded and a microphone is available, then try again." />
      </Alert>
    );
  }
  if (disableError === "save-failed") {
    return (
      <Alert severity="warning" sx={{ mx: 2, mb: 1 }}>
        <FormattedMessage defaultMessage="Voice activation stopped listening, but the change was not saved, so it turns back on next launch. Try again." />
      </Alert>
    );
  }
  if (disableError === "stop-failed") {
    return (
      <Alert severity="warning" sx={{ mx: 2, mb: 1 }}>
        <FormattedMessage defaultMessage="Voice activation could not be turned off. The microphone may still be listening. Try again." />
      </Alert>
    );
  }
  if (enabled && modelMissing) {
    return (
      <Alert
        severity="info"
        sx={{ mx: 2, mb: 1 }}
        action={
          <Button color="inherit" size="small" onClick={onDownload}>
            <FormattedMessage defaultMessage="Download" />
          </Button>
        }
      >
        <FormattedMessage defaultMessage="The speech model is not downloaded. Download it to start listening." />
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
  activationEnabled,
}: {
  samples: VoiceActivationSample[];
  retain: boolean;
  currentStart: string;
  currentStop: string;
  activationEnabled: boolean;
}) => {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearError, setClearError] = useState(false);
  const intl = useIntl();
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
        onChange={togglePageSetting(
          setVoiceActivationRetainSamples,
          "settings: voice activation retain samples",
        )}
      />
      <RowNote>
        <RetentionNote retain={retain} empty={samples.length === 0} />
      </RowNote>
      <SavedRecordings
        samples={samples}
        currentStart={currentStart}
        currentStop={currentStop}
        activationEnabled={activationEnabled}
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
          <FormattedMessage defaultMessage="Could not remove the recordings. Try again." />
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
          const clearing = clearVoiceActivationSamples();
          logOnRejection(clearing, "settings: clear voice activation samples");
          void clearing
            .then((removed) => showSamplesRemovedToast(intl, removed))
            .catch(() => setClearError(true));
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

type DisableFailure = "stop-failed" | "save-failed";

/** A phrase write reports a rolled-back restart as a marked error, so the
 *  dialog can show its message instead of a generic save failure. */
const isRestartFailure = (cause: unknown): cause is Error =>
  cause instanceof Error &&
  (cause as Error & Record<string, unknown>)[RESTART_FAILED_FLAG] === true;

/** A disable that stopped the worker and then failed to save must not report a
 *  microphone that may still be listening. */
const isStoppedNotSaved = (cause: unknown): cause is Error =>
  cause instanceof Error &&
  (cause as Error & Record<string, unknown>)[VOICE_ACTIVATION_STOPPED_FLAG] ===
    true;

const persistPhrase = (
  save: () => Promise<void>,
  setSaveError: (value: string | null) => void,
  failureMessage: string,
) => {
  setSaveError(null);
  void save().catch((cause) => {
    getLogger().warning(
      `voice activation phrase save failed: ${errorText(cause)}`,
    );
    // A restart failure means the preference was written, so report the restart
    // message rather than a save failure the user cannot act on.
    setSaveError(isRestartFailure(cause) ? cause.message : failureMessage);
  });
};

const applyEnableChange = (
  next: boolean,
  setEnableError: (value: boolean) => void,
  setDisableError: (value: DisableFailure | null) => void,
): Promise<void> => {
  setEnableError(false);
  setDisableError(null);
  const reportFailure = (cause?: unknown) => {
    if (next) return setEnableError(true);
    setDisableError(isStoppedNotSaved(cause) ? "save-failed" : "stop-failed");
  };
  return setVoiceActivationEnabled(next)
    .then((ok) => {
      if (!ok) reportFailure();
    })
    .catch((cause) => {
      // A thrown failure (a failed preference write, a rejected stop) never
      // reaches the `.then`, so surface it here instead of leaving an
      // unhandled rejection and a switch that reports no outcome.
      getLogger().warning(
        `voice activation toggle failed: ${errorText(cause)}`,
      );
      reportFailure(cause);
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
  disableError,
  enabling,
  busy,
  status,
  onEnableChange,
}: {
  enabled: boolean;
  canEnable: boolean;
  enableError: boolean;
  disableError: DisableFailure | null;
  enabling: boolean;
  busy: boolean;
  status: string;
  onEnableChange: (next: boolean) => void;
}) => {
  const modelMissing = useVoiceActivationModelMissing(enabled, enabling);
  return (
    <Box sx={dialogCardSx}>
      <SettingToggleRow
        settingKey="voice_activation_enabled"
        title={
          <FormattedMessage defaultMessage="Hands-free voice activation" />
        }
        description={
          enabling ? (
            <FormattedMessage defaultMessage="Preparing the local speech model. The first run downloads about 226 MB." />
          ) : (
            <FormattedMessage defaultMessage="Say a phrase to start and stop dictating. Detection runs on this device." />
          )
        }
        checked={enabled}
        disabled={busy || (!canEnable && !enabled)}
        icon={<Mic {...settingGlyphProps} />}
        onChange={(event) => onEnableChange(event.target.checked)}
      />
      <EnableAlerts
        enableError={enableError}
        disableError={disableError}
        enabled={enabled}
        status={status}
        modelMissing={modelMissing}
        onDownload={() => onEnableChange(true)}
      />
      {enabled ? (
        <RowNote>
          <FormattedMessage defaultMessage="The microphone stays active while this is on. On a Bluetooth headset, keeping the microphone active switches it to the call profile, so playback sounds like a phone call and the battery drains faster." />
        </RowNote>
      ) : null}
    </Box>
  );
};

const PhraseRow = ({
  kind,
  value,
  invalid,
  enabled,
  samples,
  expanded,
  onChange,
  onBlur,
  onPhrase,
  onExpandedChange,
}: {
  kind: VoiceActivationSampleKind;
  value: string;
  invalid: boolean;
  enabled: boolean;
  samples: VoiceActivationSample[];
  expanded: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
  onPhrase: (phrase: string) => void;
  onExpandedChange: (expanded: boolean) => void;
}) => {
  const intl = useIntl();
  const isStart = kind === "start";
  return (
    <PhraseAccordion
      kind={kind}
      title={
        isStart ? (
          <FormattedMessage defaultMessage="Start phrase" />
        ) : (
          <FormattedMessage defaultMessage="Stop phrase" />
        )
      }
      description={
        isStart ? (
          <FormattedMessage defaultMessage="Say this to begin dictating." />
        ) : (
          <FormattedMessage defaultMessage="Say this to finish dictating." />
        )
      }
      value={value}
      onChange={onChange}
      onBlur={onBlur}
      placeholder={
        isStart
          ? intl.formatMessage({ defaultMessage: "Hey Maus" })
          : intl.formatMessage({ defaultMessage: "Stop listening" })
      }
      ariaLabel={
        isStart
          ? intl.formatMessage({ defaultMessage: "Start phrase" })
          : intl.formatMessage({ defaultMessage: "Stop phrase" })
      }
      invalid={invalid}
      enabled={enabled}
      samples={samples}
      onPhrase={onPhrase}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
    />
  );
};

type VoiceActivationDialogState = {
  startDraft: string;
  stopDraft: string;
  error: VoiceActivationPhraseError | null;
  showError: boolean;
  saveError: string | null;
  canEnable: boolean;
  usingDefaults: boolean;
  enabled: boolean;
  samples: VoiceActivationSample[];
  expandedPhrase: VoiceActivationSampleKind | null;
  onExpandedChange: (kind: VoiceActivationSampleKind | null) => void;
  onStartChange: (value: string) => void;
  onStopChange: (value: string) => void;
  onStartBlur: () => void;
  onStopBlur: () => void;
  onStartPhrase: (phrase: string) => void;
  onStopPhrase: (phrase: string) => void;
  onReset: () => void;
  retain: boolean;
  currentStart: string;
  currentStop: string;
  sensitivity: VoiceActivationSensitivityValue;
  visual: boolean;
  audible: boolean;
};

const PhraseRows = ({ state }: { state: VoiceActivationDialogState }) => {
  // A pair-level error such as `same` marks both fields; a one-sided error
  // marks only the phrase that fails, so the red border points at the fix.
  const invalidStart =
    state.showError &&
    (state.error === "same" ||
      state.error === "overlap" ||
      !isVoiceActivationPhraseUsable(state.startDraft));
  const invalidStop =
    state.showError &&
    (state.error === "same" ||
      state.error === "overlap" ||
      !isVoiceActivationPhraseUsable(state.stopDraft));
  return (
    <>
      <PhraseRow
        kind="start"
        value={state.startDraft}
        invalid={invalidStart}
        enabled={state.enabled}
        samples={state.samples}
        expanded={state.expandedPhrase === "start"}
        onChange={state.onStartChange}
        onBlur={state.onStartBlur}
        onPhrase={state.onStartPhrase}
        onExpandedChange={(next) =>
          state.onExpandedChange(next ? "start" : null)
        }
      />
      <PhraseRow
        kind="stop"
        value={state.stopDraft}
        invalid={invalidStop}
        enabled={state.enabled}
        samples={state.samples}
        expanded={state.expandedPhrase === "stop"}
        onChange={state.onStopChange}
        onBlur={state.onStopBlur}
        onPhrase={state.onStopPhrase}
        onExpandedChange={(next) =>
          state.onExpandedChange(next ? "stop" : null)
        }
      />
    </>
  );
};

const PhrasesTab = ({ state }: { state: VoiceActivationDialogState }) => (
  <Box sx={dialogCardSx}>
    <PhraseRows state={state} />
    <PhraseErrorCaption error={state.showError ? state.error : null} />
    <PhraseFooter
      canEnable={state.canEnable}
      showError={state.showError}
      saveError={state.saveError}
      usingDefaults={state.usingDefaults}
      onReset={state.onReset}
    />
  </Box>
);

const SetupStep = ({
  done,
  label,
  detail,
  action,
}: {
  done: boolean;
  label: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
}) => (
  <Stack
    direction="row"
    spacing={1.5}
    sx={{ alignItems: "center", px: 2, py: 1.25 }}
  >
    {done ? (
      <CircleCheck
        {...settingGlyphProps}
        aria-hidden
        color="var(--app-palette-chrome)"
      />
    ) : (
      <Circle
        {...settingGlyphProps}
        aria-hidden
        color="var(--app-palette-text-disabled)"
      />
    )}
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography
        variant="body2"
        sx={{
          textDecoration: done ? "line-through" : "none",
          color: done ? "text.secondary" : "text.primary",
          fontWeight: done ? 400 : 600,
        }}
      >
        {label}
      </Typography>
      {detail ? (
        <Typography variant="caption" color="text.secondary">
          {detail}
        </Typography>
      ) : null}
    </Box>
    {action}
  </Stack>
);

const SetupChecklist = ({
  startDraft,
  stopDraft,
  enabled,
  canEnable,
  enableError,
  disableError,
  enabling,
  busy,
  status,
  onEditStart,
  onEditStop,
  onEnableChange,
}: {
  startDraft: string;
  stopDraft: string;
  enabled: boolean;
  canEnable: boolean;
  enableError: boolean;
  disableError: DisableFailure | null;
  enabling: boolean;
  busy: boolean;
  status: string;
  onEditStart: () => void;
  onEditStop: () => void;
  onEnableChange: (next: boolean) => void;
}) => {
  const intl = useIntl();
  const startReady = isVoiceActivationPhraseUsable(startDraft);
  const stopReady = isVoiceActivationPhraseUsable(stopDraft);
  const completed = Number(startReady) + Number(stopReady) + Number(enabled);
  const total = 3;
  const enableHint = canEnable ? (
    <FormattedMessage defaultMessage="The microphone stays active while this is on." />
  ) : (
    <FormattedMessage defaultMessage="Set both phrases before turning this on." />
  );
  const enableDetail = enabling ? (
    <FormattedMessage defaultMessage="Preparing the local speech model. The first run downloads about 226 MB." />
  ) : (
    enableHint
  );
  return (
    <Box sx={dialogCardSx}>
      <Stack sx={{ px: 2, pt: 2, pb: 1 }}>
        <Stack
          direction="row"
          sx={{ justifyContent: "space-between", alignItems: "baseline" }}
        >
          <Typography
            id="voice-activation-setup-heading"
            variant="subtitle2"
            component="h3"
          >
            <FormattedMessage defaultMessage="Set up voice activation" />
          </Typography>
          <Typography variant="caption" color="text.secondary">
            <FormattedMessage
              defaultMessage="{completed} of {total}"
              values={{ completed, total }}
            />
          </Typography>
        </Stack>
        <LinearProgress
          variant="determinate"
          aria-labelledby="voice-activation-setup-heading"
          value={(completed / total) * 100}
          sx={{ mt: 1, ...progressBarSx }}
        />
      </Stack>
      <SetupStep
        done={startReady}
        label={<FormattedMessage defaultMessage="Choose a start phrase" />}
        detail={phraseDisplayValue(startDraft)}
        action={
          <Button size="small" onClick={onEditStart}>
            <FormattedMessage defaultMessage="Edit" />
          </Button>
        }
      />
      <SetupStep
        done={stopReady}
        label={<FormattedMessage defaultMessage="Choose a stop phrase" />}
        detail={phraseDisplayValue(stopDraft)}
        action={
          <Button size="small" onClick={onEditStop}>
            <FormattedMessage defaultMessage="Edit" />
          </Button>
        }
      />
      <SetupStep
        done={enabled}
        label={<FormattedMessage defaultMessage="Turn on voice activation" />}
        detail={enableDetail}
        action={
          <Switch
            checked={enabled}
            onChange={(event) => onEnableChange(event.target.checked)}
            // Turning off is never blocked by phrase state; only turning on is.
            // Any in-flight operation blocks the switch, enable or disable.
            disabled={(!canEnable && !enabled) || busy}
            slotProps={{
              input: {
                "aria-label": intl.formatMessage({
                  defaultMessage: "Turn on voice activation",
                }),
              },
            }}
          />
        }
      />
      <EnableAlerts
        enableError={enableError}
        disableError={disableError}
        enabled={enabled}
        status={status}
        modelMissing={false}
        onDownload={() => onEnableChange(true)}
      />
    </Box>
  );
};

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

const VoiceActivationTabContent = ({
  tab,
  state,
}: {
  tab: VoiceActivationTab;
  state: VoiceActivationDialogState;
}) => {
  if (tab === "behavior") {
    return (
      <BehaviorTab
        sensitivity={state.sensitivity}
        visual={state.visual}
        audible={state.audible}
        onSensitivityChange={(value) =>
          logOnRejection(
            Promise.resolve(setVoiceActivationSensitivity(value)),
            "settings: voice activation sensitivity",
          )
        }
        onVisualChange={(checked) =>
          logOnRejection(
            Promise.resolve(setVoiceActivationVisualFeedback(checked)),
            "settings: voice activation visual feedback",
          )
        }
        onAudibleChange={(checked) =>
          logOnRejection(
            Promise.resolve(setVoiceActivationAudibleFeedback(checked)),
            "settings: voice activation audible feedback",
          )
        }
      />
    );
  }
  if (tab === "recordings") {
    return (
      <SavedRecordingsSection
        samples={state.samples}
        retain={state.retain}
        currentStart={state.currentStart}
        currentStop={state.currentStop}
        activationEnabled={state.enabled}
      />
    );
  }
  return <PhrasesTab state={state} />;
};

const VoiceActivationSettingRow = ({
  enabled,
  status,
  onOpen,
}: {
  enabled: boolean;
  status: string;
  onOpen: () => void;
}) => (
  <SettingGroup title={<FormattedMessage defaultMessage="Voice activation" />}>
    <SettingRow
      settingKey="voice_activation"
      title={<FormattedMessage defaultMessage="Hands-free voice activation" />}
      description={
        <FormattedMessage defaultMessage="Say a phrase to start and stop dictating. Detection runs on this device." />
      }
      icon={<Mic {...settingGlyphProps} />}
      control={enabled ? <StatusChip status={status} /> : undefined}
      action={{ label: <FormattedMessage defaultMessage="Configure" /> }}
      onClick={onOpen}
    />
  </SettingGroup>
);

const SetupOrEnableCard = ({
  state,
  status,
  enableError,
  disableError,
  enabling,
  busy,
  onEnableChange,
  onEditStart,
  onEditStop,
}: {
  state: VoiceActivationDialogState;
  status: string;
  enableError: boolean;
  disableError: DisableFailure | null;
  enabling: boolean;
  busy: boolean;
  onEnableChange: (next: boolean) => void;
  onEditStart: () => void;
  onEditStop: () => void;
}) => {
  if (state.enabled) {
    return (
      <EnableCard
        enabled={state.enabled}
        canEnable={state.canEnable}
        enableError={enableError}
        disableError={disableError}
        enabling={enabling}
        busy={busy}
        status={status}
        onEnableChange={onEnableChange}
      />
    );
  }
  return (
    <SetupChecklist
      startDraft={state.startDraft}
      stopDraft={state.stopDraft}
      enabled={state.enabled}
      canEnable={state.canEnable}
      enableError={enableError}
      disableError={disableError}
      enabling={enabling}
      busy={busy}
      status={status}
      onEditStart={onEditStart}
      onEditStop={onEditStop}
      onEnableChange={onEnableChange}
    />
  );
};

const VoiceActivationDialogBody = ({
  state,
  status,
  enableError,
  disableError,
  enabling,
  busy,
  activeTab,
  onTabChange,
  onEnableChange,
}: {
  state: VoiceActivationDialogState;
  status: string;
  enableError: boolean;
  disableError: DisableFailure | null;
  enabling: boolean;
  busy: boolean;
  activeTab: VoiceActivationTab;
  onTabChange: (tab: VoiceActivationTab) => void;
  onEnableChange: (next: boolean) => void;
}) => {
  const intl = useIntl();
  return (
    <DialogContent>
      <Stack spacing={2}>
        <SetupOrEnableCard
          state={state}
          status={status}
          enableError={enableError}
          disableError={disableError}
          enabling={enabling}
          busy={busy}
          onEnableChange={onEnableChange}
          onEditStart={() => {
            state.onExpandedChange("start");
            onTabChange("phrases");
          }}
          onEditStop={() => {
            state.onExpandedChange("stop");
            onTabChange("phrases");
          }}
        />
        <SegmentedControl
          value={activeTab}
          options={[
            {
              value: "phrases",
              label: intl.formatMessage({ defaultMessage: "Phrases" }),
            },
            {
              value: "behavior",
              label: intl.formatMessage({ defaultMessage: "Behavior" }),
              disabled: !state.enabled,
            },
            {
              value: "recordings",
              label: intl.formatMessage({ defaultMessage: "Recordings" }),
            },
          ]}
          onChange={onTabChange}
          align="center"
          ariaLabel={intl.formatMessage({
            defaultMessage: "Voice activation sections",
          })}
        />
        {state.enabled ? null : (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ textAlign: "center" }}
          >
            <FormattedMessage defaultMessage="Turn on voice activation to change how it behaves." />
          </Typography>
        )}
        <VoiceActivationTabContent tab={activeTab} state={state} />
      </Stack>
    </DialogContent>
  );
};

const VoiceActivationDialog = ({
  open,
  onClose,
  state,
  status,
  enableError,
  disableError,
  enabling,
  busy,
  activeTab,
  onTabChange,
  onEnableChange,
}: {
  open: boolean;
  onClose: () => void;
  state: VoiceActivationDialogState;
  status: string;
  enableError: boolean;
  disableError: DisableFailure | null;
  enabling: boolean;
  busy: boolean;
  activeTab: VoiceActivationTab;
  onTabChange: (tab: VoiceActivationTab) => void;
  onEnableChange: (next: boolean) => void;
}) => (
  <Dialog
    open={open}
    onClose={onClose}
    fullWidth
    maxWidth="sm"
    aria-labelledby="voice-activation-dialog-title"
  >
    <DialogTitle id="voice-activation-dialog-title">
      <FormattedMessage defaultMessage="Voice activation" />
    </DialogTitle>
    <VoiceActivationDialogBody
      state={state}
      status={status}
      enableError={enableError}
      disableError={disableError}
      enabling={enabling}
      busy={busy}
      activeTab={activeTab}
      onTabChange={onTabChange}
      onEnableChange={onEnableChange}
    />
    <DialogActions>
      <Button onClick={onClose}>
        <FormattedMessage defaultMessage="Done" />
      </Button>
    </DialogActions>
  </Dialog>
);

const useVoiceActivationDrafts = (startPhrase: string, stopPhrase: string) => {
  const [startDraft, setStartDraft] = useSyncedDraft(startPhrase);
  const [stopDraft, setStopDraft] = useSyncedDraft(stopPhrase);
  const [saveError, setSaveError] = useState<string | null>(null);
  const intl = useIntl();

  const savePhrase = (save: () => Promise<void>) =>
    persistPhrase(
      save,
      setSaveError,
      intl.formatMessage({
        defaultMessage:
          "Failed to save voice activation settings. Please try again.",
      }),
    );

  // A draft that is not a usable pair is kept in the field but never persisted,
  // so a half-typed phrase cannot be saved and then fail to restore on startup.
  const pairValid =
    validateVoiceActivationPhrases(startDraft, stopDraft) === null;

  // Save the whole valid draft pair in one write, so an edited stop phrase is
  // not left unsaved behind a start edit that made the pair valid first.
  const savePair = () => {
    if (!pairValid) return;
    if (startDraft === startPhrase && stopDraft === stopPhrase) {
      // The saved pair is valid and unchanged, so a stale save error no longer
      // applies and must not keep activation blocked.
      setSaveError(null);
      return;
    }
    savePhrase(() => setVoiceActivationPhrases(startDraft, stopDraft));
  };

  const saveStart = savePair;
  const saveStop = savePair;

  const resetPhrases = () =>
    resetPhrasesToDefault(savePhrase, setStartDraft, setStopDraft);

  const editStart = (phrase: string) => {
    setStartDraft(phrase);
    if (validateVoiceActivationPhrases(phrase, stopDraft) === null) {
      savePhrase(() => setVoiceActivationPhrases(phrase, stopDraft));
    }
  };

  const editStop = (phrase: string) => {
    setStopDraft(phrase);
    if (validateVoiceActivationPhrases(startDraft, phrase) === null) {
      savePhrase(() => setVoiceActivationPhrases(startDraft, phrase));
    }
  };

  return {
    startDraft,
    stopDraft,
    setStartDraft,
    setStopDraft,
    saveStart,
    saveStop,
    resetPhrases,
    editStart,
    editStop,
    saveError,
  };
};

const useVoiceActivationDialogValues = ({
  drafts,
  startPhrase,
  stopPhrase,
  enabled,
  tab,
}: {
  drafts: ReturnType<typeof useVoiceActivationDrafts>;
  startPhrase: string;
  stopPhrase: string;
  enabled: boolean;
  tab: VoiceActivationTab;
}) => {
  const error = validateVoiceActivationPhrases(
    drafts.startDraft,
    drafts.stopDraft,
  );
  // The saved value is trimmed, so compare trimmed drafts. Otherwise a trailing
  // space leaves `dirty` true forever and blocks enabling.
  const dirty =
    drafts.startDraft.trim() !== startPhrase ||
    drafts.stopDraft.trim() !== stopPhrase;
  // Turning on starts the worker from the saved phrases. A draft that is not
  // saved yet, or whose save failed, would start it with the previous phrases
  // while the dialog shows the new ones, so enabling waits for a clean save.
  const canEnable = error === null && drafts.saveError === null && !dirty;
  const showError = shouldShowPhraseError(
    error,
    dirty,
    drafts.startDraft,
    drafts.stopDraft,
  );
  // Behavior only exists while the detector runs, so the tab is disabled
  // until the switch is on and the selection falls back to Phrases.
  const activeTab: VoiceActivationTab =
    tab === "behavior" && !enabled ? "phrases" : tab;
  const usingDefaults =
    drafts.startDraft === DEFAULT_VOICE_ACTIVATION_START_PHRASE &&
    drafts.stopDraft === DEFAULT_VOICE_ACTIVATION_STOP_PHRASE;
  return { error, canEnable, showError, activeTab, usingDefaults };
};

const useVoiceActivationDialogState = ({
  drafts,
  values,
  enabled,
  samples,
  sensitivity,
  visual,
  audible,
  retain,
  expandedPhrase,
  setExpandedPhrase,
  startPhrase,
  stopPhrase,
}: {
  drafts: ReturnType<typeof useVoiceActivationDrafts>;
  values: ReturnType<typeof useVoiceActivationDialogValues>;
  enabled: boolean;
  samples: VoiceActivationSample[];
  sensitivity: VoiceActivationSensitivityValue;
  visual: boolean;
  audible: boolean;
  retain: boolean;
  expandedPhrase: VoiceActivationSampleKind | null;
  setExpandedPhrase: (kind: VoiceActivationSampleKind | null) => void;
  startPhrase: string;
  stopPhrase: string;
}): VoiceActivationDialogState => ({
  startDraft: drafts.startDraft,
  stopDraft: drafts.stopDraft,
  error: values.error,
  showError: values.showError,
  saveError: drafts.saveError,
  canEnable: values.canEnable,
  usingDefaults: values.usingDefaults,
  enabled,
  samples,
  expandedPhrase,
  onExpandedChange: setExpandedPhrase,
  onStartChange: drafts.setStartDraft,
  onStopChange: drafts.setStopDraft,
  onStartBlur: drafts.saveStart,
  onStopBlur: drafts.saveStop,
  onStartPhrase: drafts.editStart,
  onStopPhrase: drafts.editStop,
  onReset: drafts.resetPhrases,
  retain,
  currentStart: startPhrase,
  currentStop: stopPhrase,
  sensitivity,
  visual,
  audible,
});

export const VoiceActivationSettingsSection = () => {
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
  const drafts = useVoiceActivationDrafts(startPhrase, stopPhrase);
  const [enableError, setEnableError] = useState(false);
  const [disableError, setDisableError] = useState<DisableFailure | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expandedPhrase, setExpandedPhrase] =
    useState<VoiceActivationSampleKind | null>(null);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<VoiceActivationTab>("phrases");
  const values = useVoiceActivationDialogValues({
    drafts,
    startPhrase,
    stopPhrase,
    enabled,
    tab,
  });
  const state = useVoiceActivationDialogState({
    drafts,
    values,
    enabled,
    samples,
    sensitivity,
    visual,
    audible,
    retain,
    expandedPhrase,
    setExpandedPhrase,
    startPhrase,
    stopPhrase,
  });

  const onEnableChange = (next: boolean) => {
    // One operation at a time. A disable that is still running must not let the
    // user start an enable whose `.finally` then clears the busy flag while the
    // model download is still going.
    if (busy) return;
    setBusy(true);
    if (next) setEnabling(true);
    void applyEnableChange(next, setEnableError, setDisableError).finally(
      () => {
        setBusy(false);
        setEnabling(false);
      },
    );
  };

  return (
    <>
      <VoiceActivationSettingRow
        enabled={enabled}
        status={enabling ? "Preparing" : status}
        onOpen={() => setOpen(true)}
      />
      <VoiceActivationDialog
        open={open}
        onClose={() => setOpen(false)}
        state={state}
        status={status}
        enableError={enableError}
        disableError={disableError}
        enabling={enabling}
        busy={busy}
        activeTab={values.activeTab}
        onTabChange={setTab}
        onEnableChange={onEnableChange}
      />
    </>
  );
};
