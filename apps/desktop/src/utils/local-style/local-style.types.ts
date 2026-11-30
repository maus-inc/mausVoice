/**
 * Types for the on-device writing engine.
 *
 * The engine is a layered pipeline over one text: protected-span detection,
 * sentence segmentation, rule evaluation, conflict resolution, and formatting.
 * Every correction is a structured edit with a source span and a rule id, so a
 * test can name one capability without asserting on the whole pipeline.
 */

export type LocalStyleFormat =
  "prose" | "email" | "chat" | "bullets" | "numbered" | "notes" | "prompt";

export type LocalStyleRegister =
  "casual" | "neutral" | "professional" | "formal";

export type LocalStyleConcision = "none" | "light" | "strong";

export type LocalStyleStrictness = "conservative" | "balanced";

export type LocalStyleContractions = "preserve" | "expand";

export type LocalStyleRegionalSpelling = "preserve" | "american" | "british";

export type LocalStyleParagraphs = "keep" | "split";

export type LocalStyleCleanup = {
  /** Fillers, stutters, repeated words and false starts. */
  speech: boolean;
  /** Spoken self-corrections such as "Tuesday, no wait, Thursday". */
  selfCorrections: boolean;
  /** Spoken punctuation, formatting commands and emoji descriptions. */
  spokenFormatting: boolean;
  /** Discourse markers such as "you know" and "I mean". */
  discourse: boolean;
  /** Context-aware grammar corrections. */
  grammar: boolean;
  /** Common misspellings and missing apostrophes. */
  spelling: boolean;
  /** Punctuation spacing and standalone pronoun casing. */
  punctuation: boolean;
  /** Concision and register rewrites. */
  style: boolean;
};

export type LocalStyleProfile = {
  id: string;
  name: string;
  description: string;
  isBuiltin: boolean;
  format: LocalStyleFormat;
  register: LocalStyleRegister;
  concision: LocalStyleConcision;
  strictness: LocalStyleStrictness;
  contractions: LocalStyleContractions;
  regionalSpelling: LocalStyleRegionalSpelling;
  paragraphs: LocalStyleParagraphs;
  cleanup: LocalStyleCleanup;
};

export type LocalStyleRuleCategory =
  "speech" | "language" | "style" | "normalization";

export type LocalStyleEdit = {
  ruleId: string;
  category: LocalStyleRuleCategory;
  /** UTF-16 offsets into the text this rule was evaluated against. */
  start: number;
  end: number;
  replacement: string;
  /** Higher wins when two edits claim the same span. */
  priority: number;
  /** 0 to 1. A conservative profile drops edits under its floor. */
  confidence: number;
};

export type LocalStyleEditRejection =
  "protected-span" | "overlap" | "no-op" | "out-of-range" | "low-confidence";

export type RejectedLocalStyleEdit = {
  edit: LocalStyleEdit;
  reason: LocalStyleEditRejection;
};

export type ProtectedSpanKind =
  | "url"
  | "email"
  | "path"
  | "code"
  | "identifier"
  | "quoted"
  | "number"
  | "acronym"
  | "dictionary";

export type ProtectedSpan = {
  kind: ProtectedSpanKind;
  start: number;
  end: number;
};

export type SentenceSpan = {
  start: number;
  end: number;
};

export type LocalStyleRuleContext = {
  text: string;
  profile: LocalStyleProfile;
  sentences: readonly SentenceSpan[];
  protectedSpans: readonly ProtectedSpan[];
};

export type LocalStyleRule = {
  id: string;
  category: LocalStyleRuleCategory;
  /** Runs only when the profile enables its category. */
  isEnabled: (profile: LocalStyleProfile) => boolean;
  find: (context: LocalStyleRuleContext) => LocalStyleEdit[];
};

export type LocalStyleReport = {
  profileId: string;
  applied: LocalStyleEdit[];
  rejected: RejectedLocalStyleEdit[];
  /** Named passes that ran outside the edit list, in order. */
  passes: string[];
  protectedSpanCount: number;
  /** True when formatting was dropped because it altered a protected span. */
  formattingSkipped: boolean;
  /** True when the edits removed every letter and digit, so raw text was kept. */
  didRemoveAllContent: boolean;
};

export type LocalStyleResult = {
  text: string;
  report: LocalStyleReport;
};

export type LocalStyleRequest = {
  text: string;
  /** The style workflow's tone id, used to pick the format and profile. */
  toneId: string | null;
  /** Overrides the tone mapping, for a profile chosen directly. */
  profile?: LocalStyleProfile;
  dictionaryTerms?: readonly string[];
};
