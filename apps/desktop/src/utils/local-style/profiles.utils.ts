import { z } from "zod";
import {
  BULLETS_TONE_ID,
  CHAT_TONE_ID,
  CONCISE_TONE_ID,
  EMAIL_TONE_ID,
  FORMAL_TONE_ID,
  LOCAL_CASUAL_TONE_ID,
  LOCAL_CLEAN_TONE_ID,
  LOCAL_CUSTOM_TONE_ID,
  LOCAL_PROFESSIONAL_TONE_ID,
  LOCAL_STANDARD_TONE_ID,
  NOTES_TONE_ID,
  POLISHED_TONE_ID,
  PROMPT_TONE_ID,
} from "../tone-ids";
import {
  LOCAL_PROFILE_LIMIT,
  LOCAL_PROFILE_NAME_MAX_LENGTH,
  LOCAL_PROFILE_SCAN_LIMIT,
  type LocalCleanupOptions,
  type LocalGrammarOptions,
  type LocalStyleProfile,
  type LocalStyleProfileDefinition,
  type LocalStyleProfileOverrides,
  type LocalStyleProfileOverridesByTone,
  type LocalStyleProfilesConfig,
  type LocalStyleStrictness,
} from "./local-style.types";

const BASE_PROFILE: LocalStyleProfile = {
  format: "prose",
  register: "neutral",
  cleanup: {
    fillers: true,
    stutters: true,
    selfCorrections: true,
    spokenPunctuation: true,
    spokenForms: true,
  },
  grammar: {
    spelling: true,
    agreement: true,
    articles: true,
    wordConfusion: true,
    punctuation: true,
  },
  concision: "off",
  strictness: "balanced",
  contractions: "keep",
  spellingVariant: "keep",
  paragraphs: "auto",
  listMarker: "bullet",
  headings: false,
};

const withProfile = (
  overrides: Partial<LocalStyleProfile> & {
    cleanup?: Partial<LocalCleanupOptions>;
    grammar?: Partial<LocalGrammarOptions>;
  },
): LocalStyleProfile => ({
  ...BASE_PROFILE,
  ...overrides,
  cleanup: { ...BASE_PROFILE.cleanup, ...overrides.cleanup },
  grammar: { ...BASE_PROFILE.grammar, ...overrides.grammar },
});

/**
 * The built-in styles are the built-in local profiles. A person selects one
 * through the existing style picker, in Manual or Based on app mode, and the
 * engine uses this profile for it. A custom prompt-only style has no entry, so
 * it is reported as unsupported rather than restyled as some other profile.
 */
const BUILT_IN_PROFILES: Readonly<Record<string, LocalStyleProfile>> = {
  [POLISHED_TONE_ID]: withProfile({}),
  [FORMAL_TONE_ID]: withProfile({
    register: "formal",
    contractions: "expand",
    concision: "light",
  }),
  [CHAT_TONE_ID]: withProfile({
    format: "chat",
    register: "casual",
    concision: "light",
  }),
  [CONCISE_TONE_ID]: withProfile({ concision: "strong" }),
  [PROMPT_TONE_ID]: withProfile({ format: "prompt", concision: "light" }),
  [EMAIL_TONE_ID]: withProfile({
    format: "email",
    register: "formal",
    contractions: "expand",
    concision: "light",
  }),
  [BULLETS_TONE_ID]: withProfile({
    format: "bullets",
    concision: "light",
    listMarker: "bullet",
  }),
  [NOTES_TONE_ID]: withProfile({
    format: "notes",
    concision: "light",
    headings: true,
  }),
  // The local styles are the on-device promise made selectable. Each one is a
  // profile the engine understands, so it is honoured with no provider, and
  // the style list can describe what it does.
  [LOCAL_STANDARD_TONE_ID]: withProfile({ concision: "light" }),
  [LOCAL_CLEAN_TONE_ID]: withProfile({}),
  [LOCAL_CASUAL_TONE_ID]: withProfile({
    format: "chat",
    register: "casual",
    concision: "light",
  }),
  [LOCAL_PROFESSIONAL_TONE_ID]: withProfile({
    register: "formal",
    contractions: "expand",
    concision: "light",
  }),
  [LOCAL_CUSTOM_TONE_ID]: withProfile({}),
};

/**
 * The categories that remove or rewrite the speaker's words. Conservative
 * raises the bar for these only: fixing an error is not a style choice, so a
 * spelling or article repair runs at every strictness.
 */
const REWRITE_CATEGORIES: ReadonlySet<string> = new Set([
  "concision",
  "filler",
  "register",
  "self-correction",
  "stutter",
]);

/**
 * The confidence an edit in this category needs to survive. Balanced keeps
 * every rule the engine ships. Conservative keeps a rewrite only when it is
 * near certain, so the dictation keeps its wording unless the engine is sure.
 */
export const localStyleConfidenceFloor = (
  strictness: LocalStyleStrictness,
  category?: string,
): number =>
  strictness === "conservative" && category && REWRITE_CATEGORIES.has(category)
    ? 0.9
    : 0;

