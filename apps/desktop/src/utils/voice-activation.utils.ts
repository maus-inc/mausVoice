import type { VoiceActivationSensitivity } from "@maus-inc/types";

import type { TranscriptionSessionResult } from "../types/transcription-session.types";
const MIN_VOICE_ACTIVATION_PHRASE_CHARS = 2;
const MAX_VOICE_ACTIVATION_PHRASE_CHARS = 64;

/**
 * Clamps a draft phrase to the shared limit in code points, so a supplementary
 * character counts once rather than as two UTF-16 units.
 */
export const clampVoiceActivationPhrase = (value: string): string =>
  [...value].slice(0, MAX_VOICE_ACTIVATION_PHRASE_CHARS).join("");

/**
 * Retained sample cap. Each clip is a short WAV on disk, so this bounds both
 * the descriptor list and the total audio the feature keeps. The newest clips
 * win when the cap is reached.
 */
export const MAX_VOICE_ACTIVATION_SAMPLES = 10;

/**
 * Splits a sample list into what to keep and what the cap pushes out. The
 * newest clips win, and the caller deletes the overflow files after the
 * preference write succeeds.
 */
export const capVoiceActivationSamples = (
  samples: VoiceActivationSample[],
): { keep: VoiceActivationSample[]; overflow: VoiceActivationSample[] } => {
  const keep = samples.slice(-MAX_VOICE_ACTIVATION_SAMPLES);
  return { keep, overflow: samples.slice(0, samples.length - keep.length) };
};

/**
 * Swaps one descriptor for a fresh clip, then applies the cap. The replaced
 * descriptor is removed before the cap runs, so replacing at the limit cannot
 * drop a clip the user did not choose to replace.
 */
export const replaceVoiceActivationSampleInList = (
  samples: VoiceActivationSample[],
  previousId: string,
  descriptor: VoiceActivationSample,
): {
  keep: VoiceActivationSample[];
  overflow: VoiceActivationSample[];
  replaced: boolean;
} => {
  if (!samples.some((sample) => sample.id === previousId)) {
    // The clip was deleted while its replacement was recording. Do not restore
    // the deleted clip, and do not evict an unrelated clip at the cap.
    return { keep: samples, overflow: [], replaced: false };
  }
  return {
    ...capVoiceActivationSamples([
      ...samples.filter((sample) => sample.id !== previousId),
      descriptor,
    ]),
    replaced: true,
  };
};

/**
 * Phrases used when none is stored, so the feature works on first run instead
 * of showing an enable switch that is disabled with no explanation. "Hey Maus"
 * is the product name, which a person is unlikely to say by accident.
 */
export const DEFAULT_VOICE_ACTIVATION_START_PHRASE = "Hey Maus";
export const DEFAULT_VOICE_ACTIVATION_STOP_PHRASE = "Stop listening";

/**
 * Voice activation preference defaults, shared by onboarding and the default
 * preferences so a change lands in one place.
 */
export const VOICE_ACTIVATION_DEFAULT_PREFERENCES = {
  voiceActivationEnabled: false,
  voiceActivationStartPhrase: null as string | null,
  voiceActivationStopPhrase: null as string | null,
  voiceActivationSensitivity: "balanced" as VoiceActivationSensitivity,
  voiceActivationVisualFeedback: true,
  voiceActivationAudibleFeedback: true,
  voiceActivationRetainSamples: true,
  voiceActivationSamples: "[]",
};

export const effectiveVoiceActivationStartPhrase = (
  value: string | null | undefined,
): string => value?.trim() || DEFAULT_VOICE_ACTIVATION_START_PHRASE;

export const effectiveVoiceActivationStopPhrase = (
  value: string | null | undefined,
): string => value?.trim() || DEFAULT_VOICE_ACTIVATION_STOP_PHRASE;

/** Unicode letters, marks and digits, the characters a phrase keeps. */
const WORD_CLASS = String.raw`\p{L}\p{M}\p{N}`;
/**
 * A word boundary: anything that is not a letter, mark, digit, apostrophe or
 * hyphen. Matching on this instead of `\W` keeps an accented letter adjacent to
 * a phrase from being read as a boundary, so a phrase is only stripped when it
 * is a whole word.
 */
