import type { StopRecordingResponse } from "../types/transcription-session.types";

const HEADER_BYTES = 4;
/**
 * The trailer the Rust stop path appends only when the capture faulted:
 * `[duration_ms: u32 LE][expected_ms: u32 LE][flags: u32 LE][magic: u32 LE]`.
 *
 * Its presence cannot be inferred from the audio. A float32 stream is always a
 * multiple of four bytes, so twelve bytes of trailer look exactly like three
 * samples, and an earlier version of this decoder keyed off a single flag bit —
 * which is the low bit of the last sample's IEEE-754 mantissa, set for
 * essentially all real audio. That version reported a capture fault and dropped
 * three samples on about half of all healthy recordings.
 *
 * The magic is the discriminator because it is the one word that cannot plausibly
 * be part of a recording, so the trailer is only consumed when it matches.
 */
const TRAILER_BYTES = 16;
const CAPTURE_FAULT_BIT = 0b1;
/**
 * `CAPTURE_TRAILER_MAGIC` in `commands.rs`, byte for byte: the ASCII bytes
 * `C`, `A`, `P`, `T`.
 *
 * Grouped in pairs because a pair is one character of the word, which is the
 * unit that makes the number readable. A separator every four digits would
 * split the word down the middle and group for the sake of grouping.
 */
// prettier-ignore
const CAPTURE_TRAILER_MAGIC = 0x43_41_50_54;
/** `TRIM_TRAILER_MAGIC` in `commands.rs`: the ASCII bytes `T`, `R`, `I`, `M`. */
const TRIM_TRAILER_MAGIC = 0x54_52_49_4d;

/**
 * The top bit of the sample-rate header means the capture failed partway
 * through and the samples are what was recorded before it did. Native sets it
 * in `encode_recording_result`; the rate itself never reaches this bit.
 */
const CAPTURE_FAILED_FLAG = 0x80000000;
const SAMPLE_RATE_MASK = 0x7fffffff;

const readCaptureFailed = (value: unknown): boolean =>
  value === true ||
  (typeof value === "number" && (value & CAPTURE_FAILED_FLAG) !== 0);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

const EMPTY_RESULT = (): StopRecordingResponse => ({
  samples: new Float32Array(0),
  sampleRate: 0,
});

/**
 * Encode audio for a raw-body IPC command as `[sampleRate u32 LE][f32 LE...]`.
 *
 * Mirrors the Rust `encode_recorded_audio` framing that `stop_recording`
 * returns, so one wire format describes a recording in both directions. The
 * alternative — a JSON number array — costs roughly four times the bytes and
 * the full `JSON.stringify`/parse of every sample, which for long dictations
 * is hundreds of milliseconds on the save path.
 */
export const encodeRecordedAudio = (
  samples: number[] | Float32Array,
  sampleRate: number,
  captureFailed = false,
): Uint8Array => {
  const sampleCount = samples.length;
  const bytes = new Uint8Array(HEADER_BYTES + sampleCount * 4);
  const view = new DataView(bytes.buffer);
  view.setUint32(
    0,
    captureFailed ? (sampleRate | CAPTURE_FAILED_FLAG) >>> 0 : sampleRate,
    true,
  );
  if (IS_LITTLE_ENDIAN) {
    // Aligned: the f32 view writes the platform's little-endian layout
    // directly, which is the wire layout. `set` copies rather than aliases,
    // so the caller's samples stay untouched.
    new Float32Array(bytes.buffer, HEADER_BYTES, sampleCount).set(samples);
    return bytes;
  }
  for (let index = 0; index < sampleCount; index += 1) {
    view.setFloat32(HEADER_BYTES + index * 4, samples[index] ?? 0, true);
  }
  return bytes;
};

/**
 * Reads the 16-byte trailer a voice stop appends after the capture trailer:
 * `[trimmed_samples: u32 LE][0][0][magic]`. Returns the trimmed count and the
 * body length without the trailer, or null when the magic is absent.
 */
const readTrimTrailer = (
  view: DataView,
  byteLength: number,
): { trimmedSamples: number; byteLength: number } | null => {
  if (byteLength < HEADER_BYTES + TRAILER_BYTES) return null;
  if (view.getUint32(byteLength - 4, true) !== TRIM_TRAILER_MAGIC) return null;
  return {
    trimmedSamples: view.getUint32(byteLength - TRAILER_BYTES, true),
    byteLength: byteLength - TRAILER_BYTES,
  };
};

