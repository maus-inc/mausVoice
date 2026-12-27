// Shared caps for streaming sessions. This module must not import anything:
// `repos/transcribe-audio.repo.ts` reads MAX_TRANSCRIPT_CHARACTERS from here,
// and a dependency on a session module would close a repos -> sessions ->
// actions -> repos cycle (scripts/ci/check-import-cycles).
export const MAX_TRANSCRIPT_CHARACTERS = 200_000;

export const MAX_SOCKET_BUFFERED_BYTES = 512 * 1_024;

export const MAX_SOCKET_MESSAGE_BYTES = 256 * 1_024;

export const maxAudioBufferSamples = (sampleRate: number): number =>
  sampleRate * 5;
