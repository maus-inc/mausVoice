/**
 * Built-in local profiles and the mapping from the existing style workflow.
 *
 * A profile is a named set of options the engine understands, not a prompt, so
 * a profile can be honoured with no provider. The `local-custom` profile lets a
 * user change the options without writing one.
 */

import type {
  LocalStyleCleanup,
  LocalStyleFormat,
  LocalStyleProfile,
} from "./local-style.types";

export const DEFAULT_LOCAL_STYLE_PROFILE_ID = "local-standard";

const allCleanup = (): LocalStyleCleanup => ({
  speech: true,
  selfCorrections: true,
  spokenFormatting: true,
  discourse: true,
  grammar: true,
  spelling: true,
  punctuation: true,
  style: true,
});

const baseProfile = (
  overrides: Partial<LocalStyleProfile> &
    Pick<LocalStyleProfile, "id" | "name">,
): LocalStyleProfile => ({
  description: "",
  isBuiltin: true,
  format: "prose",
  register: "neutral",
  concision: "light",
  strictness: "conservative",
  contractions: "preserve",
  regionalSpelling: "preserve",
  paragraphs: "keep",
  cleanup: allCleanup(),
  ...overrides,
});

export const LOCAL_STYLE_PROFILES: readonly LocalStyleProfile[] = [
  baseProfile({
    id: DEFAULT_LOCAL_STYLE_PROFILE_ID,
    name: "Local standard",
    description:
      "Clean up speech, spelling, grammar and punctuation, then format as prose.",
  }),
  baseProfile({
    id: "local-clean",
    name: "Local cleanup",
    description:
      "Correct speech and language errors without changing the wording.",
    concision: "none",
    cleanup: { ...allCleanup(), discourse: false, style: false },
  }),
  baseProfile({
    id: "local-casual",
    name: "Local casual",
    description: "Clean up a message and keep it casual and short.",
    format: "chat",
    register: "casual",
  }),
  baseProfile({
    id: "local-professional",
    name: "Local professional",
    description: "Clean up the text in a professional register.",
    register: "professional",
    contractions: "expand",
  }),
  baseProfile({
    id: "local-custom",
    name: "Local custom",
    description: "Your own mix of cleanup, register and format options.",
    isBuiltin: false,
    cleanup: { ...allCleanup(), discourse: false },
  }),
];

const FALLBACK_PROFILE = LOCAL_STYLE_PROFILES[0] as LocalStyleProfile;

export const resolveLocalStyleProfile = (
  profileId: string | null | undefined,
): LocalStyleProfile =>
  LOCAL_STYLE_PROFILES.find((profile) => profile.id === profileId) ??
  FALLBACK_PROFILE;

const PROFILE_BY_TONE: Readonly<Record<string, string>> = {
  default: "local-standard",
  formal: "local-professional",
  chat: "local-casual",
  concise: "local-standard",
  prompt: "local-standard",
  email: "local-standard",
  bullets: "local-standard",
  notes: "local-standard",
  "local-standard": "local-standard",
  "local-clean": "local-clean",
  "local-casual": "local-casual",
  "local-professional": "local-professional",
  "local-custom": "local-custom",
};

const FORMAT_BY_TONE: Readonly<Record<string, LocalStyleFormat>> = {
  default: "prose",
  formal: "prose",
  chat: "chat",
  concise: "prose",
  prompt: "prompt",
  email: "email",
  bullets: "bullets",
  notes: "notes",
  "local-standard": "prose",
  "local-clean": "prose",
  "local-casual": "chat",
  "local-professional": "prose",
};

export const localStyleProfileForTone = (
  toneId: string | null,
): LocalStyleProfile | null => {
  if (!toneId) return null;
  const profileId = PROFILE_BY_TONE[toneId];
  if (!profileId) return null;
  const profile = resolveLocalStyleProfile(profileId);
  if (profileId === "local-custom") return profile;
  const format = FORMAT_BY_TONE[toneId];
  if (!format) return profile;
  if (toneId === "concise") return { ...profile, concision: "strong" };
  return { ...profile, format };
};

