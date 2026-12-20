/**
 * The shape of the offline writing engine.
 *
 * A profile is the unit a user selects and configures. The built-in styles map
 * to built-in profiles, and a user can override any option without writing a
 * prompt, because every option here is a switch over a deterministic rule the
 * engine already implements.
 */
export const LOCAL_PROFILE_NAME_MAX_LENGTH = 120;
/** Upper bound on stored profiles, so a hand-edited config cannot stall a load. */
export const LOCAL_PROFILE_LIMIT = 100;
/** How many stored entries the normalizer reads, so a bad list stays bounded. */
export const LOCAL_PROFILE_SCAN_LIMIT = LOCAL_PROFILE_LIMIT * 4;

export type LocalStyleFormat =
  "prose" | "email" | "chat" | "prompt" | "bullets" | "notes";

export type LocalStyleRegister = "neutral" | "formal" | "casual";

export type LocalStyleConcision = "off" | "light" | "strong";

export type LocalContractionPolicy = "keep" | "expand" | "contract";

export type LocalSpellingVariant = "keep" | "american" | "british";

export type LocalParagraphMode = "auto" | "single" | "sentence";

export type LocalListMarker = "bullet" | "numbered";

export type LocalCleanupOptions = {
  /** Spoken filler words and discourse markers. */
  fillers: boolean;
  /** Repeated words and false starts. */
  stutters: boolean;
  /** Spoken self-corrections such as "send it Monday, no wait Tuesday". */
  selfCorrections: boolean;
  /** Spoken punctuation, symbols, formatting commands and emoji names. */
  spokenPunctuation: boolean;
  /** Spoken numbers, dates, times, currency, percentages and units. */
  spokenForms: boolean;
};

export type LocalGrammarOptions = {
  /** Common spelling and typographical errors. */
  spelling: boolean;
  /** Subject-verb and related agreement. */
  agreement: boolean;
  /** Indefinite article agreement. */
  articles: boolean;
  /** Common word-confusion errors such as "more then". */
  wordConfusion: boolean;
  /** Sentence starts, standalone "i" and spacing around punctuation. */
  punctuation: boolean;
};

/** How much an edit may change. Conservative drops the less certain rules. */
export type LocalStyleStrictness = "conservative" | "balanced";

export type LocalStyleProfile = {
  format: LocalStyleFormat;
  register: LocalStyleRegister;
  cleanup: LocalCleanupOptions;
  grammar: LocalGrammarOptions;
  concision: LocalStyleConcision;
  strictness: LocalStyleStrictness;
  contractions: LocalContractionPolicy;
  spellingVariant: LocalSpellingVariant;
  paragraphs: LocalParagraphMode;
  listMarker: LocalListMarker;
  /** Group notes under headings. Only the notes format reads this. */
  headings: boolean;
};

/** A sparse override layered over a built-in profile. */
export type LocalStyleProfileOverrides = {
  format?: LocalStyleFormat;
  register?: LocalStyleRegister;
  cleanup?: Partial<LocalCleanupOptions>;
  grammar?: Partial<LocalGrammarOptions>;
  concision?: LocalStyleConcision;
  strictness?: LocalStyleStrictness;
  contractions?: LocalContractionPolicy;
  spellingVariant?: LocalSpellingVariant;
  paragraphs?: LocalParagraphMode;
  listMarker?: LocalListMarker;
  headings?: boolean;
};

export type LocalStyleProfileOverridesByTone = Record<
  string,
  LocalStyleProfileOverrides
>;

/**
 * A named profile the user created. It is local-only: it has no prompt and no
 * provider, and it is selected through the same style picker as a built-in
 * style because it is synthesized into the tone list.
 */
export type LocalStyleProfileDefinition = {
  id: string;
  name: string;
  /** The built-in style whose format and defaults it starts from. */
  baseToneId: string;
  overrides: LocalStyleProfileOverrides;
};

export type LocalStyleProfilesConfig = {
  /** Overrides for built-in styles, keyed by tone id. */
  builtIn: LocalStyleProfileOverridesByTone;
  /** User-created local profiles. */
  custom: LocalStyleProfileDefinition[];
};

/**
 * Local profiles are synthesized into the tone list so the existing style
 * picker can select them. The prefix keeps their ids from colliding with a
 * cloud tone id and lets the engine tell them apart.
 */
export const LOCAL_PROFILE_TONE_PREFIX = "local:";

export const localProfileToneId = (profileId: string): string =>
  `${LOCAL_PROFILE_TONE_PREFIX}${profileId}`;

export const parseLocalProfileToneId = (
  toneId: string | null | undefined,
): string | null => {
  if (!toneId?.startsWith(LOCAL_PROFILE_TONE_PREFIX)) return null;
  const id = toneId.slice(LOCAL_PROFILE_TONE_PREFIX.length);
  return id.length > 0 ? id : null;
};
