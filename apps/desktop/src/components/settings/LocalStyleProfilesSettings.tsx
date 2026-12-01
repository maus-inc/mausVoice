import { Box, Button, Stack, TextField, Typography } from "@mui/material";
import {
  Baseline,
  CircleCheck,
  Globe,
  Hash,
  Heading1,
  Link,
  List,
  MessageSquare,
  Minimize2,
  Palette,
  PenLine,
  Pilcrow,
  Quote,
  Repeat2,
  Replace,
  ShieldCheck,
  SpellCheck,
  Split,
  Type,
  Undo2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  setLocalStyleProfileOverrides,
  setLocalStyleProfiles,
} from "../../actions/user.actions";
import { getAppState, useAppStore } from "../../store";
import { applyLocalStyle } from "../../utils/local-style/engine.utils";
import { getLogger } from "../../utils/log.utils";
import { ConditionalTooltip } from "../common/ConditionalTooltip";
import { ConfirmDialog } from "../common/ConfirmDialog";
import {
  LOCAL_PROFILE_LIMIT,
  LOCAL_PROFILE_NAME_MAX_LENGTH,
  type LocalStyleProfile,
  type LocalStyleProfileDefinition,
  type LocalStyleProfileOverrides,
  type LocalStyleProfilesConfig,
} from "../../utils/local-style/local-style.types";
import {
  getBuiltInLocalProfileToneIds,
  localProfileToneId,
  parseLocalProfileToneId,
  resolveLocalStyleProfileForTone,
} from "../../utils/local-style/profiles.utils";
import { createId } from "../../utils/id.utils";
import { POLISHED_TONE_ID } from "../../utils/tone.utils";
import {
  getMyDictationLanguage,
  loadMyEffectiveDictationLanguage,
} from "../../utils/user.utils";
import { SettingGroup, SettingRow, SettingToggleRow } from "./SettingRow";
import { SettingSelect } from "./SettingRowControls";
import { settingGlyphProps } from "./setting-row-chassis";

/**
 * Merge one control's change into the stored overrides, not into the resolved
 * profile. Storing the whole resolved profile would pin every field and make
 * the chosen base style stop mattering after the first edit.
 */
const mergeOverrides = (
  base: LocalStyleProfileOverrides,
  patch: LocalStyleProfileOverrides,
): LocalStyleProfileOverrides => ({
  ...base,
  ...patch,
  cleanup: patch.cleanup ? { ...base.cleanup, ...patch.cleanup } : base.cleanup,
  grammar: patch.grammar ? { ...base.grammar, ...patch.grammar } : base.grammar,
});

const LocalProfileNameField = ({
  definition,
  onCommit,
}: {
  definition: LocalStyleProfileDefinition;
  onCommit: (name: string) => void;
}) => {
  const [name, setName] = useState(definition.name);
  return (
    <TextField
      size="small"
      fullWidth
      value={name}
      label={<FormattedMessage defaultMessage="Profile name" />}
      slotProps={{ htmlInput: { maxLength: LOCAL_PROFILE_NAME_MAX_LENGTH } }}
      onChange={(event) => setName(event.target.value)}
      onBlur={() => {
        const trimmed = name.trim();
        if (!trimmed) {
          setName(definition.name);
          return;
        }
        if (trimmed !== definition.name) onCommit(trimmed);
      }}
    />
  );
};

/**
 * The label the select shows for a style, so the sentence above it names the
 * same string. A style missing from the options falls back to its own id, which
 * is what the options themselves fall back to.
 */
export const profileOptionLabel = (
  options: { value: string; label: string }[],
  toneId: string,
): string => options.find((option) => option.value === toneId)?.label ?? toneId;