export const LOCAL_STYLE_PROFILE_IDS: readonly string[] =
  LOCAL_STYLE_PROFILES.map((profile) => profile.id);

export type LocalStyleMessage = {
  defaultMessage: string;
};

export type LocalStyleProfileOption<T extends string> = {
  value: T;
  label: LocalStyleMessage;
};

export const LOCAL_STYLE_FORMAT_OPTIONS: ReadonlyArray<
  LocalStyleProfileOption<LocalStyleProfile["format"]>
> = [
  { value: "prose", label: { defaultMessage: "Prose" } },
  { value: "email", label: { defaultMessage: "Email" } },
  { value: "chat", label: { defaultMessage: "Chat" } },
  { value: "bullets", label: { defaultMessage: "Bullets" } },
  { value: "numbered", label: { defaultMessage: "Numbered list" } },
  { value: "notes", label: { defaultMessage: "Notes" } },
  { value: "prompt", label: { defaultMessage: "Prompt" } },
];

export const LOCAL_STYLE_REGISTER_OPTIONS: ReadonlyArray<
  LocalStyleProfileOption<LocalStyleProfile["register"]>
> = [
  { value: "casual", label: { defaultMessage: "Casual" } },
  { value: "neutral", label: { defaultMessage: "Neutral" } },
  { value: "professional", label: { defaultMessage: "Professional" } },
  { value: "formal", label: { defaultMessage: "Formal" } },
];

export const LOCAL_STYLE_CONCISION_OPTIONS: ReadonlyArray<
  LocalStyleProfileOption<LocalStyleProfile["concision"]>
> = [
  { value: "none", label: { defaultMessage: "Keep every word" } },
  { value: "light", label: { defaultMessage: "Remove filler phrases" } },
  { value: "strong", label: { defaultMessage: "Tighten the wording" } },
];

export const LOCAL_STYLE_STRICTNESS_OPTIONS: ReadonlyArray<
  LocalStyleProfileOption<LocalStyleProfile["strictness"]>
> = [
  { value: "conservative", label: { defaultMessage: "Conservative" } },
  { value: "balanced", label: { defaultMessage: "Balanced" } },
];

export const LOCAL_STYLE_CONTRACTIONS_OPTIONS: ReadonlyArray<
  LocalStyleProfileOption<LocalStyleProfile["contractions"]>
> = [
  { value: "preserve", label: { defaultMessage: "Keep contractions" } },
  { value: "expand", label: { defaultMessage: "Expand contractions" } },
];

export const LOCAL_STYLE_REGIONAL_OPTIONS: ReadonlyArray<
  LocalStyleProfileOption<LocalStyleProfile["regionalSpelling"]>
> = [
  { value: "preserve", label: { defaultMessage: "Keep spelling" } },
  { value: "american", label: { defaultMessage: "American spelling" } },
  { value: "british", label: { defaultMessage: "British spelling" } },
];

export const LOCAL_STYLE_PARAGRAPH_OPTIONS: ReadonlyArray<
  LocalStyleProfileOption<LocalStyleProfile["paragraphs"]>
> = [
  { value: "keep", label: { defaultMessage: "Keep paragraphs" } },
  { value: "split", label: { defaultMessage: "Split long paragraphs" } },
];

export const LOCAL_STYLE_CLEANUP_OPTIONS: ReadonlyArray<{
  key: keyof LocalStyleCleanup;
  label: LocalStyleMessage;
  description: LocalStyleMessage;
}> = [
  {
    key: "speech",
    label: { defaultMessage: "Remove fillers and stutters" },
    description: { defaultMessage: "Drops filler sounds and repeated words." },
  },
  {
    key: "selfCorrections",
    label: { defaultMessage: "Apply spoken corrections" },
    description: {
      defaultMessage:
        "Keeps the corrected value when you say things like no wait.",
    },
  },
  {
    key: "spokenFormatting",
    label: { defaultMessage: "Apply spoken formatting" },
    description: {
      defaultMessage:
        "Writes punctuation, symbols and emoji you name out loud.",
    },
  },
  {
    key: "discourse",
    label: { defaultMessage: "Remove discourse markers" },
    description: {
      defaultMessage:
        "Drops phrases like you know and I mean when they add nothing.",
    },
  },
  {
    key: "grammar",
    label: { defaultMessage: "Fix grammar" },
    description: {
      defaultMessage:
        "Corrects agreement, articles and common word confusions.",
    },
  },
  {
    key: "spelling",
    label: { defaultMessage: "Fix spelling" },
    description: {
      defaultMessage: "Corrects common misspellings and missing apostrophes.",
    },
  },
  {
    key: "punctuation",
    label: { defaultMessage: "Fix punctuation" },
    description: {
      defaultMessage:
        "Corrects spacing around commas, full stops and pronouns.",
    },
  },
  {
    key: "style",
    label: { defaultMessage: "Apply style options" },
    description: {
      defaultMessage: "Applies your register and concision choices.",
    },
  },
];

