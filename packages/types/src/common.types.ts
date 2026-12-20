import z from "zod";

export type Nullable<T> = T | null;

export type EmptyObject = Record<string, never>;

export type Replace<T, S, D> = {
  [K in keyof T]: T[K] extends S
    ? D
    : T[K] extends S | null
      ? D | null
      : T[K] extends S | undefined
        ? D | undefined
        : T[K] extends S | null | undefined
          ? D | null | undefined
          : T[K];
};

export type JsonResponse = {
  name: string;
  description?: string;
  schema: Record<string, unknown>;
};

export type TranscriptionMode = "local" | "api";

/**
 * Post-processing configured by the user. Persisted as a preference.
 *
 * "local" runs the on-device writing engine for every dictation and never
 * calls a provider. "api" uses the provider, with short prose dictations
 * optionally routed to the local transforms. "none" turns off provider
 * post-processing, and a style with built-in rules still applies them without
 * the saved profile overrides, so the transcript is not guaranteed verbatim.
 */
export type PostProcessingMode = "none" | "api" | "local";

/**
 * Post-processing actually performed on one transcription, which is recorded
 * on the row. It differs from the preference because "fast" is a deterministic
 * local transform with no LLM call, so it is never a selectable preference.
 */
export type PostProcessingRunMode = PostProcessingMode | "fast";

export type AgentMode = "none" | "api" | "openclaw";

export type DictationPillVisibility = "hidden" | "while_active" | "persistent";

/** Which modifier double-tap replays the pill's outline, or none. */
export type PillLocateGestureModifier = "none" | "alt" | "shift" | "control";

export type PillResetMonitorStrategy = "current" | "cursor";

/**
 * Loading indicator the native pill draws while a transcription runs:
 * - `verbatim`: the sweeping bar behind the stage text (the default).
 * - `circular`: the circular arc beside the stage text.
 * - `circular-only`: the circular arc alone.
 * - `text-only`: the stage text alone.
 * - `line-only`: the sweeping bar alone (labelled "Moving line" in the UI).
 */
export type PillLoadingIndicator =
  "verbatim" | "circular" | "circular-only" | "text-only" | "line-only";

export type PillPlacement = "top" | "bottom";

export type UpdateChannel = "stable" | "beta";

export const STYLING_MODES = ["app", "manual"] as const;
export type StylingMode = (typeof STYLING_MODES)[number];
export const StylingModeZod = z.enum(STYLING_MODES);
