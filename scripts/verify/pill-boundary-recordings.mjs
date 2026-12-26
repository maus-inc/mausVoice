#!/usr/bin/env node
// Turns the pill's recorded paint frames into the two clips the pull request
// shows, and writes them beside the deformation sheet.
//
// The frames come from the GTK pill's own paint pass, not from a recreation:
//
//   PILL_CAPTURE_DIR=$PWD/target/deform xvfb-run -a cargo test --locked \
//     --manifest-path packages/rust_gtk_pill/Cargo.toml record_the_deformation
//   PILL_CAPTURE_DIR=$PWD/target/edge xvfb-run -a cargo test --locked \
//     --manifest-path packages/rust_gtk_pill/Cargo.toml record_the_screen_edge_press
//   node scripts/verify/pill-boundary-recordings.mjs
//
// A frame is tightly packed little-endian BGRA at the pill canvas size, with a
// transparent background. It is plate over the page's own paper colour so the
// clip reads as the pill floating on a surface rather than on black.
//
// GIF, not MP4: the two files this replaces were GIFs, ffmpeg is not part of
// this repository's toolchain, and a reviewer can open a GIF without a player.

import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");

/** The pill canvas the capture tests paint into. Matches the Rust constants. */
export const CAPTURE_WIDTH = 200;
export const CAPTURE_HEIGHT = 86;

/** The page's cream, the surface the pill floats over in the product. */
export const PAPER = [253, 251, 248];

/** Where the frames are written by the capture tests, and the clip each makes. */
const RECORDINGS = [
  {
    source: "target/deform",
    output: "docs/assets/pill-window-boundary-recording.gif",
    prefix: "",
    frames: 96,
    // One in every two frames: the capture runs at 60fps and the motion reads
    // better at 30 than at the double rate a GIF player is asked to trust.
    stride: 2,
  },
  {
    source: "target/edge",
    output: "docs/assets/pill-screen-edge-recording.gif",
    prefix: "edge",
    frames: 82,
    stride: 2,
  },
];

/**
 * Read one captured frame with its type and size checked before any bytes are
 * taken. A FIFO or an oversized file under a frame name must not block the run or
 * load in full. O_NONBLOCK keeps a FIFO with no writer from blocking the open, and
 * the descriptor-based check then rejects it. The read is capped one byte past the
 * frame, so a file that grows after the check is still rejected by `plate`.
 */
export const readFrameFile = (file) => {
  const frameBytes = CAPTURE_WIDTH * CAPTURE_HEIGHT * 4;
  if (constants.O_NOFOLLOW === undefined)
    throw new Error("frame reads require O_NOFOLLOW");
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size !== frameBytes) {
      throw new Error(`${file} must be a regular file of ${frameBytes} bytes`);
    }
    const buffer = Buffer.alloc(frameBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
};

/** Require the complete, exact sequence produced by a fresh capture. */
export const framesIn = (dir, prefix, expected) => {
  const names = readdirSync(dir).filter((name) => {
    if (!name.startsWith(prefix)) return false;
    return /^\d+\.bgra$/.test(name.slice(prefix.length));
  });
  const wanted = Array.from(
    { length: expected },
    (_, index) => `${prefix}${String(index).padStart(3, "0")}.bgra`,
  );
  if (
    names.length !== wanted.length ||
    wanted.some((name) => !names.includes(name))
  ) {
    throw new Error(
      `incomplete or stale capture in ${dir}: expected ${expected} numbered frames`,
    );
  }
  return wanted;
};

/**
 * One BGRA frame, flattened over the paper colour.
 *
 * The capture comes from a cairo `ARgb32` surface, which stores colour
 * *premultiplied*: the stored channel is already `value * alpha`. Compositing it
 * over paper is therefore `stored + paper * (1 - alpha)`, one multiply. This
 * multiplied by alpha a second time, which left every partly transparent pixel
 * too dark -- invisible on the pill's solid body and at its edges, where
 * antialiasing is entirely made of those pixels.
 */
