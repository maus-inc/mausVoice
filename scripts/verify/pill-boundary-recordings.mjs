#!/usr/bin/env node
// Turns the pill's recorded paint frames into the two clips the pull request
// shows, and writes them beside the deformation sheet.
//
// The frames come from the GTK pill's own paint pass, not from a recreation:
//
//   PILL_CAPTURE_DIR=$PWD/target/deform cargo test --locked \
//     --manifest-path packages/rust_gtk_pill/Cargo.toml record_the_deformation
//   PILL_CAPTURE_DIR=$PWD/target/edge cargo test --locked \
//     --manifest-path packages/rust_gtk_pill/Cargo.toml record_the_screen_edge_press
//   node scripts/verify/pill-boundary-recordings.mjs
//
// A frame is tightly packed little-endian BGRA at the pill canvas size, with a
// transparent background. It is plate over the page's own paper colour so the
// clip reads as the pill floating on a surface rather than on black.
//
// GIF, not MP4: the two files this replaces were GIFs, ffmpeg is not part of
// this repository's toolchain, and a reviewer can open a GIF without a player.

import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");

/** The pill canvas the capture tests paint into. Matches the Rust constants. */
export const CAPTURE_WIDTH = 200;
export const CAPTURE_HEIGHT = 86;

/** The page's cream, the surface the pill floats over in the product. */
const PAPER = [253, 251, 248];

/** Where the frames are written by the capture tests, and the clip each makes. */
const RECORDINGS = [
  {
    source: "target/deform",
    output: "docs/assets/pill-window-boundary-recording.gif",
    prefix: "",
    // One in every two frames: the capture runs at 60fps and the motion reads
    // better at 30 than at the double rate a GIF player is asked to trust.
    stride: 2,
  },
  {
    source: "target/edge",
    output: "docs/assets/pill-screen-edge-recording.gif",
    prefix: "edge",
    stride: 2,
  },
];

/** Frame files in recording order, ignoring anything the test did not write. */
const framesIn = (dir, prefix) =>
  readdirSync(dir)
    .filter((name) => /^\d+\.bgra$/.test(name.replace(prefix, "")))
    .sort();

/** One BGRA frame, flattened over the paper colour. */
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
      // BGRA on the way in.
      const source = buffer[i + (2 - channel)];
      rgb[p + channel] = Math.round(
        source * alpha + PAPER[channel] * (1 - alpha),
      );
    }
  }
  return rgb;
};

/** A GIF colour table: the paper, the ink ramp, and the chrome the pill draws. */
const PALETTE = (() => {
  const entries = [];
  // A grey ramp biased to the pill's own black, plus the paper.
  for (let i = 0; i < 255; i += 1) {
    const value = Math.round((i / 254) * 255);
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
  return Math.min(254, value);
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

/**
 * A 256-entry colour table, a global one, and the two loops the pill's motion
 * needs. Written by hand rather than through a library so a re-record is one
 * script and no additional dependency in the workspace.
 */
export const encodeGif = (frames, { delay = 3 } = {}) => {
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
  for (const frame of frames) {
    parts.push(
      // Packed 0x04 is disposal method 1, "do not dispose": each frame is a
      // full paint of the canvas, so leaving the previous frame in place is
      // what keeps consecutive frames from flashing the background through.
      Buffer.from([0x21, 0xf9, 4, 0x04, delay & 0xff, delay >> 8, 0, 0]),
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
    const names = framesIn(dir, recording.prefix);
    if (names.length === 0) {
      throw new Error(
        `no frames in ${recording.source}; run the capture test named in this file's header first`,
      );
    }
    const indices = [];
    names.forEach((name, position) => {
      if (position % recording.stride !== 0) return;
      indices.push(indexFrame(plate(readFileSync(join(dir, name)))));
    });
    const gif = encodeGif(indices);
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
