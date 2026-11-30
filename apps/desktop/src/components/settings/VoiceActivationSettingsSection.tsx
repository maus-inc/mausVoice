import { invoke } from "@tauri-apps/api/core";
import { Eye, Gauge, MessageSquare, Mic, Square, Volume2 } from "lucide-react";
import { TextField, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import {
  setVoiceActivationAudibleFeedback,
  setVoiceActivationEnabled,
  setVoiceActivationSensitivity,
  setVoiceActivationStartPhrase,
  setVoiceActivationStopPhrase,
  setVoiceActivationVisualFeedback,
} from "../../actions/voice-activation.actions";
import { useAppStore } from "../../store";
import { getMyUserPreferences } from "../../utils/user.utils";
import {
  validateVoiceActivationPhrases,
  type VoiceActivationPhraseError,
} from "../../utils/voice-activation.utils";
import { SettingGroup, SettingRow, SettingToggleRow } from "./SettingRow";
import { SettingSelect } from "./SettingRowControls";
import { settingGlyphProps } from "./setting-row-chassis";

const SENSITIVITIES = ["low", "balanced", "high"] as const;

export const VoiceActivationSettingsSection = () => {
  const intl = useIntl();
  const enabled = useAppStore(
    (state) => getMyUserPreferences(state)?.voiceActivationEnabled ?? false,
  );
  const startPhrase = useAppStore(
    (state) => getMyUserPreferences(state)?.voiceActivationStartPhrase ?? "",
  );
  const stopPhrase = useAppStore(
    (state) => getMyUserPreferences(state)?.voiceActivationStopPhrase ?? "",
  );
  const sensitivity = useAppStore(
    (state) =>
      getMyUserPreferences(state)?.voiceActivationSensitivity ?? "balanced",
  );
  const visual = useAppStore(
    (state) =>
      getMyUserPreferences(state)?.voiceActivationVisualFeedback ?? true,
  );
  const audible = useAppStore(
    (state) =>
      getMyUserPreferences(state)?.voiceActivationAudibleFeedback ?? true,
  );

  const [status, setStatus] = useState<string>("Disabled");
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

  const [startDraft, setStartDraft] = useState(startPhrase);
  const [stopDraft, setStopDraft] = useState(stopPhrase);
  useEffect(() => setStartDraft(startPhrase), [startPhrase]);
  useEffect(() => setStopDraft(stopPhrase), [stopPhrase]);

  const error = validateVoiceActivationPhrases(startDraft, stopDraft);
  const canEnable = error === null;
  const showError = Boolean(error) && Boolean(startDraft) && Boolean(stopDraft);

  const message = (value: VoiceActivationPhraseError): string => {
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

  const statusLabel = (() => {
    switch (status) {
      case "Armed":
        return intl.formatMessage({ defaultMessage: "Listening" });
      case "Initialising":
      case "WakeDetected":
      case "Starting":
        return intl.formatMessage({ defaultMessage: "Starting" });
      case "Dictating":
        return intl.formatMessage({ defaultMessage: "Dictating" });
      case "StopDetected":
      case "Finalising":
        return intl.formatMessage({ defaultMessage: "Finalising" });
      case "Recovering":
        return intl.formatMessage({ defaultMessage: "Recovering" });
      case "Unavailable":
        return intl.formatMessage({ defaultMessage: "Unavailable" });
      default:
        return intl.formatMessage({ defaultMessage: "Off" });
    }
  })();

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
          sx={{ display: "block", px: 2, pb: 1, color: "text.secondary" }}
        >
          {statusLabel}
        </Typography>
      ) : null}
      <SettingRow
        settingKey="voice_activation_start_phrase"
        title={<FormattedMessage defaultMessage="Start phrase" />}
        description={
          <FormattedMessage defaultMessage="Say this to begin dictating." />
        }
        icon={<MessageSquare {...settingGlyphProps} />}
        control={
          <TextField
            size="small"
            value={startDraft}
            onChange={(event) => setStartDraft(event.target.value)}
            onBlur={() => void setVoiceActivationStartPhrase(startDraft)}
            placeholder={intl.formatMessage({ defaultMessage: "Hey Maus" })}
          />
        }
      />
      <SettingRow
        settingKey="voice_activation_stop_phrase"
        title={<FormattedMessage defaultMessage="Stop phrase" />}
        description={
          <FormattedMessage defaultMessage="Say this to finish dictating." />
        }
        icon={<Square {...settingGlyphProps} />}
        control={
          <TextField
            size="small"
            value={stopDraft}
            onChange={(event) => setStopDraft(event.target.value)}
            onBlur={() => void setVoiceActivationStopPhrase(stopDraft)}
            placeholder={intl.formatMessage({
              defaultMessage: "Stop listening",
            })}
          />
        }
      />
      {showError && error ? (
        <Typography
          variant="caption"
          color="error"
          sx={{ display: "block", px: 2, pb: 1 }}
        >
          {message(error)}
        </Typography>
      ) : null}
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
    </SettingGroup>
  );
};
