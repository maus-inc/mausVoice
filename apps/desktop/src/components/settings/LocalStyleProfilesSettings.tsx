import {
  Alert,
  Box,
  Button,
  Stack,
  Tab,
  Tabs,
  TextField,
  Typography,
  type Theme,
} from "@mui/material";
import {
  Baseline,
  CircleCheck,
  FileText,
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
  Plus,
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
import {
  Fragment,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  type SyntheticEvent,
} from "react";
import {
  FormattedMessage,
  defineMessage,
  useIntl,
  type MessageDescriptor,
} from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import {
  isLocalProfilesUnreadable,
  setLocalStyleProfileOverrides,
  setLocalStyleProfiles,
  type LocalStyleProfileOverridesUpdate,
  type LocalStyleProfilesUpdate,
} from "../../actions/user.actions";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { useWindowFocusRefresh } from "../../hooks/window-focus.hooks";
import { applyLocalStyle } from "../../utils/local-style/engine.utils";
import {
  diffPreviewText,
  type PreviewDiff,
  type PreviewDiffSegment,
} from "../../utils/local-style/preview-diff";
import { isEnglishSanitizeLanguage } from "../../utils/sanitize-language.utils";
import { getLogger } from "../../utils/log.utils";
import { collectStyleDictionaryTerms } from "../../utils/prompt.utils";
import { FOCUS_OUTLINE_WIDTH, visuallyHidden } from "../../styles/a11y";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { LocalModeNotice } from "../styling/LocalModeNotice";
import {
  LOCAL_PROFILE_LIMIT,
  LOCAL_PROFILE_NAME_MAX_LENGTH,
  type LocalStyleFormat,
  type LocalStyleProfile,
  type LocalStyleProfileDefinition,
  type LocalStyleProfileOverrides,
  type LocalStyleProfilesConfig,
} from "../../utils/local-style/local-style.types";
import {
  getBuiltInLocalProfileToneIds,
  localProfileToneId,
  parseLocalProfileToneId,
  resolveLocalStyleProfile,
  resolveLocalStyleProfileForTone,
  uniqueProfileLabels,
} from "../../utils/local-style/profiles.utils";
import { createId } from "../../utils/id.utils";
import { POLISHED_TONE_ID } from "../../utils/tone.utils";
import {
  getEffectivePostProcessingMode,
  getMyDictationLanguage,
  loadMyEffectiveDictationLanguage,
} from "../../utils/user.utils";
import {
  SettingCard,
  SettingGroup,
  SettingIdScopeProvider,
  SettingRow,
  SettingToggleRow,
} from "./SettingRow";
import { SettingSelect } from "./SettingRowControls";
import { SettingsNoticeCard } from "./SettingsNoticeCard";
import { settingGlyphProps } from "./setting-row-chassis";

/**
 * Merge one control's change into the stored overrides, not into the resolved
 * profile. Storing the whole resolved profile would pin every field and make
 * the chosen base style stop mattering after the first edit.
 */
const mergeOverrides = (
  base: LocalStyleProfileOverrides,
  patch: LocalStyleProfileOverrides,
): LocalStyleProfileOverrides => {
  const next: LocalStyleProfileOverrides = { ...base, ...patch };
  if (base.cleanup || patch.cleanup)
    next.cleanup = { ...base.cleanup, ...patch.cleanup };
  if (base.grammar || patch.grammar)
    next.grammar = { ...base.grammar, ...patch.grammar };
  return next;
};

const LocalProfileNameField = ({
  definition,
  onCommit,
}: {
  definition: LocalStyleProfileDefinition;
  onCommit: (name: string) => void;
}) => {
  const [name, setName] = useState(definition.name);
  const [savedName, setSavedName] = useState(definition.name);
  const [committedName, setCommittedName] = useState<string | null>(null);
  // A rename that collides with another profile saves a suffixed name, and the
  // field would otherwise keep showing the text it sent. Comparing against the
  // last committed name leaves an unsaved edit alone through unrelated renders,
  // and the committed-name check leaves a newer edit alone when an older save
  // lands after it.
  if (definition.name !== savedName) {
    setSavedName(definition.name);
    if (committedName === null || name === committedName) {
      setName(definition.name);
    }
    setCommittedName(null);
  }
  return (
    <TextField
      size="small"
      fullWidth
      value={name}
      label={<FormattedMessage defaultMessage="Profile name" />}
      slotProps={{ htmlInput: { maxLength: LOCAL_PROFILE_NAME_MAX_LENGTH } }}
      onChange={(event) => setName(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      onBlur={() => {
        const trimmed = name.trim();
        if (!trimmed) {
          setName(definition.name);
          return;
        }
        if (trimmed !== definition.name) {
          // The raw text is what the field still shows, so it is what the next
          // store change is compared against.
          setCommittedName(name);
          onCommit(trimmed);
        }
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

type LocalSection = "corrections" | "grammar" | "writing";

const LOCAL_SECTIONS: LocalSection[] = ["corrections", "grammar", "writing"];

const sectionValues = (
  profile: LocalStyleProfile,
  section: LocalSection,
): unknown[] =>
  ({
    corrections: [profile.strictness, profile.cleanup],
    grammar: [profile.grammar],
    writing: [
      profile.register,
      profile.concision,
      profile.contractions,
      profile.spellingVariant,
      profile.paragraphs,
      profile.listMarker,
      profile.headings,
    ],
  })[section];

/**
 * What each output shape is called, in the words the style list uses. The
 * writing controls below the row are the ones the shape reads, so the row is
 * what explains why a style shows fewer options than its neighbour.
 */
const FORMAT_LABELS: Record<LocalStyleFormat, MessageDescriptor> = {
  prose: defineMessage({ defaultMessage: "Prose" }),
  email: defineMessage({ defaultMessage: "Email" }),
  chat: defineMessage({ defaultMessage: "Chat" }),
  prompt: defineMessage({ defaultMessage: "Prompt" }),
  bullets: defineMessage({ defaultMessage: "Bullets" }),
  notes: defineMessage({ defaultMessage: "Notes" }),
};

/**
 * The stored keys each section owns. A section reset drops exactly these, so
 * the profile returns to the values its base holds and the section dot goes
 * out, rather than to whatever the base happened to store.
 */
const SECTION_OVERRIDE_KEYS: Record<
  LocalSection,
  readonly (keyof LocalStyleProfileOverrides)[]
> = {
  corrections: ["strictness", "cleanup"],
  grammar: ["grammar"],
  writing: [
    "register",
    "concision",
    "contractions",
    "spellingVariant",
    "paragraphs",
    "listMarker",
    "headings",
  ],
};

const withoutSectionOverrides = (
  overrides: LocalStyleProfileOverrides,
  section: LocalSection,
): LocalStyleProfileOverrides => {
  const next = { ...overrides };
  for (const key of SECTION_OVERRIDE_KEYS[section]) {
    delete next[key];
  }
  return next;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** One level deep is all the profile needs, since every nested value is a flag. */
const sameValue = (left: unknown, right: unknown): boolean => {
  if (left === right) return true;
  if (!isRecord(left) || !isRecord(right)) return false;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => left[key] === right[key]);
};

/**
 * Whether a section holds a value that differs from the style's own defaults.
 *
 * The comparison runs on the resolved profile, not on which keys the stored
 * overrides happen to name. Switching a setting off and back on leaves the
 * stored key behind with the default value, and a dot that answered "was this
 * key ever written" would keep claiming a change the reader cannot find.
 */
const sectionIsCustomized = (
  profile: LocalStyleProfile,
  base: LocalStyleProfile | null,
  section: LocalSection,
): boolean => {
  if (!base) return false;
  const values = sectionValues(profile, section);
  const defaults = sectionValues(base, section);
  return values.some((value, index) => !sameValue(value, defaults[index]));
};

const cardFooterSx = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 1,
  px: 2,
  py: 1,
} as const;

const tabsSx = (theme: Theme) => ({
  minHeight: 0,
  "& .MuiTabs-indicator": { height: 2, bgcolor: "text.primary" },
  "& .MuiTab-root": {
    ...theme.typography.labelMedium,
    minHeight: 0,
    minWidth: 0,
    py: 1,
    px: 0,
    mr: 3,
    textTransform: "none",
    color: "text.secondary",
    "&.Mui-selected": { color: "text.primary" },
    "&:last-of-type": { mr: 0 },
  },
});

const customizedDotSx = {
  display: "inline-block",
  width: 5,
  height: 5,
  borderRadius: "50%",
  bgcolor: "currentColor",
} as const;

/**
 * The style being tuned, its name and its base when it is a custom profile, and
 * the actions that belong to that one object. Reset sits in the header beside
 * create so that gaining the first change never moves the card the change was
 * made in; delete sits at the foot, apart from the action that adds a profile.
 */
const LocalProfileCard = ({
  intl,
  profileOptions,
  selectedToneId,
  customDefinition,
  toneById,
  selectedName,
  hasOverrides,
  atProfileLimit,
  saveUnconfirmed,
  onSelectTone,
  onRename,
  onSelectBase,
  onCreate,
  onReset,
  onRequestDelete,
  styleSelectorRef,
}: {
  intl: ReturnType<typeof useIntl>;
  profileOptions: { value: string; label: string }[];
  selectedToneId: string;
  customDefinition: LocalStyleProfileDefinition | undefined;
  toneById: Record<string, { name?: string } | undefined>;
  selectedName: string;
  hasOverrides: boolean;
  atProfileLimit: boolean;
  saveUnconfirmed: boolean;
  onSelectTone: (toneId: string) => void;
  onRename: (name: string) => void;
  onSelectBase: (baseToneId: string) => void;
  onCreate: () => void;
  onReset: () => void;
  onRequestDelete: () => void;
  styleSelectorRef: RefObject<HTMLDivElement | null>;
}) => (
  <Box
    sx={{
      minWidth: 0,
      "@container local-style-panel (max-width: 320px)": {
        "& > section > .MuiBox-root:first-of-type": {
          flexDirection: "column",
          alignItems: "stretch",
          gap: 0.5,
          "& > .MuiBox-root": { mr: 0, minWidth: 0 },
        },
      },
    }}
  >
    <SettingGroup
      flush
      surface="flat"
      title={<FormattedMessage defaultMessage="Local styles" />}
      description={
        atProfileLimit ? (
          <FormattedMessage
            defaultMessage="You can keep up to {limit} local styles. Delete one to create another."
            values={{ limit: LOCAL_PROFILE_LIMIT }}
          />
        ) : undefined
      }
      action={
        <Stack
          direction="row"
          spacing={1}
          sx={{
            alignItems: "center",
            minWidth: 0,
            "@container local-style-panel (max-width: 320px)": {
              flexDirection: "column",
              alignItems: "stretch",
              "& > :not(style) ~ :not(style)": { ml: 0, mt: 0.5 },
              "& .MuiButton-root": { minWidth: 0, overflowWrap: "anywhere" },
            },
            "@container local-style-panel (max-width: 220px)": {
              "& .MuiButton-startIcon": { display: "none" },
            },
          }}
        >
          <Button size="small" onClick={onReset} disabled={!hasOverrides}>
            <FormattedMessage defaultMessage="Reset to defaults" />
          </Button>
          <Button
            size="small"
            onClick={onCreate}
            disabled={atProfileLimit}
            startIcon={<Plus size={18} strokeWidth={1.9} aria-hidden />}
          >
            <FormattedMessage defaultMessage="New profile" />
          </Button>
        </Stack>
      }
    >
      {saveUnconfirmed && (
        <Alert
          severity="warning"
          icon={false}
          tabIndex={0}
          sx={{
            minWidth: 0,
            overflowWrap: "anywhere",
            "@container local-style-panel (max-width: 220px)": { px: 1 },
            "& .MuiAlert-message": { minWidth: 0 },
            "&:focus-visible": {
              outline: `${FOCUS_OUTLINE_WIDTH} solid`,
              outlineColor: "primary.main",
              outlineOffset: -2,
            },
          }}
        >
          <FormattedMessage {...STYLE_SAVE_UNCONFIRMED} />
        </Alert>
      )}
      <SettingRow
        settingKey="local-style-profile"
        icon={<Palette {...settingGlyphProps} />}
        title={<FormattedMessage defaultMessage="Style to tune" />}
        description={
          <FormattedMessage
            defaultMessage="Applies to {name} wherever you use it."
            values={{ name: selectedName }}
          />
        }
        control={
          <Box ref={styleSelectorRef}>
            <SettingSelect
              value={selectedToneId}
              options={profileOptions}
              onChange={onSelectTone}
              ariaLabel={intl.formatMessage({
                defaultMessage: "Local style to tune",
              })}
            />
          </Box>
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
          <Box sx={cardFooterSx}>
            <Button size="small" color="error" onClick={onRequestDelete}>
              <FormattedMessage defaultMessage="Delete profile" />
            </Button>
          </Box>
        </>
      )}
    </SettingGroup>
  </Box>
);

/**
 * One section at a time, with the section names as the only navigation. The
 * panel holds twenty controls; a single column of them scrolled for three
 * screens, and the live preview sat below all of it, so the one thing that
 * explains a toggle was out of sight while the toggle was in hand.
 */
const LocalSectionTabs = ({
  intl,
  section,
  customized,
  onChange,
  onResetSection,
  panels,
}: {
  intl: ReturnType<typeof useIntl>;
  section: LocalSection;
  customized: Record<LocalSection, boolean>;
  onChange: (section: LocalSection) => void;
  onResetSection: (section: LocalSection) => void;
  panels: Record<LocalSection, ReactNode>;
}) => {
  // Two editors can mount on one page, as the preview does, so the tab and panel
  // ids are per instance. Shared ids left the second editor's `aria-controls`
  // pointing at the first one's hidden panel.
  const idPrefix = useId();
  const labels: Record<LocalSection, string> = {
    corrections: intl.formatMessage({ defaultMessage: "Corrections" }),
    grammar: intl.formatMessage({ defaultMessage: "Grammar" }),
    writing: intl.formatMessage({ defaultMessage: "Writing" }),
  };
  const descriptions: Record<LocalSection, ReactNode> = {
    corrections: (
      <FormattedMessage defaultMessage="What the engine fixes in the spoken transcript, and how sure it must be." />
    ),
    grammar: (
      <FormattedMessage defaultMessage="Deterministic corrections. When a rule is not certain, the original words stay." />
    ),
    writing: (
      <FormattedMessage defaultMessage="Register, wording and layout, changed only where the engine is certain." />
    ),
  };

  return (
    <Box sx={{ width: "100%", minWidth: 0 }}>
      <Stack
        direction="row"
        spacing={2}
        sx={{ alignItems: "center", justifyContent: "space-between" }}
      >
        <Tabs
          // The Reset button shares the row, and a long localized label can
          // otherwise push the last tab past the clipped tab root. A scrollable
          // strip keeps every tab reachable with a pointer at any width.
          variant="scrollable"
          scrollButtons="auto"
          value={section}
          onChange={(_event: SyntheticEvent, next: LocalSection) =>
            onChange(next)
          }
          aria-label={intl.formatMessage({
            defaultMessage: "Local style sections",
          })}
          sx={[tabsSx, { flex: 1, minWidth: 0 }]}
        >
          {LOCAL_SECTIONS.map((candidate) => (
            <Tab
              key={candidate}
              value={candidate}
              id={`${idPrefix}-tab-${candidate}`}
              aria-controls={`${idPrefix}-panel-${candidate}`}
              label={
                <Stack
                  direction="row"
                  spacing={0.75}
                  sx={{ alignItems: "center" }}
                >
                  <span>{labels[candidate]}</span>
                  <Box
                    component="span"
                    aria-hidden
                    sx={[
                      customizedDotSx,
                      ...(customized[candidate]
                        ? []
                        : [{ visibility: "hidden" }]),
                    ]}
                  />
                  {customized[candidate] && (
                    <Box component="span" sx={visuallyHidden}>
                      {intl.formatMessage({ defaultMessage: "customized" })}
                    </Box>
                  )}
                </Stack>
              }
            />
          ))}
        </Tabs>
        <Button
          size="small"
          onClick={() => onResetSection(section)}
          disabled={!customized[section]}
          sx={{ flexShrink: 0 }}
        >
          <FormattedMessage defaultMessage="Reset section" />
        </Button>
      </Stack>
      <Typography
        variant="body2"
        sx={{ color: "text.secondary", mt: 1.5, mb: 1 }}
      >
        {descriptions[section]}
      </Typography>
      {LOCAL_SECTIONS.map((candidate) => (
        <Box
          key={candidate}
          role="tabpanel"
          id={`${idPrefix}-panel-${candidate}`}
          aria-labelledby={`${idPrefix}-tab-${candidate}`}
          hidden={section !== candidate}
        >
          {panels[candidate]}
        </Box>
      ))}
    </Box>
  );
};

const LocalCorrectionsCard = ({
  intl,
  profile,
  updateProfile,
}: {
  intl: ReturnType<typeof useIntl>;
  profile: LocalStyleProfile;
  updateProfile: (patch: LocalStyleProfileOverrides) => void;
}) => (
  <SettingCard surface="flat">
    <SettingRow
      settingKey="local-style-strictness"
      icon={<ShieldCheck {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Correction strictness" />}
      description={
        // Both option names come from the labels the select renders, so a
        // locale cannot end up with a description naming an English option.
        <FormattedMessage
          defaultMessage="{balanced} applies every rule. {conservative} keeps a phrase unless the correction is near certain."
          values={{
            balanced: intl.formatMessage({ defaultMessage: "Balanced" }),
            conservative: intl.formatMessage({
              defaultMessage: "Conservative",
            }),
          }}
        />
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
        <FormattedMessage defaultMessage='Drops "um", "you know", and similar fillers.' />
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
  </SettingCard>
);

const LocalGrammarCard = ({
  profile,
  updateProfile,
}: {
  profile: LocalStyleProfile;
  updateProfile: (patch: LocalStyleProfileOverrides) => void;
}) => (
  <SettingCard surface="flat">
    <SettingToggleRow
      settingKey="local-style-spelling"
      icon={<SpellCheck {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Fix spelling" />}
      description={
        <FormattedMessage defaultMessage="Misspellings the engine is sure about." />
      }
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
  </SettingCard>
);

const LocalWritingCard = ({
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
  <SettingCard surface="flat">
    <SettingRow
      settingKey="local-style-output"
      icon={<FileText {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Output" />}
      description={
        <FormattedMessage defaultMessage="Set by the style. Only the options it reads are shown." />
      }
      value={intl.formatMessage(FORMAT_LABELS[format])}
    />
    <SettingRow
      settingKey="local-style-register"
      icon={<MessageSquare {...settingGlyphProps} />}
      title={<FormattedMessage defaultMessage="Register" />}
      description={
        <FormattedMessage defaultMessage="Neutral, formal or casual voice." />
      }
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
        // Every option name here is formatted rather than spelled out, so each
        // locale's description names the labels that locale actually shows.
        <FormattedMessage
          defaultMessage="{option} expands contractions in {formal} and contracts them in {casual}."
          values={{
            option: intl.formatMessage({ defaultMessage: "Match register" }),
            formal: intl.formatMessage({ defaultMessage: "Formal" }),
            casual: intl.formatMessage({ defaultMessage: "Casual" }),
          }}
        />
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
      description={
        <FormattedMessage defaultMessage="American or British conventions." />
      }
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
        description={
          <FormattedMessage defaultMessage="Where line breaks fall in prose." />
        }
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
  </SettingCard>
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

/** A name no other profile holds, suffixed the same way creation does it. */
const uniqueProfileName = (
  usedNames: ReadonlySet<string>,
  baseName: string,
): string => {
  let name = baseName;
  let suffix = 2;
  while (usedNames.has(name)) {
    const tail = ` ${suffix}`;
    // The stored name has to fit the schema, or normalization drops the whole
    // profile along with every setting the person made on it.
    name = `${baseName.slice(0, LOCAL_PROFILE_NAME_MAX_LENGTH - tail.length)}${tail}`;
    suffix += 1;
  }
  return name;
};

const withNewProfile = (
  current: LocalStyleProfilesConfig,
  id: string,
  baseName: string,
): LocalStyleProfilesConfig => {
  const name = uniqueProfileName(
    new Set(current.custom.map((profile) => profile.name)),
    baseName,
  );
  return {
    ...current,
    custom: [
      ...current.custom,
      { id, name, baseToneId: POLISHED_TONE_ID, overrides: {} },
    ],
  };
};

const STYLE_SAVE_REFUSED = defineMessage({
  defaultMessage:
    "The saved styles could not be read completely, so this change was not saved. Reopen this dialog and try again.",
});

const STYLE_SAVE_UNCONFIRMED = defineMessage({
  defaultMessage:
    "The style change could not be confirmed and may apply later. Further edits could be overwritten.",
});

const useLocalProfileWrites = ({
  customDefinition,
  hasProfile,
  intl,
  onProfilePending,
  selectedToneId,
  setSelectedToneId,
}: {
  customDefinition: LocalStyleProfileDefinition | undefined;
  hasProfile: boolean;
  intl: ReturnType<typeof useIntl>;
  onProfilePending: (profileId: string | null) => void;
  selectedToneId: string;
  setSelectedToneId: Dispatch<SetStateAction<string>>;
}) => {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const notifySaveFailed = useCallback(
    (error: unknown) => {
      if (isLocalProfilesUnreadable(error)) {
        // The write never started, so nothing can arrive later and the
        // "may apply later" warning would be a lie. Say what happened.
        showErrorSnackbar(intl.formatMessage(STYLE_SAVE_REFUSED));
        return;
      }
      // Rejection does not prove that the native write was discarded or
      // settled. Keep the warning in this renderer even if this editor unmounts
      // or a later save succeeds; neither rules out an earlier late commit.
      produceAppState((draft) => {
        draft.settings.localStyleSaveUnconfirmed = true;
      });
      // While this editor is mounted the adjacent alert announces the issue and
      // remains keyboard reachable. A toast can cover the whole small dialog;
      // reserve it for a result that arrives after the editor has gone away.
      const state = getAppState();
      if (
        !mounted.current ||
        !state.settings.aiPostProcessingDialogOpen ||
        getEffectivePostProcessingMode(state) !== "local"
      ) {
        showErrorSnackbar(intl.formatMessage(STYLE_SAVE_UNCONFIRMED));
      }
    },
    [intl],
  );

  const saveProfiles = useCallback(
    (
      update: LocalStyleProfilesUpdate,
      onFailure?: () => void,
      onSuccess?: () => void,
    ): void => {
      setLocalStyleProfiles(update)
        .then(() => onSuccess?.())
        .catch((error: unknown) => {
          getLogger().error("Failed to save local style profiles", error);
          notifySaveFailed(error);
          onFailure?.();
        });
    },
    [notifySaveFailed],
  );

  const saveOverrides = useCallback(
    (toneId: string, update: LocalStyleProfileOverridesUpdate): void => {
      setLocalStyleProfileOverrides(toneId, update).catch((error: unknown) => {
        getLogger().error("Failed to save local style overrides", error);
        notifySaveFailed(error);
      });
    },
    [notifySaveFailed],
  );

  const updateProfile = useCallback(
    (patch: LocalStyleProfileOverrides) => {
      if (!hasProfile) return;
      if (customDefinition) {
        saveProfiles((current) =>
          buildCustomProfileUpdate(current, customDefinition, patch),
        );
        return;
      }
      saveOverrides(selectedToneId, (current) =>
        mergeOverrides(current, patch),
      );
    },
    [customDefinition, hasProfile, saveOverrides, saveProfiles, selectedToneId],
  );

  const createProfile = useCallback(() => {
    const id = createId();
    const baseName = intl.formatMessage({ defaultMessage: "My style" });
    // The write is queued behind whatever is already saving, so an older
    // preferences response can hand back a config without this profile for a
    // moment. Recording the id keeps the editor on it until the write lands or
    // fails, rather than selecting Polished and never selecting it again.
    onProfilePending(id);
    const createdToneId = localProfileToneId(id);
    saveProfiles(
      (current) => withNewProfile(current, id, baseName),
      () => {
        onProfilePending(null);
        // The write was not confirmed. Clearing the pending mark alone does
        // not re-run the selection effect, so fall back if this editor still
        // shows the provisional id. A later commit remains possible, and a
        // profile the person chose meanwhile is theirs and stays.
        setSelectedToneId((current) =>
          current === createdToneId ? POLISHED_TONE_ID : current,
        );
      },
      () => onProfilePending(null),
    );
    setSelectedToneId(createdToneId);
  }, [intl, onProfilePending, saveProfiles, setSelectedToneId]);

  const resetSection = useCallback(
    (section: LocalSection) => {
      if (!hasProfile) return;
      if (customDefinition) {
        saveProfiles((current) =>
          withCustomProfile(current, customDefinition.id, (candidate) => ({
            ...candidate,
            overrides: withoutSectionOverrides(candidate.overrides, section),
          })),
        );
        return;
      }
      saveOverrides(selectedToneId, (current) =>
        withoutSectionOverrides(current, section),
      );
    },
    [customDefinition, hasProfile, saveOverrides, saveProfiles, selectedToneId],
  );

  const resetProfile = useCallback(() => {
    if (customDefinition) {
      saveProfiles((current) =>
        withCustomProfile(current, customDefinition.id, (candidate) => ({
          ...candidate,
          overrides: {},
        })),
      );
      return;
    }
    saveOverrides(selectedToneId, {});
  }, [customDefinition, saveOverrides, saveProfiles, selectedToneId]);

  const deleteProfile = useCallback(() => {
    if (!customDefinition) return;
    const deletedToneId = localProfileToneId(customDefinition.id);
    saveProfiles(
      (current) => ({
        ...current,
        custom: current.custom.filter(
          (candidate) => candidate.id !== customDefinition.id,
        ),
      }),
      // The outcome is unconfirmed. Return to the prior selection for now;
      // the persistent warning makes clear this does not prove it was restored.
      () => setSelectedToneId(deletedToneId),
    );
    setSelectedToneId(POLISHED_TONE_ID);
  }, [customDefinition, saveProfiles, setSelectedToneId]);

  const renameProfile = useCallback(
    (name: string) => {
      if (!customDefinition) return;
      saveProfiles((current) =>
        withCustomProfile(current, customDefinition.id, (candidate) => ({
          ...candidate,
          name: uniqueProfileName(
            new Set(
              current.custom
                .filter((profile) => profile.id !== candidate.id)
                .map((profile) => profile.name),
            ),
            name,
          ),
        })),
      );
    },
    [customDefinition, saveProfiles],
  );

  const setBaseTone = useCallback(
    (baseToneId: string) => {
      if (!customDefinition) return;
      saveProfiles((current) =>
        withCustomProfile(current, customDefinition.id, (candidate) => ({
          ...candidate,
          baseToneId,
        })),
      );
    },
    [customDefinition, saveProfiles],
  );

  return {
    updateProfile,
    createProfile,
    resetProfile,
    resetSection,
    deleteProfile,
    renameProfile,
    setBaseTone,
  };
};

const useLocalProfileEditor = () => {
  const intl = useIntl();
  const pendingProfileId = useRef<string | null>(null);
  const onProfilePending = useCallback((profileId: string | null) => {
    pendingProfileId.current = profileId;
  }, []);
  const config = useAppStore((state) => state.settings.localStyleProfiles);
  const toneById = useAppStore((state) => state.toneById);
  const [selectedToneId, setSelectedToneId] =
    useState<string>(POLISHED_TONE_ID);

  const customProfileId = parseLocalProfileToneId(selectedToneId);
  const customDefinition = findCustomDefinition(config, customProfileId);

  // A stable profile keeps the preview's memo from recomputing on every
  // keystroke elsewhere on the page.
  const profile = useMemo(
    () =>
      resolveLocalStyleProfileForTone(
        selectedToneId,
        config,
        customProfileId,
      ) ??
      resolveLocalStyleProfileForTone(POLISHED_TONE_ID, config) ??
      null,
    [config, customProfileId, selectedToneId],
  );

  // The dot and the reset link answer "does this profile still differ from the
  // style it is built on". A built-in is compared with the tone as shipped, so
  // its own overrides are what the dot reports. A custom profile is compared
  // with the base the user configured, because it inherits those overrides and
  // only its own layer should count as a difference.
  const baseProfile = useMemo(
    () =>
      customDefinition
        ? resolveLocalStyleProfileForTone(customDefinition.baseToneId, config)
        : resolveLocalStyleProfile(selectedToneId),
    [config, customDefinition, selectedToneId],
  );

  const profileOptions = useMemo(() => {
    const builtIn = getBuiltInLocalProfileToneIds().map((toneId) => ({
      value: toneId,
      label: toneById[toneId]?.name ?? toneId,
    }));
    // A custom profile may carry a built-in name, and a rename that reaches one
    // after a locale change is no different. The suffix keeps two options that
    // edit different profiles apart, in the picker and in the accessible name.
    const displayName = (name: string): string =>
      name.trim().length > 0
        ? name.trim()
        : intl.formatMessage({ defaultMessage: "Custom style" });
    const customLabels = uniqueProfileLabels(
      builtIn.map((option) => option.label),
      config.custom.map((definition) => displayName(definition.name)),
      (name, attempt) =>
        intl.formatMessage(
          { defaultMessage: "{name} (custom)" },
          { name: attempt === 1 ? name : `${name} ${attempt}` },
        ),
    );
    const custom = config.custom.map((definition, index) => ({
      value: localProfileToneId(definition.id),
      label: customLabels[index] ?? displayName(definition.name),
    }));
    return [...builtIn, ...custom];
  }, [config.custom, intl, toneById]);

  const writes = useLocalProfileWrites({
    customDefinition,
    hasProfile: Boolean(profile),
    intl,
    onProfilePending,
    selectedToneId,
    setSelectedToneId,
  });

  useEffect(() => {
    if (!customProfileId) return;
    if (customDefinition) return;
    // The create clears the marker when its promise settles, so an older save
    // that briefly drops the optimistic profile cannot reset the selection
    // before the create commits. A deletion never sets the marker, so it
    // resets at once.
    if (pendingProfileId.current === customProfileId) return;
    setSelectedToneId(POLISHED_TONE_ID);
  }, [customDefinition, customProfileId]);

  return {
    intl,
    config,
    toneById,
    selectedToneId,
    setSelectedToneId,
    customDefinition,
    profile,
    baseProfile,
    profileOptions,
    ...writes,
  };
};

const PREVIEW_SAMPLE =
  "um so i think we should move the review to friday and uh let me know if that works for you";

/**
 * The preview is meant for a sentence, and the engine runs on the render thread
 * for every edit. A pasted document would hold the settings page still, and the
 * diff cap is applied after the engine has already read all of it.
 */
const PREVIEW_SAMPLE_MAX_LENGTH = 2000;

/**
 * The engine is deterministic and instant, so the settings page can show what a
 * style actually does instead of asking the user to trust a list of switches.
 * The sample is editable because the sentence a person dictates is the one they
 * want to judge.
 */
/** One full-width row of the preview card, inset like the rows beside it. */
const previewRowSx = { px: 2, py: 1.5, width: "100%" };

/** A word the style took out, and a word it wrote in its place. */
const removedWordSx = {
  color: "text.secondary",
  textDecoration: "line-through",
  textDecorationColor: "currentColor",
} as const;

const addedWordSx = {
  color: "text.primary",
  textDecoration: "underline",
  textDecorationThickness: "1px",
  textUnderlineOffset: "2px",
  textDecorationColor: "currentColor",
} as const;

type KeyedSegment = { key: string; segment: PreviewDiffSegment };

/**
 * Each segment keyed by where it sits in the result, so a re-render of the same
 * comparison keeps the nodes and a changed one replaces them.
 */
const keyedSegments = (
  segments: readonly PreviewDiffSegment[],
): KeyedSegment[] => {
  let offset = 0;
  return segments.map((segment) => {
    const key = `${segment.kind}:${offset}`;
    offset += segment.text.length;
    return { key, segment };
  });
};

/**
 * The result with the words that changed marked, because two similar paragraphs
 * make the reader hunt for the difference the panel exists to show.
 */
const PreviewResult = ({ diff }: { diff: PreviewDiff }) => {
  return (
    <>
      {keyedSegments(diff.segments).map(({ key, segment }) => {
        if (segment.kind === "same") {
          return <Fragment key={key}>{segment.text}</Fragment>;
        }
        return (
          <Box
            key={key}
            component={segment.kind === "removed" ? "del" : "ins"}
            sx={segment.kind === "removed" ? removedWordSx : addedWordSx}
          >
            <Box component="span" sx={visuallyHidden} data-visually-hidden="">
              {segment.kind === "removed" ? (
                <FormattedMessage defaultMessage="Removed:" />
              ) : (
                <FormattedMessage defaultMessage="Added:" />
              )}{" "}
            </Box>
            {segment.text}
          </Box>
        );
      })}
    </>
  );
};

/**
 * The count beside the result. The caller renders it only when the style did
 * something, either a marked change or the same text back.
 */
const PreviewChangeCount = ({
  unchanged,
  marks,
}: {
  unchanged: boolean;
  marks: number;
}) =>
  unchanged ? (
    <FormattedMessage defaultMessage="No changes" />
  ) : (
    <FormattedMessage
      defaultMessage="{count, plural, one {# change} other {# changes}}"
      values={{ count: marks }}
    />
  );

/** The note under the result, in the one state that applies to it. */
const previewNoteSx = { color: "text.secondary", mt: 1 } as const;

type PreviewState = {
  /** Local styling is English only, and a skipped language is not a result. */
  english: boolean;
  /** The sample itself is blank, so there is nothing to compare. */
  empty: boolean;
  /** Cleanup removed every word, and Local mode keeps the original text. */
  keepsOriginal: boolean;
  unchanged: boolean;
  /** The comparison ran and only capitals, spacing or sentence marks moved. */
  onlySurfaceChanges: boolean;
};

/**
 * The language the preview styles for.
 *
 * The preview has to read the same language a dictation would, including the
 * saved one and the keyboard layout, or it shows English punctuation to a
 * speaker whose dictations never get it. Following the keyboard layout means
 * the OS, not the store, holds the answer, so a layout the speaker switched
 * while the app was in the background is only read again on the next focus.
 */
const usePreviewLanguage = (): { language: string; english: boolean } => {
  const dictationLanguage = useAppStore(getMyDictationLanguage);
  const [language, setLanguage] = useState<string>(dictationLanguage);
  // The lookup can finish after a later one, when the OS answers the older
  // request last, so a result only lands if it belongs to the newest request.
  const generation = useRef(0);
  const resolve = useCallback(() => {
    const request = ++generation.current;
    loadMyEffectiveDictationLanguage(getAppState())
      .then((resolved) => {
        if (request === generation.current) setLanguage(resolved);
      })
      // A failed resolve keeps the language the store already showed.
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    setLanguage(dictationLanguage);
    resolve();
  }, [dictationLanguage, resolve]);
  useWindowFocusRefresh(resolve);
  return { language, english: isEnglishSanitizeLanguage(language) };
};

/** The sample field, with the restore control that appears once it is edited. */
const PreviewSampleField = ({
  sample,
  onChange,
}: {
  sample: string;
  onChange: (value: string) => void;
}) => (
  <>
    <Box sx={previewRowSx}>
      <TextField
        size="small"
        fullWidth
        multiline
        minRows={2}
        value={sample}
        onChange={(event) => onChange(event.target.value)}
        slotProps={{ htmlInput: { maxLength: PREVIEW_SAMPLE_MAX_LENGTH } }}
        label={<FormattedMessage defaultMessage="Sample dictation" />}
        helperText={
          sample.length >= PREVIEW_SAMPLE_MAX_LENGTH ? (
            <FormattedMessage
              defaultMessage="The preview stops at {limit} characters."
              values={{ limit: PREVIEW_SAMPLE_MAX_LENGTH }}
            />
          ) : undefined
        }
      />
    </Box>
    <Box
      sx={{
        ...previewRowSx,
        pt: 0,
        display: "flex",
        justifyContent: "flex-end",
      }}
    >
      <Button
        size="small"
        onClick={() => onChange(PREVIEW_SAMPLE)}
        disabled={sample === PREVIEW_SAMPLE}
      >
        <FormattedMessage defaultMessage="Restore sample" />
      </Button>
    </Box>
  </>
);

/**
 * Why the result reads as it does. A skipped language is not an empty result,
 * and a style that only moved capitals is not a style that changed nothing, so
 * each of those states needs its own sentence rather than a bare count.
 */
const PreviewStateNote = ({ state }: { state: PreviewState }) => {
  if (!state.english) {
    return (
      <Typography variant="caption" component="p" sx={previewNoteSx}>
        <FormattedMessage defaultMessage="Local styling supports English only, so this sample is left unchanged." />
      </Typography>
    );
  }
  if (state.keepsOriginal) {
    return (
      <Typography variant="caption" component="p" sx={previewNoteSx}>
        <FormattedMessage defaultMessage="Cleanup removes every word in this sample, so Local mode keeps the original text." />
      </Typography>
    );
  }
  if (state.empty || (!state.unchanged && !state.onlySurfaceChanges)) {
    return null;
  }
  return (
    <Typography variant="caption" component="p" sx={previewNoteSx}>
      {state.unchanged ? (
        <FormattedMessage defaultMessage="This style leaves the sample unchanged." />
      ) : (
        <FormattedMessage defaultMessage="This style only changes capitals, spacing and sentence marks in this sample." />
      )}
    </Typography>
  );
};

/** The marked result, or the plain text when there is no comparison to show. */
const PreviewText = ({
  diff,
  shown,
}: {
  diff: PreviewDiff | null;
  shown: string;
}) => (diff ? <PreviewResult diff={diff} /> : <>{shown}</>);

const PreviewResultBody = ({
  diff,
  shown,
  state,
}: {
  diff: PreviewDiff | null;
  shown: string;
  state: PreviewState;
}) => {
  const marks = diff?.changes ?? 0;
  const showsCount =
    diff !== null && !state.empty && (state.unchanged || marks > 0);
  return (
    <Box sx={previewRowSx}>
      <Stack
        direction="row"
        spacing={1.5}
        sx={{ alignItems: "baseline", justifyContent: "space-between" }}
      >
        <Typography
          variant="caption"
          component="p"
          sx={{ color: "text.secondary" }}
        >
          <FormattedMessage defaultMessage="Result" />
        </Typography>
        {/*
          The live region stays mounted so the first count has somewhere to
          appear. A region inserted together with its text is not announced.
        */}
        <Typography
          variant="caption"
          component="p"
          // The result itself is long, and re-reading it on every keystroke
          // buries the answer. The count is the short summary a screen reader
          // can announce once the sample settles.
          role="status"
          sx={{ color: "text.secondary" }}
        >
          {showsCount && (
            <PreviewChangeCount unchanged={state.unchanged} marks={marks} />
          )}
        </Typography>
      </Stack>
      <Typography
        variant="body2"
        sx={{
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          color: state.empty ? "text.secondary" : "text.primary",
        }}
      >
        {state.empty ? (
          <FormattedMessage defaultMessage="Nothing to preview yet." />
        ) : (
          <PreviewText diff={diff} shown={shown} />
        )}
      </Typography>
      <PreviewStateNote state={state} />
    </Box>
  );
};

const LocalPreviewCard = ({ profile }: { profile: LocalStyleProfile }) => {
  const { language, english } = usePreviewLanguage();
  const [sample, setSample] = useState(PREVIEW_SAMPLE);
  // The field stays bound to `sample` while the engine reads the settled value,
  // so a keystroke is never held behind the style pass.
  const previewSample = useDeferredValue(sample);
  // The same terms the live path hands the engine, so a dictionary name in the
  // sample previews with the spelling a dictation would get.
  const dictionaryTerms = useAppStore(
    collectStyleDictionaryTerms,
    (a, b) =>
      a.length === b.length && a.every((term, index) => term === b[index]),
  );
  const result = useMemo(
    () =>
      // Local mode leaves a non-English dictation alone, so the preview shows
      // the sample unchanged rather than formatting text the engine skips.
      english
        ? applyLocalStyle(previewSample, profile, { language, dictionaryTerms })
        : null,
    [dictionaryTerms, english, language, profile, previewSample],
  );
  // An empty result is a refusal, not a blank style: the live path keeps the
  // raw transcript when cleanup removes every word, so the preview shows the
  // sample and says why rather than claiming there is nothing to preview.
  const keepsOriginal =
    previewSample.trim() !== "" && result !== null && result.text.trim() === "";
  const diff = useMemo(
    () =>
      result && !keepsOriginal
        ? diffPreviewText(previewSample, result.text)
        : null,
    [keepsOriginal, result, previewSample],
  );
  const shown = result && !keepsOriginal ? result.text : previewSample;
  const unchanged =
    result !== null && !keepsOriginal && result.text === previewSample.trim();
  // The marks are word-level, so a style that only capitalised, re-spaced or
  // repunctuated the sample changes the text without marking anything. A
  // comparison that did not run proves nothing about what the style changed.
  const state: PreviewState = {
    english,
    empty: previewSample.trim() === "",
    keepsOriginal,
    unchanged,
    onlySurfaceChanges: diff !== null && !unchanged && diff.changes === 0,
  };

  return (
    <SettingCard surface="flat">
      <PreviewSampleField sample={sample} onChange={setSample} />
      <PreviewResultBody diff={diff} shown={shown} state={state} />
    </SettingCard>
  );
};

/**
 * The promise Local mode makes, beside the preview it applies to. It sits in
 * the reading column rather than between the controls, because it answers a
 * question about the result and not a question about a setting.
 */
const LocalPrivacyCard = () => (
  <SettingsNoticeCard
    icon={<ShieldCheck size={18} strokeWidth={1.9} aria-hidden />}
  >
    <LocalModeNotice />
  </SettingsNoticeCard>
);

const profileFlags = (
  config: LocalStyleProfilesConfig,
  profile: LocalStyleProfile,
  base: LocalStyleProfile | null,
) => ({
  atProfileLimit: config.custom.length >= LOCAL_PROFILE_LIMIT,
  hasOverrides: LOCAL_SECTIONS.some((section) =>
    sectionIsCustomized(profile, base, section),
  ),
  showsListMarker: profile.format === "bullets" || profile.format === "notes",
});

export const LocalStyleProfilesSettings = () => {
  const idScope = useId();
  const {
    intl,
    config,
    toneById,
    selectedToneId,
    setSelectedToneId,
    customDefinition,
    profile,
    baseProfile,
    profileOptions,
    updateProfile,
    createProfile,
    resetProfile,
    resetSection,
    deleteProfile,
    renameProfile,
    setBaseTone,
  } = useLocalProfileEditor();
  const saveUnconfirmed = useAppStore(
    (state) => state.settings.localStyleSaveUnconfirmed,
  );
  const [section, setSection] = useState<LocalSection>("corrections");
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const styleSelectorRef = useRef<HTMLDivElement>(null);

  if (!profile) return null;

  const selectedName = profileOptionLabel(profileOptions, selectedToneId);
  const { atProfileLimit, hasOverrides, showsListMarker } = profileFlags(
    config,
    profile,
    baseProfile,
  );
  const customized: Record<LocalSection, boolean> = {
    corrections: sectionIsCustomized(profile, baseProfile, "corrections"),
    grammar: sectionIsCustomized(profile, baseProfile, "grammar"),
    writing: sectionIsCustomized(profile, baseProfile, "writing"),
  };
  const sectionContent: Record<LocalSection, ReactNode> = {
    corrections: (
      <LocalCorrectionsCard
        intl={intl}
        profile={profile}
        updateProfile={updateProfile}
      />
    ),
    grammar: (
      <LocalGrammarCard profile={profile} updateProfile={updateProfile} />
    ),
    writing: (
      <LocalWritingCard
        intl={intl}
        profile={profile}
        format={profile.format}
        showsListMarker={showsListMarker}
        updateProfile={updateProfile}
      />
    ),
  };

  return (
    <SettingIdScopeProvider value={idScope}>
      <Box
        sx={{
          width: "100%",
          containerType: "inline-size",
          containerName: "local-style-panel",
        }}
      >
        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr)",
            gap: 3,
            alignItems: "start",
            "@container local-style-panel (min-width: 820px)": {
              gridTemplateColumns: "minmax(0, 1fr) 300px",
            },
          }}
        >
          <Stack spacing={2} sx={{ minWidth: 0 }}>
            <LocalProfileCard
              intl={intl}
              profileOptions={profileOptions}
              selectedToneId={selectedToneId}
              customDefinition={customDefinition}
              toneById={toneById}
              selectedName={selectedName}
              hasOverrides={hasOverrides}
              atProfileLimit={atProfileLimit}
              saveUnconfirmed={saveUnconfirmed}
              onSelectTone={setSelectedToneId}
              onRename={renameProfile}
              onSelectBase={setBaseTone}
              onCreate={createProfile}
              onReset={resetProfile}
              onRequestDelete={() => setDeleteConfirmOpen(true)}
              styleSelectorRef={styleSelectorRef}
            />
            <LocalSectionTabs
              intl={intl}
              section={section}
              customized={customized}
              onChange={setSection}
              onResetSection={resetSection}
              panels={sectionContent}
            />
          </Stack>
          <Stack spacing={2} sx={{ minWidth: 0 }}>
            <LocalPreviewCard profile={profile} />
            <LocalPrivacyCard />
          </Stack>
        </Box>
        <ConfirmDialog
          isOpen={deleteConfirmOpen}
          destructive
          title={<FormattedMessage defaultMessage="Delete profile" />}
          content={
            <FormattedMessage defaultMessage="Deleting this profile removes it from this computer. This cannot be undone." />
          }
          confirmLabel={<FormattedMessage defaultMessage="Delete" />}
          onCancel={() => setDeleteConfirmOpen(false)}
          onConfirm={() => {
            setDeleteConfirmOpen(false);
            deleteProfile();
            requestAnimationFrame(() => {
              styleSelectorRef.current
                ?.querySelector<HTMLElement>('[role="combobox"]')
                ?.focus();
            });
          }}
        />
      </Box>
    </SettingIdScopeProvider>
  );
};
