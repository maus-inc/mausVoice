export const MAX_TRANSCRIPT_CHARACTERS = 200_000;

export const MAX_SOCKET_BUFFERED_BYTES = 512 * 1_024;

export const MAX_SOCKET_MESSAGE_BYTES = 256 * 1_024;

export const maxAudioBufferSamples = (sampleRate: number): number =>
  sampleRate * 5;