export const plate = (buffer) => {
  if (buffer.length !== CAPTURE_WIDTH * CAPTURE_HEIGHT * 4) {
    throw new Error(
      `frame is ${buffer.length} bytes, expected ${CAPTURE_WIDTH * CAPTURE_HEIGHT * 4}`,
    );
  }
  const rgb = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT * 3);
  for (let i = 0, p = 0; i < buffer.length; i += 4, p += 3) {
    const alpha = buffer[i + 3] / 255;
    for (let channel = 0; channel < 3; channel += 1) {
      // BGRA on the way in, and already multiplied by alpha on the way out.
      const stored = buffer[i + (2 - channel)];
      rgb[p + channel] = Math.min(
        255,
        Math.round(stored + PAPER[channel] * (1 - alpha)),
      );
    }
  }
  return rgb;
};

/**
 * A GIF colour table: the ink ramp the pill draws, then the paper.
 *
 * The paper has to be its own entry. It used to be appended as index 255 while
 * `nearest` clamped its result to 254, so nothing could ever select it: the
 * empty field behind the pill was painted with the ramp's lightest grey instead
 * of the colour the frame was flattened onto.
 */
const PAPER_INDEX = 255;
const PALETTE = (() => {
  const entries = [];
  // A grey ramp biased to the pill's own black, leaving the last slot for paper.
  for (let i = 0; i < PAPER_INDEX; i += 1) {
    const value = Math.round((i / (PAPER_INDEX - 1)) * 255);
    entries.push(value, value, value);
  }
  entries.push(...PAPER);
  return Buffer.from(entries);
})();

/** Nearest entry in the palette for one colour. */
const nearest = (rgb, offset) => {
  const value = Math.round(
    rgb[offset] * 0.2126 + rgb[offset + 1] * 0.7152 + rgb[offset + 2] * 0.0722,
  );
  // The paper is the lightest thing in a frame, and it is the one colour that
  // has to come out exact rather than nearest, so it is chosen by distance
  // before the ramp is consulted.
  const toPaper = Math.hypot(
    rgb[offset] - PAPER[0],
    rgb[offset + 1] - PAPER[1],
    rgb[offset + 2] - PAPER[2],
  );
  if (toPaper < 6) return PAPER_INDEX;
  return Math.min(PAPER_INDEX - 1, value);
};

/**
 * GIF's LZW, LSB-first, as the format defines it.
 *
 * Written out rather than pulled from a library: the image data of a GIF is not
 * a raw index stream, and a file that skips this decodes to a solid colour.
 */
export const lzwCompress = (indices, minCodeSize = 8) => {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const bytes = [];
  let bitBuffer = 0;
  let bitCount = 0;
  const emit = (code, codeSize) => {
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitBuffer & 0xff);
      bitBuffer >>= 8;
      bitCount -= 8;
    }
  };

  let codeSize = minCodeSize + 1;
  let next = endCode + 1;
  let dictionary = new Map();
  const resetDictionary = () => {
    dictionary = new Map();
    next = endCode + 1;
    codeSize = minCodeSize + 1;
  };

  emit(clearCode, codeSize);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i += 1) {
    const suffix = indices[i];
    const key = (prefix << 8) | suffix;
    const found = dictionary.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix, codeSize);
    if (next < 4096) {
      dictionary.set(key, next);
      next += 1;
      if (next > 1 << codeSize && codeSize < 12) codeSize += 1;
    } else {
      emit(clearCode, codeSize);
      resetDictionary();
    }
    prefix = suffix;
  }
  emit(prefix, codeSize);
  // Reading the last data code gives the decoder its final dictionary entry.
  // Unlike a loop iteration, there is no encoder insertion after this emit to
  // widen the following code. If that entry reaches the boundary, the end code
  // must nevertheless use the decoder's new width.
  if (next === 1 << codeSize && codeSize < 12) codeSize += 1;
  emit(endCode, codeSize);
  if (bitCount > 0) bytes.push(bitBuffer & 0xff);
  return Buffer.from(bytes);
};

/** One frame's image data, as the format's sub-blocks. */
const imageData = (indices) => {
  const out = [8];
  const data = lzwCompress(indices);
  for (let offset = 0; offset < data.length; offset += 255) {
    const chunk = data.subarray(offset, offset + 255);
    out.push(chunk.length, ...chunk);
  }
  out.push(0);
  return Buffer.from(out);
};