const LocalProfileIdentityGroup = ({
  intl,
  profileOptions,
  selectedToneId,
  customDefinition,
  toneById,
  onSelectTone,
  onRename,
  onSelectBase,
  selectedName,
}: {
  intl: ReturnType<typeof useIntl>;
  profileOptions: { value: string; label: string }[];
  selectedToneId: string;
  customDefinition: LocalStyleProfileDefinition | undefined;
  toneById: Record<string, { name?: string } | undefined>;
  onSelectTone: (toneId: string) => void;
  onRename: (name: string) => void;
  onSelectBase: (baseToneId: string) => void;
  selectedName: string;
}) => (
  <SettingGroup
    title={<FormattedMessage defaultMessage="Local styles" />}
    description={
      <FormattedMessage defaultMessage="Every local style appears in the style list. The options below change how it formats a dictation." />
    }
  >
    <SettingRow
      settingKey="local-style-profile"
      icon={<Palette {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Style to tune" />}
      description={
        <FormattedMessage
          defaultMessage="The options below apply to {name}. Choose it in the style list to use it."
          values={{ name: selectedName }}
        />
      }
      control={
        <SettingSelect
          value={selectedToneId}
          options={profileOptions}
          onChange={onSelectTone}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Local style to tune",
          })}
        />
      }
    />
    {customDefinition && (
      <>
        <SettingRow
          settingKey="local-style-name"
          icon={<PenLine {...settingGlyphProps} />}
          title={<FormattedMessage defaultMessage="Name" />}
          control={
            <LocalProfileNameField
              key={customDefinition.id}
              definition={customDefinition}
              onCommit={onRename}
            />
          }
        />
        <SettingRow
          settingKey="local-style-base"
          icon={<Split {...settingGlyphProps} />}
          title={<FormattedMessage defaultMessage="Starts from" />}
          description={
            <FormattedMessage defaultMessage="The built-in style whose formatting and defaults this profile begins with." />
          }
          control={
            <SettingSelect
              value={customDefinition.baseToneId}
              options={getBuiltInLocalProfileToneIds().map((toneId) => ({
                value: toneId,
                label: toneById[toneId]?.name ?? toneId,
              }))}
              onChange={onSelectBase}
              ariaLabel={intl.formatMessage({
                defaultMessage: "Base style",
              })}
            />
          }
        />
      </>
    )}
  </SettingGroup>
);

