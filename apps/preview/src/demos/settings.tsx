/** Settings row demos — the real `SettingRow` chassis in both themes. */
import {
  ChartColumn,
  CloudUpload,
  Eraser,
  Globe,
  HardDriveDownload,
  HardDriveUpload,
  Hourglass,
  Mic,
  Trash2,
  Volume2,
} from "lucide-react";
import { Box, Chip, Stack } from "@mui/material";
import { useState } from "react";
import {
  SettingGroup,
  SettingRow,
  SettingToggleRow,
} from "@desktop/components/settings/SettingRow";
import { settingGlyphProps } from "@desktop/components/settings/setting-row-chassis";
import { AiProviderRow } from "@desktop/components/settings/AiProviderRow";
import { LocalStyleProfilesSettings } from "@desktop/components/settings/LocalStyleProfilesSettings";
import type { AiProviderSummary } from "@desktop/utils/ai-provider-summary.utils";
import { DemoSection, Matrix, State } from "../components/demo-ui";

const providerKey = {
  id: "preview-openai",
  name: "Work OpenAI",
  provider: "openai" as const,
  keyFull: "sk-preview",
  keySuffix: "9f2c",
  credentialStatus: "usable" as const,
  credentialIssue: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const groqKey = {
  id: "preview-groq",
  name: "Personal Groq",
  provider: "groq" as const,
  keyFull: "sk-preview",
  keySuffix: "9f2c",
  credentialStatus: "usable" as const,
  credentialIssue: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const ollamaKey = {
  id: "preview-ollama",
  name: "Local Ollama",
  provider: "ollama" as const,
  keyFull: null,
  keySuffix: "n/a",
  credentialStatus: "usable" as const,
  credentialIssue: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

/**
 * One AI task row per state the resolver can produce, split by task so the
 * preview never shows a state under the wrong task (e.g. "off" under
 * transcription, where it cannot occur).
 */
type AiStateRow = {
  /** Stable anchor suffix, so a state keeps one row while it is edited. */
  id: string;
  label: string;
  summary: AiProviderSummary;
};

const configuredState: AiStateRow = {
  id: "configured",
  label: "configured · provider + saved key",
  summary: {
    kind: "configured",
    provider: "openai",
    providerName: "OpenAI",
    apiKey: providerKey,
  },
};

const needsReentryState: AiStateRow = {
  id: "needs_reentry",
  label: "needs-reentry · saved key cannot be unlocked",
  summary: {
    kind: "needs-reentry",
    provider: "groq",
    providerName: "Groq",
    apiKey: groqKey,
  },
};

const needsAttentionState: AiStateRow = {
  id: "needs_attention",
  label: "needs-attention · saved key is incomplete",
  summary: {
    kind: "needs-attention",
    provider: "openai-compatible",
    providerName: "OpenAI Compatible",
    apiKey: providerKey,
  },
};

const missingKeyState: AiStateRow = {
  id: "missing_key",
  label: "missing-key · selection survived a deletion",
  summary: { kind: "missing-key" },
};

const notConfiguredState: AiStateRow = {
  id: "not_configured",
  label: "not-configured · mode wants a provider, none chosen",
  summary: { kind: "not-configured" },
};

const unknownProviderState: AiStateRow = {
  id: "unknown_provider",
  label: "unknown-provider · written by a newer build",
  summary: { kind: "unknown-provider" },
};

const loadingState: AiStateRow = {
  id: "loading",
  label: "loading · key list not read yet",
  summary: { kind: "loading" },
};

const unsupportedForTaskState = (
  provider: string,
  providerName: string,
): AiStateRow => ({
  id: "unsupported_for_task",
  label: "unsupported-for-task · key is fine, provider cannot do this job",
  summary: {
    kind: "unsupported-for-task",
    provider,
    providerName,
    apiKey: providerKey,
  } as AiProviderSummary,
});

export const AI_TRANSCRIPTION_STATES: AiStateRow[] = [
  configuredState,
  needsReentryState,
  needsAttentionState,
  missingKeyState,
  notConfiguredState,
  {
    id: "local",
    label: "local · on this computer",
    summary: { kind: "local" },
  },
  unknownProviderState,
  unsupportedForTaskState("claude", "Claude"),
  loadingState,
];

export const AI_POST_PROCESSING_STATES: AiStateRow[] = [
  configuredState,
  needsReentryState,
  needsAttentionState,
  missingKeyState,
  notConfiguredState,
  {
    id: "off",
    label: "off · post processing disabled",
    summary: { kind: "off" },
  },
  {
    id: "local",
    label: "local · styled on this computer",
    summary: { kind: "local" },
  },
  {
    id: "needs_setup",
    label: "needs-setup · provider + saved key but no model for the task",
    summary: {
      // Only Ollama and OpenAI Compatible require an explicit model; Groq
      // has a default and runs without one, so it is the wrong example here.
      kind: "needs-setup",
      provider: "ollama",
      providerName: "Ollama",
      apiKey: ollamaKey,
    },
  },
  unknownProviderState,
  unsupportedForTaskState("deepgram", "Deepgram"),
  loadingState,
];

/**
 * The local style panel as it sits under Local post-processing.
 *
 * Two widths on purpose: the panel is a container query, so the wide state
 * shows the pinned preview column and the narrow state shows the stack that
 * leads with the preview.
 */
export const LocalStyleDemo = () => (
  <DemoSection
    title="LocalStyleProfilesSettings"
    hint="The on-device style editor. Above 820px of its own width the live preview pins to the right; below it the controls lead the stack and the preview follows, so a reader meets the knobs before the result. The wide state is wider than this column, so it scrolls sideways to reach the pinned layout."
  >
    <Matrix>
      <State
        label="wide · live preview pinned at the right (scrolls sideways)"
        wide
      >
        <Box sx={{ width: "100%", overflowX: "auto" }}>
          <Box sx={{ width: 900 }}>
            <LocalStyleProfilesSettings />
          </Box>
        </Box>
      </State>
      <State label="narrow · stacked, preview first" wide>
        <Box sx={{ width: 520, maxWidth: "100%" }}>
          <LocalStyleProfilesSettings />
        </Box>
      </State>
    </Matrix>
  </DemoSection>
);

/**
 * The settings row, in the shapes a page actually mixes.
 *
 * The matrix exists for one reason: a page alternates a row that opens a
 * dialog, a row that holds a control, a row that reports a value and a switch
 * row inside a single card, and the icon lane is what makes those four read as
 * one list. Seen one shape at a time, a row looks fine with no glyph at all.
 */
export const SettingsRowDemo = () => {
  const [spokenCommands, setSpokenCommands] = useState(true);
  const [streaming, setStreaming] = useState(false);

  return (
    <DemoSection
      title="SettingRow · SettingToggleRow"
      hint="Every row leads with a 22px lucide glyph at stroke 1.9 in a fixed lane, so titles align whether the leading mark is a glyph, a provider logo or an avatar. The glyph is aria-hidden: the title is the row's name, not the glyph."
    >
      <Matrix>
        <State label="opens a dialog · holds a control · reports a value" wide>
          <Box sx={{ width: "100%", maxWidth: 620 }}>
            <SettingGroup title="Dictation">
              <SettingRow
                settingKey="preview_microphone"
                title="Microphone"
                description="Which input captures your voice, and how it is tested."
                icon={<Mic {...settingGlyphProps} />}
                onClick={() => undefined}
              />
              <SettingRow
                settingKey="preview_language"
                title="Dictation language"
                description="The language mausVoice expects to hear."
                icon={<Globe {...settingGlyphProps} />}
                value="English (US)"
              />
              <SettingRow
                settingKey="preview_limit"
                title="Dictation limit"
                description="Stops a recording that runs too long."
                icon={<Hourglass {...settingGlyphProps} />}
                value="5 minutes"
              />
            </SettingGroup>
          </Box>
        </State>
        <State label="switch rows share the same lane" wide>
          <Box sx={{ width: "100%", maxWidth: 620 }}>
            <SettingGroup title="Behaviour">
              <SettingToggleRow
                settingKey="preview_spoken_commands"
                title="Spoken commands"
                description="Turns phrases like new line and comma into formatting."
                icon={<Mic {...settingGlyphProps} />}
                checked={spokenCommands}
                onChange={(event) => setSpokenCommands(event.target.checked)}
              />
              <SettingToggleRow
                settingKey="preview_streaming"
                title="Real-time output"
                description="Streams dictation text as you speak instead of pasting it when you stop."
                icon={<Volume2 {...settingGlyphProps} />}
                checked={streaming}
                onChange={(event) => setStreaming(event.target.checked)}
              />
            </SettingGroup>
          </Box>
        </State>
        <State label="destructive row (iconTone danger)" wide>
          <Box sx={{ width: "100%", maxWidth: 620 }}>
            <SettingGroup title="Danger zone" danger>
              <SettingRow
                settingKey="preview_clear_data"
                title="Clear local data"
                description="Removes stored history, audio snapshots, your photo and settings from this computer."
                icon={<Eraser {...settingGlyphProps} />}
                iconTone="danger"
                action={{ label: "Clear data", tone: "error" }}
                onClick={() => undefined}
              />
              <SettingRow
                settingKey="preview_delete_account"
                title="Delete account"
                description="Deletes your profile and everything mausVoice stores for you on this device."
                icon={<Trash2 {...settingGlyphProps} />}
                iconTone="danger"
                action={{ label: "Delete", tone: "error" }}
                onClick={() => undefined}
              />
            </SettingGroup>
          </Box>
        </State>
        <State label="wide control wraps below the label block, glyph included">
          <Box sx={{ width: "100%", maxWidth: 420 }}>
            <SettingGroup title="Providers">
              <SettingRow
                settingKey="preview_audio_route"
                title="Where your dictation audio goes"
                description="A provider key turns streaming on."
                icon={<CloudUpload {...settingGlyphProps} />}
                control={
                  <Stack direction="row" spacing={0.75}>
                    <Chip size="small" label="Deepgram" />
                    <Chip size="small" label="Groq" />
                  </Stack>
                }
              />
            </SettingGroup>
          </Box>
        </State>
        <State label="portable profile rows share the same glyph lane" wide>
          <Box sx={{ width: "100%", maxWidth: 620 }}>
            <SettingGroup title="Backup and restore">
              <SettingRow
                settingKey="preview_create_backup"
                title="Create a backup"
                description="Save your history, recordings, preferences, dictionary, writing styles and stored API keys as one encrypted file."
                icon={<HardDriveUpload {...settingGlyphProps} />}
                onClick={() => undefined}
              />
              <SettingRow
                settingKey="preview_restore_profile"
                title="Restore from a backup"
                description="Replace this computer's profile with one from an encrypted backup file."
                icon={<HardDriveDownload {...settingGlyphProps} />}
                onClick={() => undefined}
              />
            </SettingGroup>
          </Box>
        </State>
        <State label="long title, narrow card">
          <Box sx={{ width: "100%", maxWidth: 340 }}>
            <SettingGroup title="Privacy">
              <SettingToggleRow
                settingKey="preview_usage"
                title="Share anonymous usage counts so the team knows which features are used"
                description="No transcript, audio or key ever leaves this computer."
                icon={<ChartColumn {...settingGlyphProps} />}
                checked={false}
                onChange={() => undefined}
              />
            </SettingGroup>
          </Box>
        </State>
        <State label="provider rows · every state the resolver can report" wide>
          <Box sx={{ width: "100%", maxWidth: 620 }}>
            <SettingGroup title="Transcription">
              {AI_TRANSCRIPTION_STATES.map(({ id, summary }) => (
                <AiProviderRow
                  key={id}
                  settingKey={`preview_ai_transcription_${id}`}
                  task="AI transcription"
                  summary={summary}
                  fallbackGlyph={<ChartColumn {...settingGlyphProps} />}
                  onClick={() => undefined}
                />
              ))}
            </SettingGroup>
            <SettingGroup title="Post-processing">
              {AI_POST_PROCESSING_STATES.map(({ id, summary }) => (
                <AiProviderRow
                  key={id}
                  settingKey={`preview_ai_post_processing_${id}`}
                  task="AI post processing"
                  summary={summary}
                  fallbackGlyph={<ChartColumn {...settingGlyphProps} />}
                  onClick={() => undefined}
                />
              ))}
            </SettingGroup>
          </Box>
        </State>
      </Matrix>
    </DemoSection>
  );
};