/** A code table plus the bit reader it is decoded against. */
const lzwTable = (clearCode, endCode, minCodeSize) => {
  const table = [];
  for (let index = 0; index < clearCode; index += 1) table.push([index]);
  table.push(null, null); // clear and end occupy their slots
  return {
    entries: table,
    // `next` is the code this decoder will hand out for its next entry, kept in
    // lockstep with the encoder's counter. Counting table entries instead put
    // the width increase one code early and desynchronised the whole stream.
    next: endCode + 1,
    codeSize: minCodeSize + 1,
  };
};

/** Pull `codeSize`-bit codes out of the packed stream, LSB first. */
const lzwReader = (data, state) => {
  let bitBuffer = 0;
  let bitCount = 0;
  let at = 0;
  return () => {
    while (bitCount < state.codeSize) {
      if (at >= data.length) return undefined;
      bitBuffer |= data[at] << bitCount;
      bitCount += 8;
      at += 1;
    }
    const code = bitBuffer & ((1 << state.codeSize) - 1);
    bitBuffer >>= state.codeSize;
    bitCount -= state.codeSize;
    return code;
  };
};

/**
 * Grow the table by one entry, and widen the code size when it has outgrown it.
 *
 * The spec's decoder builds codes as byte sequences rather than (prefix,
 * suffix) pairs, because the special case needs the whole previous entry.
 */
const lzwExtend = (state, previous, entry) => {
  state.entries.push([...previous, entry[0]]);
  state.next += 1;
  // One `=` differs from the encoder on purpose, and it is not a typo. The
  // decoder is always one entry behind: the encoder appends the entry for
  // the code it just emitted straight away, while the decoder cannot learn
  // that entry until its next code arrives. Comparing the two counters with
  // the same operator raised the width one code after the encoder already
  // had, and every code past 512 read off-centre. Verified against Pillow's
  // decoder: `>` here fails at the 9-to-10-bit boundary.
  if (state.next >= 1 << state.codeSize && state.codeSize < 12)
    state.codeSize += 1;
};

/**
 * The entry for one code: the table's own copy, or the one the encoder only
 * implied. A code past the table is the spec's special case: the previous
 * entry plus its first byte. Anything further is a desynchronised stream.
 */
const lzwEntry = (state, code, previous) => {
  if (code < state.entries.length && state.entries[code])
    return state.entries[code];
  if (code === state.entries.length && previous)
    return [...previous, previous[0]];
  throw new Error(`bad LZW code ${code} at table size ${state.entries.length}`);
};

/**
 * Decode `lzwCompress` output back to indices, following the GIF spec's decoder.
 *
 * The size assertion alone cannot see a code-width bug: a stream that keeps
 * emitting 9-bit codes after the table has outgrown 9 bits is shorter than raw
 * indices, so `data.length < pixels / 4` still passes while every image decoder
 * in the world reads garbage. This decoder is the independent oracle for that:
 * it reads the width the spec says the decoder will be using, so a mismatch
 * desynchronises the bit stream instead of silently agreeing with the encoder.
 */
export const lzwDecompress = (data, minCodeSize = 8, observe = () => {}) => {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const out = [];
  const initial = lzwTable(clearCode, endCode, minCodeSize);
  const state = { ...initial };
  const read = lzwReader(data, state);
  // A clear code resets the table and the code width, but never the bit
  // position: the stream keeps moving forward through the same bytes.
  const reset = () =>
    Object.assign(state, lzwTable(clearCode, endCode, minCodeSize));

  let previous = null;
  let sawEnd = false;
  for (;;) {
    const code = read();
    if (code === undefined) break;
    observe({ code, width: state.codeSize, next: state.next });
    if (code === endCode) {
      sawEnd = true;
      break;
    }
    if (code === clearCode) {
      reset();
      previous = null;
      continue;
    }
    const entry = lzwEntry(state, code, previous);
    out.push(...entry);
    if (previous && state.next < 4096) lzwExtend(state, previous, entry);
    previous = entry;
    // No counter-driven reset here. The encoder does not quietly recycle its
    // table at 4096; it puts a clear code on the wire and starts over from
    // the next index. Resetting on our own counter wiped the table one code
    // early and every following code was read against a table that no longer
    // existed.
  }
  // The encoder always terminates with the end code; a stream that stops early
  // is broken, not merely short.
  if (!sawEnd) throw new Error("LZW stream ended without the end code");
  return out;
};

