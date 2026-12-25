import type { StopRecordingResponse } from "../types/recording.types";

/**
 * The audio a whole-recording transcription can read, or null when the payload
 * carries none. Both session kinds that transcribe a finished take guard the
 * same three ways, so the check lives here instead of in each of them.
 */
export const readableRecording = (
  audio: StopRecordingResponse,
): { samples: number[] | Float32Array; rate: number } | null => {
  const samples = audio.samples ?? [];
  const rate = audio.sampleRate;
  if (rate == null || rate <= 0 || samples.length === 0) return null;
  return { samples, rate };
};