const LocalCleanupGroup = ({
  intl,
  profile,
  updateProfile,
}: {
  intl: ReturnType<typeof useIntl>;
  profile: LocalStyleProfile;
  updateProfile: (patch: LocalStyleProfileOverrides) => void;
}) => (
  <SettingGroup
    title={<FormattedMessage defaultMessage="Corrections" />}
    description={
      <FormattedMessage defaultMessage="What the engine fixes in the spoken transcript, and how sure it must be." />
    }
  >
    <SettingRow
      settingKey="local-style-strictness"
      icon={<ShieldCheck {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Correction strictness" />}
      description={
        <FormattedMessage defaultMessage="Balanced applies every rule. Conservative keeps a phrase unless the correction is near certain." />
      }
      control={
        <SettingSelect
          value={profile.strictness}
          options={[
            {
              value: "balanced",
              label: intl.formatMessage({ defaultMessage: "Balanced" }),
            },
            {
              value: "conservative",
              label: intl.formatMessage({ defaultMessage: "Conservative" }),
            },
          ]}
          onChange={(strictness) => updateProfile({ strictness })}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Correction strictness",
          })}
        />
      }
    />
    <SettingToggleRow
      settingKey="local-style-fillers"
      icon={<VolumeX {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Remove filler words" />}
      description={
        <FormattedMessage defaultMessage='Hesitations and discourse markers such as "um" and "you know".' />
      }
      checked={profile.cleanup.fillers}
      onChange={(event) =>
        updateProfile({
          cleanup: { fillers: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-stutters"
      icon={<Repeat2 {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Remove stutters" />}
      description={
        <FormattedMessage defaultMessage="Repeated words and abandoned phrases." />
      }
      checked={profile.cleanup.stutters}
      onChange={(event) =>
        updateProfile({
          cleanup: { stutters: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-self-corrections"
      icon={<Undo2 {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Keep the corrected version" />}
      description={
        <FormattedMessage defaultMessage='Keep only the corrected version of "Monday, no wait Tuesday".' />
      }
      checked={profile.cleanup.selfCorrections}
      onChange={(event) =>
        updateProfile({
          cleanup: { selfCorrections: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-spoken-punctuation"
      icon={<Quote {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Write spoken punctuation" />}
      description={
        <FormattedMessage defaultMessage='Turn "comma", "new line" and emoji names into characters.' />
      }
      checked={profile.cleanup.spokenPunctuation}
      onChange={(event) =>
        updateProfile({
          cleanup: { spokenPunctuation: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-spoken-forms"
      icon={<Hash {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Write spoken numbers" />}
      description={
        <FormattedMessage defaultMessage="Write spoken numbers, dates, times and currency in their written form." />
      }
      checked={profile.cleanup.spokenForms}
      onChange={(event) =>
        updateProfile({
          cleanup: { spokenForms: event.target.checked },
        })
      }
    />
  </SettingGroup>
);

const LocalGrammarGroup = ({
  profile,
  updateProfile,
}: {
  profile: LocalStyleProfile;
  updateProfile: (patch: LocalStyleProfileOverrides) => void;
}) => (
  <SettingGroup
    title={<FormattedMessage defaultMessage="Grammar and spelling" />}
    description={
      <FormattedMessage defaultMessage="Deterministic corrections. When a rule is not certain, the original words stay." />
    }
  >
    <SettingToggleRow
      settingKey="local-style-spelling"
      icon={<SpellCheck {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Fix spelling" />}
      checked={profile.grammar.spelling}
      onChange={(event) =>
        updateProfile({
          grammar: { spelling: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-agreement"
      icon={<CircleCheck {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Fix agreement" />}
      description={
        <FormattedMessage defaultMessage='Subject-verb agreement such as "there is many".' />
      }
      checked={profile.grammar.agreement}
      onChange={(event) =>
        updateProfile({
          grammar: { agreement: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-articles"
      icon={<Type {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Fix articles" />}
      description={
        <FormattedMessage defaultMessage='"a apple" becomes "an apple".' />
      }
      checked={profile.grammar.articles}
      onChange={(event) =>
        updateProfile({
          grammar: { articles: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-word-confusion"
      icon={<Replace {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Fix confused words" />}
      description={
        <FormattedMessage defaultMessage='Common mix-ups such as "more then".' />
      }
      checked={profile.grammar.wordConfusion}
      onChange={(event) =>
        updateProfile({
          grammar: { wordConfusion: event.target.checked },
        })
      }
    />
    <SettingToggleRow
      settingKey="local-style-punctuation"
      icon={<Baseline {...settingGlyphProps} />}
      title={
        <FormattedMessage defaultMessage="Fix capitalization and punctuation" />
      }
      description={
        <FormattedMessage defaultMessage="Sentence starts, standalone I, spacing and question marks. Email, Bullets and Notes keep sentence boundaries either way." />
      }
      checked={profile.grammar.punctuation}
      onChange={(event) =>
        updateProfile({
          grammar: { punctuation: event.target.checked },
        })
      }
    />
  </SettingGroup>
);

const LocalWritingGroup = ({
  intl,
  profile,
  format,
  showsListMarker,
  updateProfile,
}: {
  intl: ReturnType<typeof useIntl>;
  profile: LocalStyleProfile;
  format: LocalStyleProfile["format"];
  showsListMarker: boolean;
  updateProfile: (patch: LocalStyleProfileOverrides) => void;
}) => (
  <SettingGroup
    title={<FormattedMessage defaultMessage="Writing" />}
    description={
      <FormattedMessage defaultMessage="Register, wording and layout. These change the text only where the engine is certain." />
    }
  >
    <SettingRow
      settingKey="local-style-register"
      icon={<MessageSquare {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Register" />}
      control={
        <SettingSelect
          value={profile.register}
          options={[
            {
              value: "neutral",
              label: intl.formatMessage({ defaultMessage: "Neutral" }),
            },
            {
              value: "formal",
              label: intl.formatMessage({ defaultMessage: "Formal" }),
            },
            {
              value: "casual",
              label: intl.formatMessage({ defaultMessage: "Casual" }),
            },
          ]}
          onChange={(register) => updateProfile({ register })}
          ariaLabel={intl.formatMessage({ defaultMessage: "Register" })}
        />
      }
    />
    <SettingRow
      settingKey="local-style-concision"
      icon={<Minimize2 {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Concision" />}
      description={
        <FormattedMessage defaultMessage="Remove redundant phrasing without dropping meaning." />
      }
      control={
        <SettingSelect
          value={profile.concision}
          options={[
            {
              value: "off",
              label: intl.formatMessage({
                defaultMessage: "Keep every word",
              }),
            },
            {
              value: "light",
              label: intl.formatMessage({
                defaultMessage: "Trim redundancy",
              }),
            },
            {
              value: "strong",
              label: intl.formatMessage({ defaultMessage: "Tighten" }),
            },
          ]}
          onChange={(concision) => updateProfile({ concision })}
          ariaLabel={intl.formatMessage({ defaultMessage: "Concision" })}
        />
      }
    />
    <SettingRow
      settingKey="local-style-contractions"
      icon={<Link {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Contractions" />}
      description={
        <FormattedMessage defaultMessage="Match register expands contractions in Formal and contracts them in Casual." />
      }
      control={
        <SettingSelect
          value={profile.contractions}
          options={[
            {
              value: "keep",
              label: intl.formatMessage({
                defaultMessage: "Match register",
              }),
            },
            {
              value: "expand",
              label: intl.formatMessage({
                defaultMessage: "Always expand",
              }),
            },
            {
              value: "contract",
              label: intl.formatMessage({
                defaultMessage: "Always contract",
              }),
            },
          ]}
          onChange={(contractions) => updateProfile({ contractions })}
          ariaLabel={intl.formatMessage({ defaultMessage: "Contractions" })}
        />
      }
    />
    <SettingRow
      settingKey="local-style-spelling-variant"
      icon={<Globe {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Regional spelling" />}
      control={
        <SettingSelect
          value={profile.spellingVariant}
          options={[
            {
              value: "keep",
              label: intl.formatMessage({
                defaultMessage: "Keep as dictated",
              }),
            },
            {
              value: "american",
              label: intl.formatMessage({ defaultMessage: "American" }),
            },
            {
              value: "british",
              label: intl.formatMessage({ defaultMessage: "British" }),
            },
          ]}
          onChange={(spellingVariant) => updateProfile({ spellingVariant })}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Regional spelling",
          })}
        />
      }
    />
    {format === "prose" && (
      <SettingRow
        settingKey="local-style-paragraphs"
        icon={<Pilcrow {...settingGlyphProps} />}
        title={<FormattedMessage defaultMessage="Paragraphs" />}
        control={
          <SettingSelect
            value={profile.paragraphs}
            options={[
              {
                value: "auto",
                label: intl.formatMessage({ defaultMessage: "Automatic" }),
              },
              {
                value: "single",
                label: intl.formatMessage({
                  defaultMessage: "One paragraph",
                }),
              },
              {
                value: "sentence",
                label: intl.formatMessage({
                  defaultMessage: "One per line",
                }),
              },
            ]}
            onChange={(paragraphs) => updateProfile({ paragraphs })}
            ariaLabel={intl.formatMessage({ defaultMessage: "Paragraphs" })}
          />
        }
      />
    )}
    {showsListMarker && (
      <SettingRow
        settingKey="local-style-list-marker"
        icon={<List {...settingGlyphProps} />}
        title={<FormattedMessage defaultMessage="List marker" />}
        control={
          <SettingSelect
            value={profile.listMarker}
            options={[
              {
                value: "bullet",
                label: intl.formatMessage({ defaultMessage: "Bullets" }),
              },
              {
                value: "numbered",
                label: intl.formatMessage({ defaultMessage: "Numbers" }),
              },
            ]}
            onChange={(listMarker) => updateProfile({ listMarker })}
            ariaLabel={intl.formatMessage({
              defaultMessage: "List marker",
            })}
          />
        }
      />
    )}
    {format === "notes" && (
      <SettingToggleRow
        settingKey="local-style-headings"
        icon={<Heading1 {...settingGlyphProps} />}
        title={<FormattedMessage defaultMessage="Headings" />}
        description={
          <FormattedMessage defaultMessage="Group notes and action items under headings." />
        }
        checked={profile.headings}
        onChange={(event) => updateProfile({ headings: event.target.checked })}
      />
    )}
  </SettingGroup>
);

const findCustomDefinition = (
  config: LocalStyleProfilesConfig,
  customProfileId: string | null,
): LocalStyleProfileDefinition | undefined =>
  customProfileId
    ? config.custom.find((profile) => profile.id === customProfileId)
    : undefined;

const withCustomProfile = (
  config: LocalStyleProfilesConfig,
  id: string,
  update: (profile: LocalStyleProfileDefinition) => LocalStyleProfileDefinition,
): LocalStyleProfilesConfig => ({
  ...config,
  custom: config.custom.map((candidate) =>
    candidate.id === id ? update(candidate) : candidate,
  ),
});

const buildCustomProfileUpdate = (
  config: LocalStyleProfilesConfig,
  customDefinition: LocalStyleProfileDefinition,
  patch: LocalStyleProfileOverrides,
): LocalStyleProfilesConfig =>
  withCustomProfile(config, customDefinition.id, (candidate) => ({
    ...candidate,
    overrides: mergeOverrides(candidate.overrides, patch),
  }));

const useLocalProfileEditor = () => {
  const intl = useIntl();
  const config = useAppStore((state) => state.settings.localStyleProfiles);
  const toneById = useAppStore((state) => state.toneById);
  const [selectedToneId, setSelectedToneId] =
    useState<string>(POLISHED_TONE_ID);

  const customProfileId = parseLocalProfileToneId(selectedToneId);
  const customDefinition = findCustomDefinition(config, customProfileId);

  const profile =
    resolveLocalStyleProfileForTone(selectedToneId, config, customProfileId) ??
    resolveLocalStyleProfileForTone(POLISHED_TONE_ID, config) ??
    null;

  const profileOptions = useMemo(
    () => [
      ...getBuiltInLocalProfileToneIds().map((toneId) => ({
        value: toneId,
        label: toneById[toneId]?.name ?? toneId,
      })),
      ...config.custom.map((definition) => ({
        value: localProfileToneId(definition.id),
        label: definition.name,
      })),
    ],
    [config.custom, toneById],
  );

  const saveProfiles = useCallback((next: LocalStyleProfilesConfig): void => {
    setLocalStyleProfiles(next).catch((error: unknown) => {
      getLogger().error("Failed to save local style profiles", error);
    });
  }, []);

  const saveOverrides = useCallback(
    (toneId: string, overrides: LocalStyleProfileOverrides): void => {
      setLocalStyleProfileOverrides(toneId, overrides).catch(
        (error: unknown) => {
          getLogger().error("Failed to save local style overrides", error);
        },
      );
    },
    [],
  );

  const updateProfile = useCallback(
    (patch: LocalStyleProfileOverrides) => {
      if (!profile) return;
      if (customDefinition) {
        saveProfiles(buildCustomProfileUpdate(config, customDefinition, patch));
        return;
      }
      saveOverrides(
        selectedToneId,
        mergeOverrides(config.builtIn[selectedToneId] ?? {}, patch),
      );
    },
    [
      config,
      customDefinition,
      profile,
      saveOverrides,
      saveProfiles,
      selectedToneId,
    ],
  );

  const createProfile = useCallback(() => {
    const id = createId();
    const baseName = intl.formatMessage({ defaultMessage: "My style" });
    const usedNames = new Set(config.custom.map((profile) => profile.name));
    let name = baseName;
    let suffix = 2;
    while (usedNames.has(name)) {
      name = `${baseName} ${suffix}`;
      suffix += 1;
    }
    saveProfiles({
      ...config,
      custom: [
        ...config.custom,
        { id, name, baseToneId: POLISHED_TONE_ID, overrides: {} },
      ],
    });
    setSelectedToneId(localProfileToneId(id));
  }, [config, intl, saveProfiles]);

  const resetProfile = useCallback(() => {
    if (customDefinition) {
      saveProfiles(
        withCustomProfile(config, customDefinition.id, (candidate) => ({
          ...candidate,
          overrides: {},
        })),
      );
      return;
    }
    saveOverrides(selectedToneId, {});
  }, [config, customDefinition, saveOverrides, saveProfiles, selectedToneId]);

  const deleteProfile = useCallback(() => {
    if (!customDefinition) return;
    saveProfiles({
      ...config,
      custom: config.custom.filter(
        (candidate) => candidate.id !== customDefinition.id,
      ),
    });
    setSelectedToneId(POLISHED_TONE_ID);
  }, [config, customDefinition, saveProfiles]);

  const renameProfile = useCallback(
    (name: string) => {
      if (!customDefinition) return;
      saveProfiles(
        withCustomProfile(config, customDefinition.id, (candidate) => ({
          ...candidate,
          name,
        })),
      );
    },
    [config, customDefinition, saveProfiles],
  );

  const setBaseTone = useCallback(
    (baseToneId: string) => {
      if (!customDefinition) return;
      saveProfiles(
        withCustomProfile(config, customDefinition.id, (candidate) => ({
          ...candidate,
          baseToneId,
        })),
      );
    },
    [config, customDefinition, saveProfiles],
  );

  useEffect(() => {
    if (customProfileId && !customDefinition) {
      setSelectedToneId(POLISHED_TONE_ID);
    }
  }, [customDefinition, customProfileId]);

  return {
    intl,
    config,
    toneById,
    selectedToneId,
    setSelectedToneId,
    customDefinition,
    profile,
    profileOptions,
    updateProfile,
    createProfile,
    resetProfile,
    deleteProfile,
    renameProfile,
    setBaseTone,
  };
};

const PREVIEW_SAMPLE =
  "um so i think we should move the review to friday and uh let me know if that works for you";

/**
 * The engine is deterministic and instant, so the settings page can show what a
 * style actually does instead of asking the user to trust a list of switches.
 * The sample is editable because the sentence a person dictates is the one they
 * want to judge.
 */
/** One full-width row of the preview card, inset like the rows beside it. */
const previewRowSx = { px: 2, py: 1.5, width: "100%" };

const LocalPreviewGroup = ({ profile }: { profile: LocalStyleProfile }) => {
  // The preview has to read the same language a dictation would, including the
  // saved one and the keyboard layout, or it shows English punctuation to a
  // speaker whose dictations never get it.
  const dictationLanguage = useAppStore(getMyDictationLanguage);
  const [language, setLanguage] = useState<string>(dictationLanguage);
  useEffect(() => {
    let live = true;
    setLanguage(dictationLanguage);
    loadMyEffectiveDictationLanguage(getAppState()).then(
      (resolved) => {
        if (live) setLanguage(resolved);
      },
      // A failed resolve keeps the language the store already showed.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [dictationLanguage]);
  const [sample, setSample] = useState(PREVIEW_SAMPLE);
  const preview = useMemo(
    () => applyLocalStyle(sample, profile, { language }).text,
    [language, profile, sample],
  );
  return (
    <SettingGroup
      title={<FormattedMessage defaultMessage="Preview" />}
      description={
        <FormattedMessage defaultMessage="Type a sentence and see what this style does to it. Nothing leaves this computer." />
      }
    >
      <Box sx={previewRowSx}>
        <TextField
          size="small"
          fullWidth
          multiline
          minRows={2}
          value={sample}
          onChange={(event) => setSample(event.target.value)}
          label={<FormattedMessage defaultMessage="Sample dictation" />}
        />
      </Box>
      <Box sx={previewRowSx}>
        <Typography
          variant="caption"
          component="p"
          sx={{ color: "text.secondary", mb: 0.5 }}
        >
          <FormattedMessage defaultMessage="Result" />
        </Typography>
        <Typography
          variant="body2"
          sx={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            color: preview ? "text.primary" : "text.secondary",
          }}
        >
          {preview || (
            <FormattedMessage defaultMessage="Nothing to preview yet." />
          )}
        </Typography>
      </Box>
    </SettingGroup>
  );
};

const NewProfileButton = ({
  title,
  atLimit,
  onCreate,
}: {
  title: string;
  atLimit: boolean;
  onCreate: () => void;
}) => (
  <ConditionalTooltip enabled={atLimit} title={title}>
    <span>
      <Button
        variant="outlined"
        size="small"
        onClick={onCreate}
        disabled={atLimit}
      >
        <FormattedMessage defaultMessage="New profile" />
      </Button>
    </span>
  </ConditionalTooltip>
);

const profileFlags = (
  config: LocalStyleProfilesConfig,
  selectedToneId: string,
  customDefinition: LocalStyleProfileDefinition | undefined,
  profile: LocalStyleProfile,
) => ({
  atProfileLimit: config.custom.length >= LOCAL_PROFILE_LIMIT,
  hasOverrides: customDefinition
    ? Object.keys(customDefinition.overrides).length > 0
    : Object.keys(config.builtIn[selectedToneId] ?? {}).length > 0,
  showsListMarker: profile.format === "bullets" || profile.format === "notes",
});

export const LocalStyleProfilesSettings = () => {
  const {
    intl,
    config,
    toneById,
    selectedToneId,
    setSelectedToneId,
    customDefinition,
    profile,
    profileOptions,
    updateProfile,
    createProfile,
    resetProfile,
    deleteProfile,
    renameProfile,
    setBaseTone,
  } = useLocalProfileEditor();
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  if (!profile) return null;

  const selectedName = profileOptionLabel(profileOptions, selectedToneId);
  const { atProfileLimit, hasOverrides, showsListMarker } = profileFlags(
    config,
    selectedToneId,
    customDefinition,
    profile,
  );

  return (
    <Stack spacing={2} sx={{ width: "100%" }}>
      <LocalProfileIdentityGroup
        intl={intl}
        profileOptions={profileOptions}
        selectedToneId={selectedToneId}
        customDefinition={customDefinition}
        toneById={toneById}
        onSelectTone={setSelectedToneId}
        onRename={renameProfile}
        onSelectBase={setBaseTone}
        selectedName={selectedName}
      />
      <LocalCleanupGroup
        intl={intl}
        profile={profile}
        updateProfile={updateProfile}
      />
      <LocalGrammarGroup profile={profile} updateProfile={updateProfile} />
      <LocalWritingGroup
        intl={intl}
        profile={profile}
        format={profile.format}
        showsListMarker={showsListMarker}
        updateProfile={updateProfile}
      />
      <LocalPreviewGroup profile={profile} />
      <Stack direction="row" spacing={1}>
        <NewProfileButton
          title={intl.formatMessage(
            {
              defaultMessage: "You can keep up to {limit} profiles.",
            },
            { limit: LOCAL_PROFILE_LIMIT },
          )}
          atLimit={atProfileLimit}
          onCreate={createProfile}
        />
        {hasOverrides && (
          <Button variant="text" size="small" onClick={resetProfile}>
            <FormattedMessage defaultMessage="Reset" />
          </Button>
        )}
        {customDefinition && (
          <Button
            variant="text"
            size="small"
            color="error"
            onClick={() => setDeleteConfirmOpen(true)}
          >
            <FormattedMessage defaultMessage="Delete profile" />
          </Button>
        )}
      </Stack>
      <ConfirmDialog
        isOpen={deleteConfirmOpen}
        destructive
        title={<FormattedMessage defaultMessage="Delete profile" />}
        content={
          <FormattedMessage defaultMessage="This removes the profile from this computer and cannot be undone." />
        }
        confirmLabel={<FormattedMessage defaultMessage="Delete" />}
        onCancel={() => setDeleteConfirmOpen(false)}
        onConfirm={() => {
          setDeleteConfirmOpen(false);
          deleteProfile();
        }}
      />
    </Stack>
  );
};