const formatSchema = z.enum([
  "prose",
  "email",
  "chat",
  "prompt",
  "bullets",
  "notes",
]);
const registerSchema = z.enum(["neutral", "formal", "casual"]);
const concisionSchema = z.enum(["off", "light", "strong"]);
const contractionsSchema = z.enum(["keep", "expand", "contract"]);
const spellingVariantSchema = z.enum(["keep", "american", "british"]);
const paragraphsSchema = z.enum(["auto", "single", "sentence"]);
const listMarkerSchema = z.enum(["bullet", "numbered"]);

const cleanupSchema = z
  .object({
    fillers: z.boolean(),
    stutters: z.boolean(),
    selfCorrections: z.boolean(),
    spokenPunctuation: z.boolean(),
    spokenForms: z.boolean(),
  })
  .partial();

const grammarSchema = z
  .object({
    spelling: z.boolean(),
    agreement: z.boolean(),
    articles: z.boolean(),
    wordConfusion: z.boolean(),
    punctuation: z.boolean(),
  })
  .partial();

/**
 * Persisted overrides cross a boundary (localStorage survives upgrades), so
 * they are parsed into the shape rather than trusted. Unknown keys are dropped
 * and an invalid field invalidates its override, which keeps a stale snapshot
 * from changing how the engine reads its options.
 */
const localStyleProfileOverridesSchema = z.object({
  format: formatSchema.optional(),
  register: registerSchema.optional(),
  cleanup: cleanupSchema.optional(),
  grammar: grammarSchema.optional(),
  concision: concisionSchema.optional(),
  strictness: z.enum(["conservative", "balanced"]).optional(),
  contractions: contractionsSchema.optional(),
  spellingVariant: spellingVariantSchema.optional(),
  paragraphs: paragraphsSchema.optional(),
  listMarker: listMarkerSchema.optional(),
  headings: z.boolean().optional(),
});

const hasBuiltInLocalProfile = (toneId: string | null): boolean =>
  Boolean(toneId && Object.hasOwn(BUILT_IN_PROFILES, toneId));

export const getBuiltInLocalProfileToneIds = (): string[] =>
  Object.keys(BUILT_IN_PROFILES);

const applyProfileOverrides = (
  base: LocalStyleProfile,
  overrides: LocalStyleProfileOverrides,
): LocalStyleProfile => ({
  ...base,
  ...overrides,
  cleanup: { ...base.cleanup, ...overrides.cleanup },
  grammar: { ...base.grammar, ...overrides.grammar },
});

/**
 * The profile for a tone, or null when the tone has no deterministic local
 * implementation. Null is the honest answer for a custom prompt.
 */
export const resolveLocalStyleProfile = (
  toneId: string | null,
  overrides?: LocalStyleProfileOverridesByTone,
): LocalStyleProfile | null => {
  if (!toneId || !Object.hasOwn(BUILT_IN_PROFILES, toneId)) return null;
  const base = BUILT_IN_PROFILES[toneId];
  if (!base) return null;
  return applyProfileOverrides(base, overrides?.[toneId] ?? {});
};

const normalizeLocalStyleProfileOverridesByTone = (
  value: unknown,
): LocalStyleProfileOverridesByTone => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const stored = value as Record<string, unknown>;
  const normalized: LocalStyleProfileOverridesByTone = {};
  // The scan is bounded by the tones this build supports, so a hand-edited
  // preference with thousands of unknown keys costs one lookup per tone.
  for (const toneId of Object.keys(BUILT_IN_PROFILES)) {
    if (!Object.hasOwn(stored, toneId)) continue;
    const parsed = localStyleProfileOverridesSchema.safeParse(stored[toneId]);
    if (parsed.success) normalized[toneId] = parsed.data;
  }
  return normalized;
};

export {
  localProfileToneId,
  parseLocalProfileToneId,
} from "./local-style.types";

const localStyleProfileDefinitionSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().min(1).max(LOCAL_PROFILE_NAME_MAX_LENGTH),
  baseToneId: z.string().min(1),
  // One unreadable override falls back to the base style instead of failing the
  // whole definition. A failed definition dropped the person's named profile,
  // and the reload sweep then cleared the app assignments that named it.
  overrides: localStyleProfileOverridesSchema.default({}).catch({}),
});

export const emptyLocalStyleProfilesConfig = (): LocalStyleProfilesConfig => ({
  builtIn: {},
  custom: [],
});

/**
 * Whether a parsed value has the shape a stored config is written with.
 *
 * Valid JSON is not the same as a config. A payload whose `custom` is an object
 * normalizes to an empty list, and a reader that called that readable would let
 * a reload treat every assignment to a profile as stale. So a value that cannot
 * be a config is unreadable, which keeps the assignments and stops the writer
 * from replacing a payload it did not understand.
 */
const hasStoredConfigShape = (value: unknown): boolean => {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const record = value as Record<string, unknown>;
  if (
    record.custom !== undefined &&
    record.custom !== null &&
    !Array.isArray(record.custom)
  )
    return false;
  return (
    record.builtIn === undefined ||
    record.builtIn === null ||
    (typeof record.builtIn === "object" && !Array.isArray(record.builtIn))
  );
};

