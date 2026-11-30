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

/** Post-processing configured by the user. Persisted as a preference. */
export type PostProcessingMode = "none" | "api";

/**
 * Post-processing actually performed on one transcription, which is recorded
 * on the row. It differs from the preference because "fast" is a deterministic
 * local transform with no LLM call, so it is never a selectable preference.
 */
export type PostProcessingRunMode = PostProcessingMode | "fast";

export type AgentMode = PostProcessingMode | "openclaw";

export type DictationPillVisibility = "hidden" | "while_active" | "persistent";

/** Which modifier double-tap replays the pill's outline, or none. */
export type PillLocateGestureModifier = "none" | "alt" | "shift" | "control";

export type PillResetMonitorStrategy = "current" | "cursor";

/**
 * Loading indicator the native pill draws: the sweeping bar, the circular arc
 * beside the stage text, or the circular arc alone.
 */
export type PillLoadingIndicator =
  | "verbatim"
  | "circular"
  | "circular-only"
  | "text-only"
  | "line-only";

export type PillPlacement = "top" | "bottom";

export type UpdateChannel = "stable" | "beta";

export const STYLING_MODES = ["app", "manual"] as const;
export type StylingMode = (typeof STYLING_MODES)[number];
export const StylingModeZod = z.enum(STYLING_MODES);