/** Pack one frame's indices into GIF sub-blocks. */
const imageBlock = (indices) => {
  const header = Buffer.from([
    0x2c,
    0,
    0,
    0,
    0,
    CAPTURE_WIDTH & 0xff,
    CAPTURE_WIDTH >> 8,
    CAPTURE_HEIGHT & 0xff,
    CAPTURE_HEIGHT >> 8,
    0,
  ]);
  return Buffer.concat([header, imageData(indices)]);
};

/** Quantize cumulative source time, not each frame independently. */
export const captureDelays = (count, stride, fps = 60) =>
  Array.from(
    { length: count },
    (_, index) =>
      Math.round(((index + 1) * stride * 100) / fps) -
      Math.round((index * stride * 100) / fps),
  );

/**
 * A 256-entry colour table, a global one, and the two loops the pill's motion
 * needs. Written by hand rather than through a library so a re-record is one
 * script and no additional dependency in the workspace.
 */
export const encodeGif = (frames, { delay = 3, delays } = {}) => {
  const parts = [];
  parts.push(Buffer.from("GIF89a"));
  parts.push(
    Buffer.from([
      CAPTURE_WIDTH & 0xff,
      CAPTURE_WIDTH >> 8,
      CAPTURE_HEIGHT & 0xff,
      CAPTURE_HEIGHT >> 8,
      0xf7,
      0,
      0,
    ]),
  );
  parts.push(PALETTE);
  // Loop forever. The sub-block is: length 3, the loop count as two
  // little-endian bytes, then the zero-length block that terminates it.
  //
  // The fourth zero is the terminator, not a spare data byte. Dropping it looks
  // harmless because the next byte is the first frame's 0x21, but a decoder
  // then reads that 0x21 as another sub-block length and the frames disappear:
  // Pillow reports one frame from a two-frame file. This was wrong once in this
  // branch, in exactly that direction, so the test pins the byte.
  parts.push(
    Buffer.from([
      0x21,
      0xff,
      0x0b,
      ...Buffer.from("NETSCAPE2.0"),
      3,
      1,
      0,
      0,
      0,
    ]),
  );
  for (const [index, frame] of frames.entries()) {
    const frameDelay = delays?.[index] ?? delay;
    parts.push(
      // Packed 0x04 is disposal method 1, "do not dispose": each frame is a
      // full paint of the canvas, so leaving the previous frame in place is
      // what keeps consecutive frames from flashing the background through.
      Buffer.from([
        0x21,
        0xf9,
        4,
        0x04,
        frameDelay & 0xff,
        frameDelay >> 8,
        0,
        0,
      ]),
    );
    parts.push(imageBlock(frame));
  }
  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
};

/** Index one plated frame against the palette. */
const indexFrame = (buffer) => {
  const indices = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT);
  for (let i = 0, p = 0; p < indices.length; i += 3, p += 1) {
    indices[p] = nearest(buffer, i);
  }
  return indices;
};

const main = () => {
  let wrote = 0;
  for (const recording of RECORDINGS) {
    const dir = join(ROOT, recording.source);
    const names = framesIn(dir, recording.prefix, recording.frames);
    const indices = [];
    names.forEach((name, position) => {
      if (position % recording.stride !== 0) return;
      indices.push(indexFrame(plate(readFrameFile(join(dir, name)))));
    });
    // The capture runs at 60 fps and every `stride`-th frame is kept, so each
    // kept frame stands for `stride` source frames. A fixed delay meant a
    // decimated clip played at the wrong speed: sixty frames became a GIF that
    // ran its sixty-frame gesture in the time of twenty.
    const delays = captureDelays(indices.length, recording.stride);
    const gif = encodeGif(indices, { delays });
    const output = join(ROOT, recording.output);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, gif);
    console.log(
      `wrote ${recording.output}: ${indices.length} frames from ${names.length}`,
    );
    wrote += 1;
  }
  return wrote;
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    main();
  } catch (error) {
    console.error(`pill-boundary-recordings: ${error.message}`);
    process.exitCode = 1;
  }
}