/**
 * The config a stored preference holds, and whether the payload could be read.
 * A missing value is a real empty config. An unreadable one is also read as
 * empty, so one corrupt row cannot take the settings screen down with it, but
 * `readable` is false: an empty config that came from a payload the reader could
 * not understand is not evidence that any profile was deleted, and neither the
 * sweep nor the writer may act on it.
 */
export const readLocalStyleProfilesConfig = (
  value: string | null | undefined,
): { config: LocalStyleProfilesConfig; readable: boolean } => {
  if (!value)
    return { config: emptyLocalStyleProfilesConfig(), readable: true };
  try {
    const parsed: unknown = JSON.parse(value);
    if (!hasStoredConfigShape(parsed))
      return { config: emptyLocalStyleProfilesConfig(), readable: false };
    const { config, complete } = normalizeLocalStyleProfilesConfig(parsed);
    return { config, readable: complete };
  } catch {
    return { config: emptyLocalStyleProfilesConfig(), readable: false };
  }
};

export const parseLocalStyleProfilesConfig = (
  value: string | null | undefined,
): LocalStyleProfilesConfig => readLocalStyleProfilesConfig(value).config;

/**
 * Parse the persisted config. Unknown built-in tone ids are dropped, a custom
 * profile whose base style does not exist is dropped, and duplicate ids keep
 * the first definition so a hand-edited JSON cannot make two tones share one
 * id.
 */
export const normalizeLocalStyleProfilesConfig = (
  value: unknown,
): { config: LocalStyleProfilesConfig; complete: boolean } => {
  const record =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};
  const builtIn = normalizeLocalStyleProfileOverridesByTone(record.builtIn);
  // A stored value can be hand-edited, so each half parses on its own. A bad
  // custom list must not discard the built-in overrides beside it, and the scan
  // is bounded so an oversized list cannot cost more than the limit it feeds.
  const stored = Array.isArray(record.custom) ? record.custom : [];
  const seen = new Set<string>();
  const custom: LocalStyleProfileDefinition[] = [];
  // A dropped entry makes the list incomplete. The sweep and the writer must
  // not read the absent profiles as deleted, or a reload clears their app
  // assignments and the next save erases them from storage.
  let complete = stored.length <= LOCAL_PROFILE_SCAN_LIMIT;
  for (const raw of stored.slice(0, LOCAL_PROFILE_SCAN_LIMIT)) {
    if (custom.length >= LOCAL_PROFILE_LIMIT) {
      complete = false;
      break;
    }
    const definition = localStyleProfileDefinitionSchema.safeParse(raw);
    if (!definition.success) {
      complete = false;
      continue;
    }
    // The schema falls back to an empty override record so one bad knob does
    // not drop the named profile. That fallback is still an unreadable entry,
    // and the sweep must not treat the profile as fully known.
    if (
      typeof raw === "object" &&
      raw !== null &&
      "overrides" in raw &&
      !localStyleProfileOverridesSchema.safeParse(
        (raw as { overrides: unknown }).overrides,
      ).success
    ) {
      complete = false;
    }
    if (seen.has(definition.data.id)) {
      complete = false;
      continue;
    }
    if (!hasBuiltInLocalProfile(definition.data.baseToneId)) {
      complete = false;
      continue;
    }
    seen.add(definition.data.id);
    custom.push(definition.data);
  }
  return { config: { builtIn, custom }, complete };
};

/**
 * The profile a tone resolves to. A synthesized local profile merges its
 * overrides over its chosen base style. A prompt-only tone has no local
 * profile, and null is the honest answer for it.
 */
export const resolveLocalStyleProfileForTone = (
  toneId: string | null,
  config: LocalStyleProfilesConfig,
  customProfileId?: string | null,
): LocalStyleProfile | null => {
  if (customProfileId) {
    const definition = config.custom.find(
      (candidate) => candidate.id === customProfileId,
    );
    if (!definition) return null;
    const base = resolveLocalStyleProfile(
      definition.baseToneId,
      config.builtIn,
    );
    if (!base) return null;
    return applyProfileOverrides(base, definition.overrides);
  }
  return resolveLocalStyleProfile(toneId, config.builtIn);
};

const fold = (label: string): string => label.trim().toLowerCase();

/**
 * Labels for the profile picker, one per custom name.
 *
 * A name that collides with a label already handed out takes the suffix the
 * caller formats, and a name that collides with that suffix keeps asking, so no
 * two options read the same. Comparison is trimmed and case folded, because a
 * person compares the labels they can see. `formatSuffix` must return a
 * different label for each attempt, which every numbered form does.
 */
export const uniqueProfileLabels = (
  reservedLabels: ReadonlyArray<string>,
  customNames: ReadonlyArray<string>,
  formatSuffix: (name: string, attempt: number) => string,
): string[] => {
  const used = new Set(reservedLabels.map(fold));
  return customNames.map((rawName) => {
    const name = rawName.trim();
    let attempt = 0;
    let label = name;
    while (used.has(fold(label))) {
      attempt += 1;
      label = formatSuffix(name, attempt);
    }
    used.add(fold(label));
    return label;
  });
};
