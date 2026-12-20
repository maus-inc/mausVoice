import type { VoiceActivationSample } from "../utils/voice-activation.utils";

export type PendingVoiceSampleDelete = {
  sample: VoiceActivationSample;
  /** Position in the saved list, so Undo restores the original order. */
  index: number;
};

export type PendingVoiceSampleDeleteEntry = PendingVoiceSampleDelete & {
  timer: ReturnType<typeof setTimeout>;
};

/**
 * Removed voice activation clips whose audio is still recoverable. Kept
 * transient in the store so the descriptors, insertion positions and timers
 * have one owner and never outlive the window that scheduled them.
 */
export type VoiceSampleDeleteState = {
  pendingVoiceSampleDeletes: Record<string, PendingVoiceSampleDeleteEntry>;
};

export const INITIAL_VOICE_SAMPLE_DELETE_STATE: VoiceSampleDeleteState = {
  pendingVoiceSampleDeletes: {},
};