const NON_WORD = `[^${WORD_CLASS}'-]`;
/**
 * A run of separators between two phrase words. Apostrophe and hyphen are
 * excluded because normalization keeps them inside a word, so a configured
 * "foo bar" must not strip the different phrase "foo-bar" or "foo'bar".
 */
const WORD_GAP = `[^${WORD_CLASS}'-]+`;
/**
 * Zero or more separators between two CJK characters or runs. Normalization
 * turns punctuation into spaces, so a phrase written "内容 停止" must still
 * trim a transcript that reads "内容，停止". Apostrophe and hyphen stay out for
 * the same reason as `WORD_GAP`.
 */
const CJK_GAP = `[^${WORD_CLASS}'-]*`;
/** CJK script characters, which separate words without using spaces. */
const CJK_CLASS = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
/**
 * A single CJK character. Trimming treats a CJK edge as a word boundary even
 * though CJK is a letter, because CJK does not use spaces, so an English phrase
 * glued to CJK is a whole-word match there. It is asserted with a lookaround
 * rather than consumed, so the CJK speech next to the phrase is kept.
 * `normalizePhrase` keeps CJK as word characters, so CJK phrases remain
 * configurable; only trimming treats the script edge as a boundary.
 */
const CJK_ONE = `[${CJK_CLASS}]`;

export type VoiceActivationPhraseError =
  | "empty-start"
  | "empty-stop"
  | "no-letters"
  | "same"
  | "overlap"
  | "too-short"
  | "too-long";

/**
 * Composes to NFC, lowercases, and replaces every punctuation run with one
 * space.
 *
 * The detector compares text, so "Hey, Maus!" and "hey maus" have to be the
 * same phrase, and a decomposed accent has to match its precomposed spelling.
 * Apostrophes and hyphens stay because they are part of words such as "don't"
 * and "start-stop".
 */
const APOSTROPHES = /[\u2018\u2019\u02BC\uFF07]/g;

export const normalizePhrase = (input: string): string =>
  input
    .normalize("NFC")
    .replace(APOSTROPHES, "'")
    .replace(/[^\p{L}\p{M}\p{N}'-]+/gu, " ")
    // `toLowerCase` expands a dotted capital İ into `i` plus U+0307, which no
    // longer matches a plain `i` in a transcript under the `iu` flags. Map it to
    // `i` first so a phrase that contains İ still matches.
    .replaceAll("\u0130", "i")
    .trim()
    .toLowerCase()
    // Native lowercases one character at a time, so every capital sigma becomes
    // U+03C3. JavaScript applies the final-sigma rule and yields U+03C2 at a
    // word end, which would let a pair the worker treats as identical pass
    // validation.
    .replaceAll("\u03C2", "\u03C3");

type PhraseProblem = "empty" | "too-short" | "too-long" | "no-letters";

/** The first problem with one normalized phrase, or null when it is usable. */
const phraseProblem = (normalized: string): PhraseProblem | null => {
  if (!normalized) return "empty";
  const length = [...normalized].length;
  if (length < MIN_VOICE_ACTIVATION_PHRASE_CHARS) return "too-short";
  if (length > MAX_VOICE_ACTIVATION_PHRASE_CHARS) return "too-long";
  if (!/[\p{L}\p{N}]/u.test(normalized)) return "no-letters";
  return null;
};

/**
 * Whether one phrase is usable on its own, ignoring the other phrase.
 *
 * The setup checklist marks each step done as its phrase becomes usable, and
 * the phrase inputs mark only the field that is wrong, so both read the same
 * rule the pair validation uses instead of re-deriving it.
 */
export const isVoiceActivationPhraseUsable = (value: string): boolean =>
  phraseProblem(normalizePhrase(value)) === null;

/** Returns the first problem with the pair, or null when it is usable. */
export const validateVoiceActivationPhrases = (
  start: string,
  stop: string,
): VoiceActivationPhraseError | null => {
  const normalizedStart = normalizePhrase(start);
  const normalizedStop = normalizePhrase(stop);
  const startProblem = phraseProblem(normalizedStart);
  if (startProblem) {
    return startProblem === "empty" ? "empty-start" : startProblem;
  }
  const stopProblem = phraseProblem(normalizedStop);
  if (stopProblem) {
    return stopProblem === "empty" ? "empty-stop" : stopProblem;
  }
  if (normalizedStart === normalizedStop) return "same";
  if (
    phraseDetected(normalizedStart, normalizedStop) ||
    phraseDetected(normalizedStop, normalizedStart)
  ) {
    return "overlap";
  }
  return null;
};

/** CJK code point ranges, mirroring `is_cjk` in `phrase.rs`. */
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x3040, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0x20000, 0x2fa1f],
];

