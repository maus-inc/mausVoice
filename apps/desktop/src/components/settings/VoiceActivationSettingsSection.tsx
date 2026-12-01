import { invoke } from "@tauri-apps/api/core";
import {
  Eye,
  Gauge,
  MessageSquare,
  Mic,
  Play,
  Square,
  Trash2,
  Volume2,
} from "lucide-react";
import {
  Button,
  IconButton,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";

import {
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
  MIN_VOICE_ACTIVATION_SAMPLES,
  parseVoiceActivationSamples,
  validateVoiceActivationPhrases,
  type VoiceActivationPhraseError,
  type VoiceActivationSample,
  type VoiceActivationSampleKind,
} from "../../utils/voice-activation.utils";
import { SettingGroup, SettingRow, SettingToggleRow } from "./SettingRow";
import { SettingSelect } from "./SettingRowControls";
import { settingGlyphProps } from "./setting-row-chassis";

const SENSITIVITIES = ["low", "balanced", "high"] as const;

const PHRASE_ERROR_ID = "voice-activation-phrase-error";

const STARTING_STATES: ReadonlySet<string> = new Set([
  "Initialising",
  "WakeDetected",
  "Starting",
]);
const FINALISING_STATES: ReadonlySet<string> = new Set([
  "StopDetected",
  "Finalising",
]);

const STARTING_MESSAGE = { defaultMessage: "Starting" };
const FINALISING_MESSAGE = { defaultMessage: "Finalising" };
const OFF_MESSAGE = { defaultMessage: "Off" };
const STATUS_MESSAGES: Record<string, { defaultMessage: string }> = {
  Armed: { defaultMessage: "Listening" },
  Dictating: { defaultMessage: "Dictating" },
  Recovering: { defaultMessage: "Recovering" },
  Unavailable: { defaultMessage: "Unavailable" },
};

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

const getStatusLabel = (intl: IntlShape, status: string): string => {
  if (STARTING_STATES.has(status)) {
    return intl.formatMessage(STARTING_MESSAGE);
  }
  if (FINALISING_STATES.has(status)) {
    return intl.formatMessage(FINALISING_MESSAGE);
  }
  return intl.formatMessage(STATUS_MESSAGES[status] ?? OFF_MESSAGE);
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

type PhraseTesterProps = {
  kind: "start" | "stop";
  phrase: string;
  disabled: boolean;
};

/**
 * Records a short clip and shows whether the phrase was recognised, so the user
 * can confirm it works with their voice and accent before enabling activation.
 */
const PhraseTester = ({ kind, phrase, disabled }: PhraseTesterProps) => {
  const intl = useIntl();
  const [status, setStatus] = useState<"idle" | "testing" | "done" | "error">(
    "idle",
  );
  const [message, setMessage] = useState("");

  // A result belongs to the phrase it was measured against, so clear it when
  // the phrase changes instead of showing a stale verdict.
  useEffect(() => {
    setStatus("idle");
    setMessage("");
  }, [phrase]);

  const run = async () => {
    setStatus("testing");
    setMessage("");
    try {
      const result = await testVoiceActivationPhrase(phrase);
      setStatus("done");
      if (result.detected) {
        setMessage(
          intl.formatMessage({
            defaultMessage: "Detected. This phrase works.",
          }),
        );
      } else if (result.heard) {
        setMessage(
          intl.formatMessage(
            { defaultMessage: "Not detected. We heard: {heard}" },
            { heard: result.heard },
          ),
        );
      } else {
        setMessage(
          intl.formatMessage({
            defaultMessage: "Not detected. No speech was heard.",
          }),
        );
      }
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };

  const label =
    kind === "start"
      ? intl.formatMessage({ defaultMessage: "Test start phrase" })
      : intl.formatMessage({ defaultMessage: "Test stop phrase" });

  return (
    <Stack
      direction="row"
      spacing={1}
      sx={{ px: 2, pb: 1, flexWrap: "wrap", alignItems: "center" }}
    >
      <Button
        size="small"
        variant="outlined"
        onClick={() => void run()}
        disabled={disabled || status === "testing"}
      >
        {status === "testing"
          ? intl.formatMessage({ defaultMessage: "Listening..." })
          : label}
      </Button>
      {message ? (
        <Typography
          variant="caption"
          sx={{
            color: status === "error" ? "error.main" : "text.secondary",
          }}
          role={status === "error" ? "alert" : undefined}
        >
          {message}
        </Typography>
      ) : null}
    </Stack>
  );
};

type VoiceSamplesProps = {
  startPhrase: string;
  stopPhrase: string;
  samples: VoiceActivationSample[];
  enabled: boolean;
};

/**
 * Records, replays, and deletes pronunciation samples. The matcher does not
 * train on them, so they exist only so the user can hear the phrase back and
 * re-test it. Samples stay on this device and never reach a provider.
 */
const VoiceSamples = ({
  startPhrase,
  stopPhrase,
  samples,
  enabled,
}: VoiceSamplesProps) => {
  const intl = useIntl();
  const [busyKind, setBusyKind] = useState<VoiceActivationSampleKind | null>(
    null,
  );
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

  const record = async (kind: VoiceActivationSampleKind) => {
    const phrase = kind === "start" ? startPhrase : stopPhrase;
    setBusyKind(kind);
    report("");
    try {
      const result = await recordVoiceActivationSample(kind, phrase);
      report(
        result.detected
          ? intl.formatMessage({
              defaultMessage: "Sample recorded and the phrase was recognised.",
            })
          : intl.formatMessage({
              defaultMessage:
                "Sample recorded, but the phrase was not recognised. Try again.",
            }),
      );
    } catch (cause) {
      report(cause instanceof Error ? cause.message : String(cause), true);
    } finally {
      setBusyKind(null);
    }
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
      report(cause instanceof Error ? cause.message : String(cause), true);
    }
  };

  const remove = async (id: string) => {
    try {
      await deleteVoiceActivationSample(id);
    } catch (cause) {
      report(cause instanceof Error ? cause.message : String(cause), true);
    }
  };

  const startCount = samples.filter((sample) => sample.kind === "start").length;
  const stopCount = samples.filter((sample) => sample.kind === "stop").length;

  const sampleActionLabel = (
    action: "play" | "delete",
    kind: VoiceActivationSampleKind,
  ): string => {
    if (action === "play") {
      return kind === "start"
        ? intl.formatMessage({ defaultMessage: "Play start sample" })
        : intl.formatMessage({ defaultMessage: "Play stop sample" });
    }
    return kind === "start"
      ? intl.formatMessage({ defaultMessage: "Delete start sample" })
      : intl.formatMessage({ defaultMessage: "Delete stop sample" });
  };

  const recordButtonLabel = (kind: VoiceActivationSampleKind): string => {
    if (busyKind === kind) {
      return intl.formatMessage({ defaultMessage: "Recording..." });
    }
    return kind === "start"
      ? intl.formatMessage({ defaultMessage: "Record start sample" })
      : intl.formatMessage({ defaultMessage: "Record stop sample" });
  };

  return (
    <Stack spacing={1} sx={{ px: 2, pb: 1 }}>
      <Typography variant="caption" sx={{ color: "text.secondary" }}>
        <FormattedMessage
          defaultMessage="Record at least {count} samples of each phrase so you can replay them and confirm the phrase works with your voice. Samples stay on this device."
          values={{ count: MIN_VOICE_ACTIVATION_SAMPLES }}
        />
      </Typography>
      <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap" }}>
        {(["start", "stop"] as const).map((kind) => (
          <Button
            key={kind}
            size="small"
            variant="outlined"
            disabled={
              enabled ||
              busyKind !== null ||
              (kind === "start" ? startPhrase : stopPhrase).trim().length === 0
            }
            onClick={() => void record(kind)}
          >
            {recordButtonLabel(kind)}
          </Button>
        ))}
      </Stack>
      <Typography variant="caption" sx={{ color: "text.secondary" }}>
        {intl.formatMessage(
          { defaultMessage: "Start: {start} of {min}, stop: {stop} of {min}" },
          {
            start: startCount,
            stop: stopCount,
            min: MIN_VOICE_ACTIVATION_SAMPLES,
          },
        )}
      </Typography>
      {samples.length > 0 ? (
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
                aria-label={sampleActionLabel("play", sample.kind)}
                onClick={() => void play(sample.id)}
              >
                <Play {...settingGlyphProps} />
              </IconButton>
              <IconButton
                size="small"
                aria-label={sampleActionLabel("delete", sample.kind)}
                onClick={() => void remove(sample.id)}
              >
                <Trash2 {...settingGlyphProps} />
              </IconButton>
              <Typography variant="caption" sx={{ color: "text.secondary" }}>
                {(sample.durationMs / 1000).toFixed(1)}s
              </Typography>
            </Stack>
          ))}
        </Stack>
      ) : null}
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
    startPhrase: prefs?.voiceActivationStartPhrase ?? "",
    stopPhrase: prefs?.voiceActivationStopPhrase ?? "",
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
    aria-label={ariaLabel}
    aria-invalid={invalid}
    aria-describedby={invalid ? PHRASE_ERROR_ID : undefined}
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

  const error = validateVoiceActivationPhrases(startDraft, stopDraft);
  const canEnable = error === null;
  const showError = shouldShowPhraseError(error, startDraft, stopDraft);
  const invalid = showError && Boolean(error);

  const statusLabel = getStatusLabel(intl, status);

  const sensitivityLabels = {
    low: intl.formatMessage({ defaultMessage: "Low" }),
    balanced: intl.formatMessage({ defaultMessage: "Balanced" }),
    high: intl.formatMessage({ defaultMessage: "High" }),
  };

  return (
    <SettingGroup
      title={<FormattedMessage defaultMessage="Voice activation" />}
    >
      <SettingToggleRow
        settingKey="voice_activation_enabled"
        title={
          <FormattedMessage defaultMessage="Hands-free voice activation" />
        }
        description={
          <FormattedMessage defaultMessage="Start dictating when you say the start phrase, and stop when you say the stop phrase. Detection runs on this device." />
        }
        checked={enabled}
        disabled={!canEnable && !enabled}
        icon={<Mic {...settingGlyphProps} />}
        onChange={(event) =>
          void setVoiceActivationEnabled(event.target.checked)
        }
      />
      {enabled ? (
        <Typography
          variant="caption"
          role="status"
          aria-live="polite"
          sx={{ display: "block", px: 2, pb: 1, color: "text.secondary" }}
        >
          {statusLabel}
        </Typography>
      ) : null}
      <StartPhraseRow
        value={startDraft}
        onChange={setStartDraft}
        onBlur={() => void setVoiceActivationStartPhrase(startDraft)}
        placeholder={intl.formatMessage({ defaultMessage: "Hey Maus" })}
        ariaLabel={intl.formatMessage({ defaultMessage: "Start phrase" })}
        invalid={invalid}
      />
      <StopPhraseRow
        value={stopDraft}
        onChange={setStopDraft}
        onBlur={() => void setVoiceActivationStopPhrase(stopDraft)}
        placeholder={intl.formatMessage({ defaultMessage: "Stop listening" })}
        ariaLabel={intl.formatMessage({ defaultMessage: "Stop phrase" })}
        invalid={invalid}
      />
      {showError && error ? (
        <Typography
          id={PHRASE_ERROR_ID}
          role="alert"
          variant="caption"
          color="error"
          sx={{ display: "block", px: 2, pb: 1 }}
        >
          {getPhraseErrorMessage(intl, error)}
        </Typography>
      ) : null}
      <PhraseTester
        kind="start"
        phrase={startDraft}
        disabled={enabled || startDraft.trim().length === 0}
      />
      <PhraseTester
        kind="stop"
        phrase={stopDraft}
        disabled={enabled || stopDraft.trim().length === 0}
      />
      <SettingRow
        settingKey="voice_activation_sensitivity"
        title={<FormattedMessage defaultMessage="Sensitivity" />}
        description={
          <FormattedMessage defaultMessage="Higher sensitivity triggers more easily and ends faster." />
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
          <FormattedMessage defaultMessage="Flash the pill when a phrase is detected." />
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
          <FormattedMessage defaultMessage="Keep voice samples on this device" />
        }
        description={
          <FormattedMessage defaultMessage="Keep the samples you record so you can replay them. Samples never leave this device." />
        }
        checked={retain}
        icon={<MessageSquare {...settingGlyphProps} />}
        onChange={(event) =>
          void setVoiceActivationRetainSamples(event.target.checked)
        }
      />
      <VoiceSamples
        startPhrase={startDraft}
        stopPhrase={stopDraft}
        samples={samples}
        enabled={enabled}
      />
    </SettingGroup>
  );
};