/**
 * The samples `store_transcription_audio` encodes, as a typed array.
 *
 * A `Float32Array` comes back as the same object, not a copy: the caller hands
 * over the reference it already holds and keeps ownership of it, and nothing
 * here mutates it. That is safe because `snapshotStopRecordingAudio` takes its
 * copy when the History queue accepts the job, so the buffer the encoder reads
 * is already private to that job. A plain number array is converted once here
 * rather than inside `encodeRecordedAudio`, where `set()` against boxed numbers
 * costs an element-by-element coercion instead of a block copy.
 *
 * The conversion used to run the other way, through `Array.from`, which boxed
 * every sample into a plain number array and then made the encoder coerce them
 * back one at a time. Measured on a 16 kHz mono recording, the snapshot step
 * cost 24 ms at 30 seconds, 45 ms at 60 seconds and 183 ms at five minutes,
 * against 1 ms, 2 ms and 10 ms with the typed array kept. That work ran on the
 * main thread that has to answer the next pill click, which is the difference a
 * user reads as the pill hesitating.
 */
export const toSampleBuffer = (
  samples: number[] | Float32Array | null | undefined,
): Float32Array => {
  if (samples instanceof Float32Array) return samples;
  return Float32Array.from(samples ?? []);
};

/**
 * The capture facts a faulted recording carries, if any.
 *
 * Returns `null` for every ordinary recording: the trailer is only read once its
 * flags word is recognised, so an untrailed body keeps every byte of audio.
 */
const readCaptureTrailer = (
  view: DataView,
  byteLength: number,
): { durationMs: number; expectedMs: number } | null => {
  if (byteLength < HEADER_BYTES + TRAILER_BYTES) {
    // Too short to hold a trailer plus its header: an untrusted tail word must
    // not cost a real recording any samples.
    return null;
  }
  if (view.getUint32(byteLength - 4, true) !== CAPTURE_TRAILER_MAGIC) {
    return null;
  }
  const flags = view.getUint32(byteLength - 8, true);
  if ((flags & CAPTURE_FAULT_BIT) === 0) {
    // A magic without the flag is not a trailer this build wrote. The audio is
    // kept and the fault is not reported, which is the safe direction.
    return null;
  }
  return {
    durationMs: view.getUint32(byteLength - TRAILER_BYTES, true),
    expectedMs: view.getUint32(byteLength - TRAILER_BYTES + 4, true),
  };
};

const captureFailedField = (value: unknown): Partial<StopRecordingResponse> =>
  readCaptureFailed(value) ? { captureFailed: true } : {};

const captureTrailerField = (
  trailer: ReturnType<typeof readCaptureTrailer>,
): Partial<StopRecordingResponse> =>
  trailer
    ? {
        captureFault: "fatal",
        capturedMs: trailer.durationMs,
        expectedMs: trailer.expectedMs,
      }
    : {};

const trimField = (
  trim: ReturnType<typeof readTrimTrailer>,
): Partial<StopRecordingResponse> =>
  trim ? { trimmedSamples: trim.trimmedSamples } : {};

const readSamples = (
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  count: number,
): Float32Array => {
  if (IS_LITTLE_ENDIAN && offset % 4 === 0) {
    return new Float32Array(bytes.buffer, offset, count);
  }
  const samples = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    samples[index] = view.getFloat32(HEADER_BYTES + index * 4, true);
  }
  return samples;
};

