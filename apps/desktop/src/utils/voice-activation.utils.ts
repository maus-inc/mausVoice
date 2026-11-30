import type { VoiceActivationSensitivity } from "@maus-inc/types";

export const MIN_VOICE_ACTIVATION_PHRASE_CHARS = 2;
export const MAX_VOICE_ACTIVATION_PHRASE_CHARS = 64;

export const DEFAULT_VOICE_ACTIVATION_START_PHRASE = "hey maus";
export const DEFAULT_VOICE_ACTIVATION_STOP_PHRASE = "stop listening";

export type VoiceActivationPhraseError =
  "empty-start" | "empty-stop" | "same" | "too-short" | "too-long";

/**
 * Lowercases and replaces every punctuation run with one space.
 *
 * The detector compares text, so "Hey, Maus!" and "hey maus" have to be the
 * same phrase. Apostrophes and hyphens stay because they are part of words such
 * as "don't" and "start-stop".
 */
export const normalizePhrase = (input: string): string =>
  input
    .replace(/[^\p{L}\p{N}'-]+/gu, " ")
    .trim()
    .toLowerCase();

/** Returns the first problem with the pair, or null when it is usable. */
export const validateVoiceActivationPhrases = (
  start: string,
  stop: string,
): VoiceActivationPhraseError | null => {
  const normalizedStart = normalizePhrase(start);
  const normalizedStop = normalizePhrase(stop);
  if (!normalizedStart) return "empty-start";
  if (!normalizedStop) return "empty-stop";
  const startLength = [...normalizedStart].length;
  const stopLength = [...normalizedStop].length;
  if (
    startLength < MIN_VOICE_ACTIVATION_PHRASE_CHARS ||
    stopLength < MIN_VOICE_ACTIVATION_PHRASE_CHARS
  ) {
    return "too-short";
  }
  if (
    startLength > MAX_VOICE_ACTIVATION_PHRASE_CHARS ||
    stopLength > MAX_VOICE_ACTIVATION_PHRASE_CHARS
  ) {
    return "too-long";
  }
  if (normalizedStart === normalizedStop) return "same";
  return null;
};

export const voiceActivationSensitivityLabel = (
  sensitivity: VoiceActivationSensitivity,
): string => {
  switch (sensitivity) {
    case "low":
      return "Low";
    case "high":
      return "High";
    default:
      return "Balanced";
  }
};

export type VoiceActivationSampleKind = "start" | "stop";

export type VoiceActivationSample = {
  id: string;
  kind: VoiceActivationSampleKind;
  durationMs: number;
  createdAt: number;
};

const isSample = (value: unknown): value is VoiceActivationSample => {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    (candidate.kind === "start" || candidate.kind === "stop") &&
    typeof candidate.durationMs === "number" &&
    Number.isFinite(candidate.durationMs) &&
    typeof candidate.createdAt === "number" &&
    Number.isFinite(candidate.createdAt)
  );
};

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

/** Minimum number of samples per phrase before a phrase can be used. */
export const MIN_VOICE_ACTIVATION_SAMPLES = 3;

export const hasEnoughVoiceActivationSamples = (
  samples: VoiceActivationSample[],
  kind: VoiceActivationSampleKind,
): boolean =>
  samples.filter((sample) => sample.kind === kind).length >=
  MIN_VOICE_ACTIVATION_SAMPLES;
