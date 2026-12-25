const readChunkId = (buffer: Buffer, offset: number): string =>
  buffer.toString("latin1", offset, offset + 4);

/**
 * Decodes a 16-bit mono PCM WAV file into float samples.
 *
 * The payload offset is not 44. A file can carry chunks such as LIST between
 * fmt and data, and the fixture used by the transcription tests does, so the
 * chunks are walked and only the declared data payload is decoded.
 */
export function parseWavFile(buffer: Buffer): {
  samples: Float32Array;
  sampleRate: number;
} {
  if (buffer.length < 12 || readChunkId(buffer, 0) !== "RIFF") {
    throw new Error("Invalid WAV file: missing RIFF header");
  }
  if (readChunkId(buffer, 8) !== "WAVE") {
    throw new Error("Invalid WAV file: missing WAVE format");
  }

  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = readChunkId(buffer, offset);
    const chunkSize = buffer.readUInt32LE(offset + 4);

    if (chunkId === "fmt ") {
      channels = buffer.readUInt16LE(offset + 10);
      sampleRate = buffer.readUInt32LE(offset + 12);
      bitsPerSample = buffer.readUInt16LE(offset + 22);
    } else if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buffer.length - dataOffset);
    }

    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0) {
    throw new Error("Invalid WAV file: missing data chunk");
  }
  if (bitsPerSample !== 16) {
    throw new Error(`Unsupported bits per sample: ${bitsPerSample}`);
  }
  if (channels !== 1) {
    throw new Error(`Unsupported channel count: ${channels}`);
  }

  const sampleCount = Math.floor(dataSize / 2);
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = buffer.readInt16LE(dataOffset + i * 2) / 32768;
  }

  return { samples, sampleRate };
}