const decodeBinary = (bytes: Uint8Array): StopRecordingResponse => {
  if (bytes.byteLength < HEADER_BYTES) {
    return EMPTY_RESULT();
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header = view.getUint32(0, true);
  const sampleRate = header & SAMPLE_RATE_MASK;
  const trim = readTrimTrailer(view, bytes.byteLength);
  const captureLength = trim ? trim.byteLength : bytes.byteLength;
  const trailer = readCaptureTrailer(view, captureLength);
  const audioBytes = trailer ? captureLength - TRAILER_BYTES : captureLength;
  const sampleCount = Math.floor((audioBytes - HEADER_BYTES) / 4);
  const samplesOffset = bytes.byteOffset + HEADER_BYTES;
  return {
    samples: readSamples(bytes, view, samplesOffset, sampleCount),
    sampleRate,
    ...trimField(trim),
    ...captureTrailerField(trailer),
    ...captureFailedField(header),
  };
};

/**
 * Whether `value` can back a `Float32Array` without surprising the caller.
 *
 * A `Float32Array` or a plain array of finite numbers can. Any other buffer
 * view, such as a `DataView` or a `Uint8Array`, cannot: `ArrayBuffer.isView`
 * admitted them and `Float32Array.from` then read their bytes as samples,
 * which produced a recording of the wrong shape instead of an empty result.
 */
const isSampleArray = (value: unknown): value is Float32Array | number[] => {
  if (value instanceof Float32Array) return true;
  if (!Array.isArray(value)) return false;
  // An index walk rather than `every`: `every` skips the holes of a sparse
  // array, and `Float32Array.from` fills each hole with NaN, which reached the
  // recording as a silent sample.
  for (let index = 0; index < value.length; index += 1) {
    const sample = value[index];
    if (typeof sample !== "number" || !Number.isFinite(sample)) return false;
  }
  return true;
};

/**
 * Decode the `stop_recording` IPC body: `[sampleRate u32 LE][f32 LE...]`.
 *
 * Object payloads (browser preview runtime, test doubles) are accepted so every
 * caller shares one decoding path, but they are validated rather than cast. The
 * cast this replaces handed back whatever the object claimed to be, so a
 * payload shaped `{ samples: null }` came out of here as a
 * `StopRecordingResponse` whose `samples` was null, and the first
 * `outAudio.samples.length` then threw inside the caller's `try` -- which turned
 * a native stop that had already succeeded into "Failed to stop recording" and a
 * null audio result. A malformed body now decodes to empty, the same way an
 * unrecognised one always has.
 */
/**
 * Reads the finite number, or falls back to zero.
 *
 * `typeof === "number"` alone admits `NaN` and `Infinity`, and a non-finite
 * sample rate propagates into every duration the caller computes from it.
 */
const finiteOrZero = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/**
 * Decodes the `{ samples, sampleRate, ... }` object shape of the stop payload.
 *
 * The capture facts are carried across too. This exists so every caller shares
 * one decoding path, and returning only the audio meant the path that most needs
 * the fault -- the preview runtime and the test doubles -- was the one path
 * where a faulted capture reported nothing at all.
 */
const fatalFaultField = (value: unknown): Partial<StopRecordingResponse> =>
  value === "fatal" ? { captureFault: "fatal" } : {};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const capturedMsField = (value: unknown): Partial<StopRecordingResponse> =>
  isFiniteNumber(value) ? { capturedMs: value } : {};

const expectedMsField = (value: unknown): Partial<StopRecordingResponse> =>
  isFiniteNumber(value) ? { expectedMs: value } : {};

const trimmedSamplesField = (value: unknown): Partial<StopRecordingResponse> =>
  isFiniteNumber(value) && value > 0 ? { trimmedSamples: value } : {};

const decodeObjectPayload = (fields: {
  samples: unknown;
  sampleRate: unknown;
  captureFault?: unknown;
  capturedMs?: unknown;
  expectedMs?: unknown;
  captureFailed?: unknown;
  trimmedSamples?: unknown;
}): StopRecordingResponse => {
  const {
    samples,
    sampleRate,
    captureFault,
    capturedMs,
    expectedMs,
    captureFailed,
    trimmedSamples,
  } = fields;
  if (!isSampleArray(samples)) {
    return EMPTY_RESULT();
  }
  return {
    // Copied rather than aliased: a caller that writes into the decoded buffer
    // must not be able to reach back into the payload it came from.
    samples:
      samples instanceof Float32Array
        ? samples.slice()
        : Float32Array.from(samples),
    sampleRate: finiteOrZero(sampleRate),
    ...captureFailedField(captureFailed),
    // Only a fatal fault is reported; anything else is silence, which is what
    // an older caller already assumed.
    ...fatalFaultField(captureFault),
    ...capturedMsField(capturedMs),
    ...expectedMsField(expectedMs),
    ...trimmedSamplesField(trimmedSamples),
  };
};

export const decodeStopRecordingPayload = (
  payload: unknown,
): StopRecordingResponse => {
  if (payload instanceof ArrayBuffer) {
    return decodeBinary(new Uint8Array(payload));
  }
  if (ArrayBuffer.isView(payload)) {
    return decodeBinary(
      new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
    );
  }
  if (Array.isArray(payload)) {
    return decodeBinary(Uint8Array.from(payload as number[]));
  }
  if (payload && typeof payload === "object" && "samples" in payload) {
    return decodeObjectPayload(
      payload as Parameters<typeof decodeObjectPayload>[0],
    );
  }
  return EMPTY_RESULT();
};