export const LOCAL_STYLE_CUSTOM_STORAGE_KEY =
  "mausvoice.local-style.custom-profile";

export type LocalStyleCustomOptions = Pick<
  LocalStyleProfile,
  | "format"
  | "register"
  | "concision"
  | "strictness"
  | "contractions"
  | "regionalSpelling"
  | "paragraphs"
  | "cleanup"
>;

export const DEFAULT_LOCAL_STYLE_CUSTOM_OPTIONS: LocalStyleCustomOptions = {
  format: "prose",
  register: "neutral",
  concision: "light",
  strictness: "conservative",
  contractions: "preserve",
  regionalSpelling: "preserve",
  paragraphs: "keep",
  cleanup: {
    speech: true,
    selfCorrections: true,
    spokenFormatting: true,
    discourse: false,
    grammar: true,
    spelling: true,
    punctuation: true,
    style: true,
  },
};

const pickOption = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T => (allowed.includes(value as T) ? (value as T) : fallback);

const optionValues = <T extends string>(
  options: ReadonlyArray<{ value: T }>,
): T[] => options.map((option) => option.value);

const normalizeCleanup = (input: unknown): LocalStyleCleanup => {
  const source =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>)
      : {};
  return {
    speech: source.speech !== false,
    selfCorrections: source.selfCorrections !== false,
    spokenFormatting: source.spokenFormatting !== false,
    discourse: source.discourse === true,
    grammar: source.grammar !== false,
    spelling: source.spelling !== false,
    punctuation: source.punctuation !== false,
    style: source.style !== false,
  };
};

export const localStyleProfileFromOptions = (
  input: Partial<LocalStyleCustomOptions> | null | undefined,
): LocalStyleProfile => {
  const defaults = DEFAULT_LOCAL_STYLE_CUSTOM_OPTIONS;
  const source = input ?? {};
  return {
    id: "local-custom",
    name: "Local custom",
    description: "Your own mix of cleanup, register and format options.",
    isBuiltin: false,
    format: pickOption(
      source.format,
      optionValues(LOCAL_STYLE_FORMAT_OPTIONS),
      defaults.format,
    ),
    register: pickOption(
      source.register,
      optionValues(LOCAL_STYLE_REGISTER_OPTIONS),
      defaults.register,
    ),
    concision: pickOption(
      source.concision,
      optionValues(LOCAL_STYLE_CONCISION_OPTIONS),
      defaults.concision,
    ),
    strictness: pickOption(
      source.strictness,
      optionValues(LOCAL_STYLE_STRICTNESS_OPTIONS),
      defaults.strictness,
    ),
    contractions: pickOption(
      source.contractions,
      optionValues(LOCAL_STYLE_CONTRACTIONS_OPTIONS),
      defaults.contractions,
    ),
    regionalSpelling: pickOption(
      source.regionalSpelling,
      optionValues(LOCAL_STYLE_REGIONAL_OPTIONS),
      defaults.regionalSpelling,
    ),
    paragraphs: pickOption(
      source.paragraphs,
      optionValues(LOCAL_STYLE_PARAGRAPH_OPTIONS),
      defaults.paragraphs,
    ),
    cleanup: normalizeCleanup(source.cleanup ?? defaults.cleanup),
  };
};