const isCjkCode = (code: number): boolean =>
  CJK_RANGES.some(([low, high]) => code >= low && code <= high);

const isCjk = (character: string): boolean => {
  const code = character.codePointAt(0);
  return code !== undefined && isCjkCode(code);
};

/** The code point that ends just before `index`, pairing a surrogate pair. */
const codePointBefore = (text: string, index: number): number | undefined => {
  if (index <= 0) return undefined;
  const last = text.codePointAt(index - 1);
  // A lone low surrogate reads back as its own unit, so this pairs a real
  // surrogate pair and leaves every other character unchanged.
  if (last !== undefined && last >= 0xdc00 && last <= 0xdfff && index >= 2) {
    return text.codePointAt(index - 2);
  }
  return last;
};

const isWordEdge = (code: number | undefined): boolean =>
  code === undefined || code === 0x20 || isCjkCode(code);

const isLatinWordContinuation = (code: number): boolean => {
  const character = String.fromCodePoint(code);
  return (
    !isCjkCode(code) &&
    (/[\p{L}\p{N}]/u.test(character) || character === "'" || character === "-")
  );
};

/**
 * Whether the compact match starting at `from` sits on a valid word edge.
 * A Latin edge needs a boundary, so `你好go` does not match inside
 * `你好good`, while `你好go now` does because a space follows it.
 */
const compactCjkEdgesMatch = (
  textChars: string[],
  originalIndex: number[],
  from: number,
  phraseLength: number,
  startsCjk: boolean,
  endsCjk: boolean,
): boolean => {
  const begin = originalIndex[from];
  const end = originalIndex[from + phraseLength - 1] + 1;
  const before = begin > 0 ? textChars[begin - 1].codePointAt(0) : undefined;
  const after =
    end < textChars.length ? textChars[end].codePointAt(0) : undefined;
  return (
    (startsCjk || before === undefined || !isLatinWordContinuation(before)) &&
    (endsCjk || after === undefined || !isLatinWordContinuation(after))
  );
};

const compactMatchesAt = (
  compactChars: string[],
  phraseChars: string[],
  from: number,
): boolean => {
  for (let offset = 0; offset < phraseChars.length; offset += 1) {
    if (compactChars[from + offset] !== phraseChars[offset]) return false;
  }
  return true;
};

/**
 * Whitespace-free CJK match that mirrors `cjk_compact_spans` in `phrase.rs`.
 * A Latin edge still needs a word boundary, so `你好go` does not match inside
 * `你好good`, while `你好go now` does match because a space follows it.
 */
const cjkCompactDetected = (text: string, phrase: string): boolean => {
  const phraseChars = [...phrase].filter((character) => !/\s/u.test(character));
  if (phraseChars.length === 0) return false;
  const textChars = [...text];
  const compactChars: string[] = [];
  const originalIndex: number[] = [];
  textChars.forEach((character, index) => {
    if (/\s/u.test(character)) return;
    compactChars.push(character);
    originalIndex.push(index);
  });
  const startsCjk = isCjk(phraseChars[0]);
  const endsCjk = isCjk(phraseChars[phraseChars.length - 1]);
  for (
    let from = 0;
    from <= compactChars.length - phraseChars.length;
    from += 1
  ) {
    if (
      compactMatchesAt(compactChars, phraseChars, from) &&
      compactCjkEdgesMatch(
        textChars,
        originalIndex,
        from,
        phraseChars.length,
        startsCjk,
        endsCjk,
      )
    ) {
      return true;
    }
  }
  return false;
};

