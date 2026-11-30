/**
 * Decides whether one dictation is styled by the local pipeline, sent to the
 * configured provider, or left alone.
 *
 * The two styling paths do not produce the same text. The local path is a set
 * of deterministic edits with no model, and the provider path is a model reading
 * the whole style prompt. For a short dictation the difference is small and the
 * latency difference is not: every provider request carries the full style
 * prompt and a reasoning-token floor, so a three-word dictation pays the same
 * fixed cost as a paragraph.
 *
 * Local mode is the user's explicit choice. It always runs the local pipeline
 * for a supported style and never calls a provider, whatever the dictation
 * length. When the local pipeline cannot honour the request (a custom prompt
 * style, or a non-English dictation) the route is `skip`, so the caller returns
 * the raw transcript instead of silently sending it to a provider.
 */
import { Nullable, PostProcessingMode } from "@maus-inc/types";
import {
  FAST_STYLE_PROSE_TONE_IDS,
  countFastStyleSentences,
} from "./fast-style.utils";
import { canApplyLocalStyle } from "./local-style";
import { isEnglishSanitizeLanguage } from "./sanitize-language.utils";
import { countWords } from "./string.utils";

const SHORT_DICTATION_MAX_SENTENCES = 2;
const SHORT_DICTATION_MAX_WORDS = 30;
export const SHORT_DICTATION_MAX_CHARS = 200;

export type PostProcessingRoute = "local" | "api" | "skip";

export type PostProcessingRouteReason =
  | "local-mode"
  | "local-non-english-dictation"
  | "local-tone-unsupported"
  | "local-short-dictation"
  | "api-routing-disabled"
  | "api-non-english-dictation"
  | "api-tone-has-no-local-prose-transform"
  | "api-dictation-not-short"
  | "post-processing-off";

export type PostProcessingRouteDecision = {
  route: PostProcessingRoute;
  reason: PostProcessingRouteReason;
};

/**
 * Whether the text is short enough for the deterministic local transforms.
 * An empty text is not short, it is absent: the caller has nothing to style.
 */
export const isShortDictation = (text: string): boolean => {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.length > SHORT_DICTATION_MAX_CHARS) return false;
  if (countWords(trimmed) > SHORT_DICTATION_MAX_WORDS) return false;
  return countFastStyleSentences(trimmed) <= SHORT_DICTATION_MAX_SENTENCES;
};

/**
 * Whether the local rules may run for this dictation language.
 *
 * The rules are English-only and some of them delete words: "um" is a filler in
 * English and a preposition in German, so a German dictation styled locally came
 * back as "Wir treffen uns am montag drei uhr". Every local path asks this one
 * question, so the provider-less fallback, the provider-failure fallback, the
 * short-input route and Local mode cannot disagree.
 */
export const isLocalStyleLanguage = (language: string): boolean =>
  isEnglishSanitizeLanguage(language);

const localModeRoute = (
  toneId: Nullable<string>,
  language: string,
): PostProcessingRouteDecision => {
  if (!isLocalStyleLanguage(language)) {
    return { route: "skip", reason: "local-non-english-dictation" };
  }
  if (!canApplyLocalStyle(toneId)) {
    return { route: "skip", reason: "local-tone-unsupported" };
  }
  return { route: "local", reason: "local-mode" };
};

export const resolvePostProcessingRoute = (args: {
  transcript: string;
  toneId: Nullable<string>;
  enabled: boolean;
  /** The dictation language as a code or a sentinel, never the transcript. */
  language: string;
  mode: PostProcessingMode;
}): PostProcessingRouteDecision => {
  if (args.mode === "none") {
    return { route: "skip", reason: "post-processing-off" };
  }
  if (args.mode === "local") {
    return localModeRoute(args.toneId, args.language);
  }
  if (!args.enabled) {
    return { route: "api", reason: "api-routing-disabled" };
  }
  if (!isLocalStyleLanguage(args.language)) {
    return { route: "api", reason: "api-non-english-dictation" };
  }
  if (!args.toneId || !FAST_STYLE_PROSE_TONE_IDS.has(args.toneId)) {
    return { route: "api", reason: "api-tone-has-no-local-prose-transform" };
  }
  if (!isShortDictation(args.transcript)) {
    return { route: "api", reason: "api-dictation-not-short" };
  }
  return { route: "local", reason: "local-short-dictation" };
};
