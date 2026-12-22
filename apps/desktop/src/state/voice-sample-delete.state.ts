import type { VoiceActivationSample } from "../utils/voice-activation.utils";

export type PendingVoiceSampleDelete = {
  sample: VoiceActivationSample;
  /** Position in the saved list, so Undo restores the original order. */
  index: number;
};

/**
 * Removed voice activation clips whose audio is still recoverable. Kept
 * transient in the store so the descriptors and insertion positions have one
 * owner. The delete timers are not state and stay in the module that schedules
 * them.
 */
export type VoiceSampleDeleteState = {
  pendingVoiceSampleDeletes: Record<string, PendingVoiceSampleDelete>;
};

export const INITIAL_VOICE_SAMPLE_DELETE_STATE: VoiceSampleDeleteState = {
  pendingVoiceSampleDeletes: {},
};