/**
 * True when `phrase` appears in `text` on a word edge. Mirrors `timed_spans`
 * and `phrase_detected` in `phrase.rs`: a space or a CJK character bounds the
 * match, so a Latin substring inside a Latin word is rejected while the same
 * word inside a CJK run is accepted, and a phrase containing CJK also matches
 * with whitespace removed, as `cjk_compact_span` does.
 */
const phraseDetected = (text: string, phrase: string): boolean => {
  if (!phrase) return false;
  let from = 0;
  while (from <= text.length - phrase.length) {
    const start = text.indexOf(phrase, from);
    if (start < 0) break;
    const end = start + phrase.length;
    if (
      isWordEdge(codePointBefore(text, start)) &&
      isWordEdge(text.codePointAt(end))
    ) {
      return true;
    }
    // Advance one code point, not the whole match, so an overlapping
    // occurrence after a rejected boundary still counts.
    const step = (text.codePointAt(start) ?? 0) > 0xffff ? 2 : 1;
    from = start + step;
  }
  if (![...phrase].some(isCjk)) return false;
  return cjkCompactDetected(text, phrase);
};

/** The CJK state of a phrase's own edges, which decides whether a boundary is
 *  required. `phrase.rs` matches a CJK edge against any neighbouring character,
 *  so the text fallback must not demand a word edge there. */
const phraseEdge = (
  phrase: string,
): { startsCjk: boolean; endsCjk: boolean } => {
  const characters = [...normalizePhrase(phrase)];
  const first = characters[0];
  const last = characters.at(-1);
  return {
    startsCjk: first !== undefined && isCjk(first),
    endsCjk: last !== undefined && isCjk(last),
  };
};

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

const phrasePattern = (phrase: string): string | null => {
  const normalized = normalizePhrase(phrase);
  if (!normalized) return null;
  const words = normalized.split(" ").filter(Boolean);
  // The native matcher falls back to a whitespace-free comparison
  // (`cjk_compact_span`) for any phrase containing CJK, so every character
  // boundary of such a phrase allows a separator, including a CJK character
  // beside a Latin one ("你好stop" must trim "你好 stop").
  const glued = [...normalized].some(isCjk);
  const separator = glued ? CJK_GAP : "";
  const encoded = words.map((word) =>
    [...word]
      .map((character, index) =>
        index === 0
          ? escapeRegExp(character)
          : separator + escapeRegExp(character),
      )
      .join(""),
  );
  let pattern = encoded[0] ?? "";
  for (let index = 1; index < encoded.length; index += 1) {
    pattern += (glued ? CJK_GAP : WORD_GAP) + encoded[index];
  }
  return pattern;
};

export type VoiceActivationTrim = {
  text: string;
  stopped: boolean;
};

/**
 * Removes a leading start phrase and a trailing stop phrase from a transcript.
 *
 * The phrases match on their normalised form but are removed from the original
 * text, so the remaining words keep their punctuation and casing. `stopped`
 * reports whether the stop phrase closed the utterance.
 */
const removeSpans = (text: string, spans: Array<[number, number]>): string => {
  if (spans.length === 0) return text;
  const merged: Array<[number, number]> = [];
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  let result = "";
  let cursor = 0;
  for (const [start, end] of merged) {
    result += text.slice(cursor, start);
    cursor = Math.max(cursor, end);
  }
  return result + text.slice(cursor);
};

const normalizeTranscriptText = (transcript: string): string =>
  transcript.normalize("NFC");

export const trimVoiceActivationPhrases = (
  transcript: string,
  startPhrase: string,
  stopPhrase: string,
): VoiceActivationTrim => {
  const text = normalizeTranscriptText(transcript);
  const matchText = text.replace(APOSTROPHES, "'").replaceAll("\u0130", "i");
  const spans: Array<[number, number]> = [];
  let stopped = false;
  const stopPattern = phrasePattern(stopPhrase);
  if (stopPattern) {
    // `phrase.rs` skips the boundary check on a CJK edge, so `你好draft停止`
    // matches `停止` there even though `t` is not a word edge. Requiring the
    // boundary only on a Latin edge keeps the two matchers in step and still
    // rejects a Latin phrase inside a Latin word.
    const stopEdge = phraseEdge(stopPhrase);
    const stopLeading = stopEdge.startsCjk
      ? `${NON_WORD}*`
      : `(?:^|${NON_WORD}+|(?<=${CJK_ONE}))`;
    const stopRegex = new RegExp(
      `${stopLeading}${stopPattern}${NON_WORD}*$`,
      "iu",
    );
    const match = stopRegex.exec(matchText);
    if (match) {
      spans.push([match.index, match.index + match[0].length]);
      stopped = true;
    }
  }
  const startPattern = phrasePattern(startPhrase);
  if (startPattern) {
    const startEdge = phraseEdge(startPhrase);
    const startTrailing = startEdge.endsCjk
      ? `${NON_WORD}*`
      : `(?:${NON_WORD}+|(?=${CJK_ONE})|$)`;
    const startRegex = new RegExp(
      `^${NON_WORD}*${startPattern}${startTrailing}`,
      "iu",
    );
    const match = startRegex.exec(matchText);
    if (match) {
      spans.push([match.index, match.index + match[0].length]);
    }
  }
  return { text: removeSpans(text, spans).trim(), stopped };
};

export type VoiceActivationPhrases = {
  startPhrase: string;
  stopPhrase: string;
};

export type VoiceActivationSampleKind = "start" | "stop";

export type VoiceActivationSample = {
  id: string;
  kind: VoiceActivationSampleKind;
  durationMs: number;
  createdAt: number;
  /** The phrase the clip was recorded for. Absent on clips saved before this field existed. */
  phrase?: string;
  /** Whether the clip was recognised as the phrase when it was recorded. */
  detected?: boolean;
  /** What the local model heard in the clip. */
  transcript?: string;
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isOptionalString = (value: unknown): boolean =>
  value === undefined || typeof value === "string";
const isOptionalBoolean = (value: unknown): boolean =>
  value === undefined || typeof value === "boolean";
const isSampleKind = (value: unknown): boolean =>
  value === "start" || value === "stop";

const isSample = (value: unknown): value is VoiceActivationSample => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    isSampleKind(candidate.kind) &&
    isFiniteNumber(candidate.durationMs) &&
    isFiniteNumber(candidate.createdAt) &&
    isOptionalString(candidate.phrase) &&
    isOptionalBoolean(candidate.detected) &&
    isOptionalString(candidate.transcript)
  );
};

/**
 * Whether a retained clip was recorded for the phrase now configured. Clips
 * saved before the phrase was stored carry no phrase and match anything, so an
 * upgrade does not mark existing recordings stale.
 */
export const sampleMatchesPhrase = (
  sample: VoiceActivationSample,
  phrase: string,
): boolean =>
  sample.phrase === undefined ||
  normalizePhrase(sample.phrase) === normalizePhrase(phrase);

/**
 * Reads the retained-sample descriptor list. A malformed row is treated as
 * empty rather than crashing settings: the audio files are separate, so a bad
 * descriptor can be discarded without losing the recordings.
 */
export const parseVoiceActivationSamples = (
  value: string | null | undefined,
): VoiceActivationSample[] => {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(isSample) : [];
  } catch {
    return [];
  }
};

export const serializeVoiceActivationSamples = (
  samples: VoiceActivationSample[],
): string => JSON.stringify(samples);

/**
 * Picks the phrase that the most recordings transcribed to. Ties keep the
 * earliest recording, so the order the user recorded in decides the result.
 */
export const derivePhraseFromTranscripts = (transcripts: string[]): string => {
  const counts = new Map<string, { text: string; count: number }>();
  for (const raw of transcripts) {
    const text = raw.trim();
    const key = normalizePhrase(text);
    if (!key) continue;
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { text, count: 1 });
  }
  let best: { text: string; count: number } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  return best?.text ?? "";
};

/**
 * Native reports a stop trim position as a sample index, and `u64::MAX` when a
 * rebuilt sink invalidated the deferred stop, which arrives above the safe
 * integer range. Only a known position means the capture dropped the phrase.
 */
export const stopBoundaryKnown = (sample: number | undefined): boolean =>
  typeof sample === "number" &&
  Number.isFinite(sample) &&
  sample < Number.MAX_SAFE_INTEGER;

/**
 * Whether native sealing actually removed the stop phrase.
 *
 * The worker accepting a boundary is not enough: a sink rebuilt before the seal
 * drops the boundary, so the capture keeps the phrase and only the text
 * fallback can remove it. The samples native reports as trimmed are the
 * confirmation that the tail left the audio.
 */
export const stopPhraseSealedNatively = (
  boundaryAccepted: boolean,
  trimmedSamples: number | undefined,
): boolean => boundaryAccepted && (trimmedSamples ?? 0) > 0;

// Trims the wake and stop phrases from a finished voice-activated take. A
// local transcript was sealed out of the audio before recognition, so its stop
// phrase is not stripped again; only a cloud or streaming transcript, which
// heard the phrase live, takes the text fallback. A stop the sink rebuild left
// untrimmed keeps its phrase in the local audio too, so the fallback applies
// there as well.
export const trimVoiceActivatedResult = (
  result: TranscriptionSessionResult | undefined,
  phrases: VoiceActivationPhrases | null,
  stopCommandAccepted: boolean,
  nativeTrimmedWake: boolean,
  nativeSealedStop: boolean,
): TranscriptionSessionResult | undefined => {
  const transcript = result?.rawTranscript;
  if (!transcript || !phrases) return result;
  // Native capture drops the wake phrase audio before any provider sees it, so
  // the transcript no longer contains the start phrase, and trimming it again
  // would cut a dictated repeat. The stop phrase is different: a local
  // transcription already sealed it out of the audio, but a cloud or streaming
  // provider received it live, so its text fallback applies only when the
  // transcript was not produced from the sealed local audio.
  const nativeSealed =
    nativeSealedStop && result?.metadata?.transcriptionMode === "local";
  const trimmed = trimVoiceActivationPhrases(
    transcript,
    nativeTrimmedWake ? "" : phrases.startPhrase,
    stopCommandAccepted && !nativeSealed ? phrases.stopPhrase : "",
  ).text;
  // The helper normalises and trims before matching, so compare against that
  // baseline. A whitespace or NFC-only difference is not a removed phrase.
  if (trimmed === normalizeTranscriptText(transcript).trim()) return result;
  // A trimmed take must not carry processed text that still contains the
  // phrases, or insertion would use it and the stop phrase would reach the
  // target application. Clearing it makes the strategy fall back to the trimmed
  // raw transcript.
  return { ...result, rawTranscript: trimmed, processedTranscript: null };
};

/**
 * The start cue a take may play. A cue is only meaningful for a voice take. A
 * voice start that the controller skipped leaves its cue set, so a manual start
 * reading it would lose its own chime when feedback is silent.
 */
export const voiceTakeStartCue = <T>(
  activated: boolean,
  cue: T | null,
): T | null => (activated ? cue : null);

export type ActivationCue = "start" | "stop";

/**
 * Whether a take start or stop should play its chime. The only suppression is
 * a voice cue with audible feedback off. A manual take carries a null cue, so a
 * cue a rejected wake left behind cannot mute its own chime.
 */
export const shouldPlayActivationCue = (
  cue: ActivationCue,
  currentCue: ActivationCue | null,
  audible: boolean | undefined,
): boolean => !(currentCue === cue && audible === false);
