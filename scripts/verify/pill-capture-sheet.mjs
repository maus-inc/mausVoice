#!/usr/bin/env node
// Assembles the raw frames a painted test writes into a labelled contact sheet.
//
// The pill's deformation is paint-only, so the only evidence for it is the raster the
// draw pass produces. `pill::painted_deformation_tests` writes each frame to
// `PILL_CAPTURE_DIR` as tightly packed little-endian BGRA at
// `DICTATION_WINDOW_WIDTH` x `DICTATION_WINDOW_HEIGHT`. Nothing in this tree converted
// those to an image, so the published sheet was assembled by hand and could not be
// reproduced -- a reviewer had to take it on trust, and a later change to the renderer
// would have left it stale with no gate to notice.
//
// This is that missing step. It takes the frames and a small JSON manifest naming the
// frames to plate and what each one shows, and writes one PNG. The manifest is the part
// that carries judgement (which frame is "full press", what the caption says); the
// pixels and the layout are computed, so a re-record is a re-run rather than a redraw.

import { deflateSync } from "node:zlib";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The pill canvas the capture tests paint into. Must match the Rust constants. */
export const CAPTURE_WIDTH = 200;
export const CAPTURE_HEIGHT = 86;

/**
 * Read one raw BGRA frame.
 *
 * The file is trusted only about its length. A short read is a truncated write, and a
 * long one means the constants above no longer match the crate, so both are refused
 * rather than silently cropping a frame that would then plate as a wrong shape.
 */
export function readFrame(
  bytes,
  width = CAPTURE_WIDTH,
  height = CAPTURE_HEIGHT,
) {
  const expected = width * height * 4;
  if (bytes.length !== expected) {
    throw new Error(
      `frame is ${bytes.length} bytes, expected ${expected} for ${width}x${height} BGRA`,
    );
  }
  return { bytes, width, height };
}

/**
 * Composite a frame onto an opaque background and return RGBA rows.
 *
 * The capture is transparent where the pill paints nothing, and a PNG that keeps that
 * alpha plates as white-on-white in most viewers. The pill is also drawn as a light
 * border on a dark body, so a dark plate is what makes its silhouette readable -- the
 * same choice the published sheet made.
 */
/** RGBA of the sheet background: the composite default and the gutters share it. */
export const SHEET_BACKGROUND = [20, 20, 24, 255];

export function composite(frame, background = SHEET_BACKGROUND) {
  const { bytes, width, height } = frame;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(width * 4);
    for (let x = 0; x < width; x += 1) {
      // Two offsets: `at` reads the whole frame, `out` writes this row's buffer.
      // Using one for both wrote every pixel to the wrong place and left the sheet
      // blank, which is exactly the kind of bug the frame-length check cannot catch.
      const at = (y * width + x) * 4;
      const out = x * 4;
      // BGRA in memory, little-endian, which is how Cairo hands it back on x86.
      //
      // `CAIRO_FORMAT_ARGB32` stores colour *premultiplied* by alpha, so these channels
      // are already `colour * a`. The composite over an opaque plate is therefore
      // `dst = src + background * (1 - a)`: multiplying by `a` a second time darkened
      // every semi-transparent pixel. For the capsule's 235-alpha edge over the plate
      // (blue 203 stored, plate 24), the correct composite is 205 and the double-multiplied
      // value is 189. The fixture pins 205 in pill-capture-sheet.test.mjs.
      const b = bytes[at];
      const g = bytes[at + 1];
      const r = bytes[at + 2];
      const a = bytes[at + 3];
      const rest = 1 - a / 255;
      row[out] = Math.round(r + background[0] * rest);
      row[out + 1] = Math.round(g + background[1] * rest);
      row[out + 2] = Math.round(b + background[2] * rest);
      row[out + 3] = 255;
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Measure the shear the same way the Rust recorder asserts on it.
 *
 * The top and bottom quarters of the ink have horizontal centroids, and a lean moves
 * them apart while a symmetric squeeze leaves them coincident. This is computed from
 * the plated pixels rather than read from the test's own output, so the number on the
 * sheet is a measurement of the frame a reviewer is looking at and not a caption
 * repeated from a log.
 */
export function measureLean(
  frame,
  width = CAPTURE_WIDTH,
  height = CAPTURE_HEIGHT,
) {
  // Measured on the frame's own coverage, not on the composited plate: compositing
  // writes an opaque background, so every pixel would count as ink and the centroid of
  // any row would be the middle of the image no matter what the pill did. That read
  // 0.00 for every frame while the Rust recorder measured up to 1.56px on the same
  // pixels -- a measurement that agrees with itself and with nothing else.
  const { bytes } = frame;
  // One centroid per row that carries ink, in top-to-bottom order. The row *number*
  // is deliberately not kept: the measurement is about which quarter of the ink a
  // row belongs to, and `centres` already runs in that order, so a parallel array of
  // `y` values would be collected and never read. The count is what the band and the
  // "nothing painted" check need, so it is a number.
  const centres = [];
  let inkedRows = 0;
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    let count = 0;
    for (let x = 0; x < width; x += 1) {
      if (bytes[(y * width + x) * 4 + 3] > 4) {
        sum += x;
        count += 1;
      }
    }
    if (count > 0) {
      centres.push(sum / count);
      inkedRows += 1;
    }
  }
  if (inkedRows < 8) throw new Error("the frame has nothing painted on it");
  const band = Math.max(2, Math.floor(inkedRows / 4));
  const mean = (from, to) => {
    let total = 0;
    for (let index = from; index < to; index += 1) total += centres[index];
    return total / (to - from);
  };
  return mean(0, band) - mean(inkedRows - band, inkedRows);
}

/** Nearest-neighbour upscale, so a 200px pill is legible in a sheet. */
export function scale(rows, factor) {
  const out = [];
  for (const row of rows) {
    const wide = Buffer.alloc(row.length * factor);
    for (let x = 0; x < row.length / 4; x += 1) {
      for (let k = 0; k < factor; k += 1) {
        row.copy(wide, (x * factor + k) * 4, x * 4, x * 4 + 4);
      }
    }
    // One copy per output row. Pushing `wide` itself would put the same Buffer in two
    // slots, so a caller that edited one output row would silently edit the other --
    // nothing in this file writes to an output row, and that is exactly the kind of
    // guarantee that stops being true later.
    for (let k = 0; k < factor; k += 1) out.push(Buffer.from(wide));
  }
  return out;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(
    crc32(Buffer.concat([Buffer.from(type, "ascii"), data])) >>> 0,
    0,
  );
  return Buffer.concat([head, data, crc]);
}

/**
 * CRC-32 over the PNG's own polynomial, computed once at load.
 *
 * This was a lazily-filled module-level table. A mutable module variable that some
 * caller fills in on first use is a thing a reader has to trace to know what the next
 * call sees; the table is 256 entries over a fixture that never changes, so it costs
 * nothing to build it up front and keep it `const`.
 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/** CRC-32 of `buffer`, using the table above. */
function crc32(buffer) {
  let crc = -1;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC_TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return crc ^ -1;
}

/** Write RGBA rows as a PNG. No dependency: this is the whole encoder. */
export function encodePng(rows, width, height) {
  // One filter byte per scanline, then the pixels. The filter type is 0 ("none") on
  // every row, and `Buffer.alloc` has already zero-filled those bytes, so the loop
  // only copies pixels and never writes the filter byte itself.
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rows[y].copy(raw, y * (width * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Plate the requested frames into one sheet, one row per state.
 *
 * The layout is computed from the plate count rather than hand-placed, so a sheet with
 * a different number of states is one manifest edit and no geometry. Captions are
 * rendered as simple bitmap text: the point of the sheet is the silhouette, and pulling
 * in a font rasteriser to label it would make the evidence depend on a font being
 * installed on the machine that reproduces it.
 */
function layoutOptions(options = {}, count) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new Error("sheet options must be an object");
  }
  const factor = options.factor ?? 2;
  const pad = options.pad ?? 8;
  const labelHeight = options.labelHeight ?? 14;
  for (const [name, value, min, max] of [
    ["factor", factor, 1, 4],
    ["pad", pad, 0, 64],
    ["labelHeight", labelHeight, 7, 64],
  ]) {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name} must be an integer from ${min} to ${max}`);
    }
  }
  if (!Number.isInteger(count) || count < 1 || count > 32) {
    throw new Error("sheet must have 1 to 32 plates");
  }
  const width = CAPTURE_WIDTH * factor + pad * 2;
  const height = (CAPTURE_HEIGHT * factor + labelHeight + pad) * count + pad;
  if (width * height > 12_000_000) throw new Error("sheet is too large");
  return { factor, pad, labelHeight };
}

function labelFor(caption, detail, availableWidth) {
  if (
    (caption != null &&
      (typeof caption !== "string" || caption.length > 1024)) ||
    (detail != null && (typeof detail !== "string" || detail.length > 1024))
  ) {
    throw new Error("sheet labels must be strings of at most 1024 characters");
  }
  const maxChars = Math.floor((availableWidth + 1) / 6);
  const text = Array.from(String(caption ?? "").toUpperCase());
  const suffix = detail ? `  ${String(detail).toUpperCase()}` : "";
  const budget = maxChars - Array.from(suffix).length;
  if (budget < 3) throw new Error("sheet label cannot fit its measurement");
  const clipped =
    text.length > budget
      ? `${text.slice(0, budget - 3).join("")}...`
      : text.join("");
  return clipped + suffix;
}

export function sheet(plates, options = {}) {
  const { factor, pad, labelHeight } = layoutOptions(options, plates.length);
  const width = CAPTURE_WIDTH * factor + pad * 2;
  const rowHeight = CAPTURE_HEIGHT * factor + labelHeight + pad;
  const height = rowHeight * plates.length + pad;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    // The gutter takes the sheet background, not black: a transparent or black gutter
    // would not be the plate the sheet specifies.
    const row = Buffer.alloc(width * 4);
    for (let x = 0; x < width; x += 1) {
      for (let c = 0; c < 4; c += 1) row[x * 4 + c] = SHEET_BACKGROUND[c];
    }
    rows.push(row);
  }
  plates.forEach((plate, index) => {
    const top = pad + index * rowHeight;
    const line = labelFor(plate.caption, plate.detail, width - pad * 2);
    drawText(rows, pad, top, line, width);
    const body = scale(plate.rows, factor);
    for (let y = 0; y < body.length; y += 1) {
      body[y].copy(rows[top + labelHeight + y], pad * 4);
    }
  });
  return { rows, width, height };
}

/**
 * 5x7 bitmap glyphs, enough for the captions the manifests use.
 *
 * Uppercase only, digits, and the handful of marks that appear in a caption. A glyph
 * missing from the set is drawn as a hollow box so a typo is visible in the sheet
 * rather than silently dropped.
 */
const GLYPHS = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "11110", "10001", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "11110", "10000", "10000", "10000", "11111"],
  F: ["11111", "10000", "11110", "10000", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "11111", "10001", "10001", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "01010", "00100", "00100", "00100", "01010", "10001"],
  Y: ["10001", "01010", "00100", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  0: ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  1: ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  2: ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  3: ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  4: ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  5: ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  6: ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  7: ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  8: ["01110", "10001", "01110", "10001", "10001", "10001", "01110"],
  9: ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  ",": ["00000", "00000", "00000", "00000", "00100", "00100", "01000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00110", "00110"],
  ":": ["00000", "00110", "00110", "00000", "00110", "00110", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "(": ["00110", "01000", "10000", "10000", "10000", "01000", "00110"],
  ")": ["01100", "00010", "00001", "00001", "00001", "00010", "01100"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  "'": ["00100", "00100", "00000", "00000", "00000", "00000", "00000"],
};

// Drawn for any character the glyph table lacks, so a missing glyph is visible as a box
// rather than silently blank.
const UNKNOWN = ["11111", "10001", "10001", "10001", "10001", "10001", "11111"];

/**
 * Stamp one glyph's lit pixels into the sheet.
 *
 * Extracted from `drawText` because the two nested loops plus the two bounds checks
 * put that function at cognitive 16, which is over the project's threshold. The split
 * is along the natural seam: this walks a glyph, the caller walks the string.
 */
function drawGlyph(rows, glyph, x0, y0, width) {
  const ink = [235, 235, 240];
  glyph.forEach((line, gy) => {
    for (let gx = 0; gx < line.length; gx += 1) {
      if (line[gx] !== "1") continue;
      const x = x0 + gx;
      const y = y0 + gy;
      if (x >= width || y >= rows.length) continue;
      const at = x * 4;
      rows[y][at] = ink[0];
      rows[y][at + 1] = ink[1];
      rows[y][at + 2] = ink[2];
      rows[y][at + 3] = 255;
    }
  });
}

function drawText(rows, x0, y0, text, width) {
  let cursor = x0;
  for (const raw of String(text).toUpperCase()) {
    drawGlyph(rows, GLYPHS[raw] ?? UNKNOWN, cursor, y0, width);
    cursor += 6;
  }
}

/**
 * Build a sheet from a capture directory and a manifest.
 *
 * The manifest is `{ "frames": [{ "file": "012.bgra", "caption": "..." }] }`, in plate
 * order. Paths are relative to the capture directory.
 */
export function buildSheet(captureDir, manifest) {
  const frames = manifest?.frames;
  if (!Array.isArray(frames) || frames.length === 0)
    throw new Error("the manifest names no frames");
  layoutOptions(manifest?.options, frames.length);
  const root = realpathSync(captureDir);
  const plates = frames.map((entry) => {
    if (
      typeof entry?.file !== "string" ||
      !/^(?:lean|edge)?\d{3}\.bgra$/.test(entry.file)
    ) {
      throw new Error(
        "frame must use a recorder filename inside the capture directory",
      );
    }
    // Names are single components, and O_NOFOLLOW refuses a file symlink even
    // if it is swapped after validation. O_NONBLOCK keeps a FIFO with no writer
    // from blocking the open before the descriptor-based type check rejects it.
    // Check size before reading an untrusted file.
    if (constants.O_NOFOLLOW === undefined)
      throw new Error("frame reads require O_NOFOLLOW");
    const fd = openSync(
      resolve(root, entry.file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    let bytes;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size !== CAPTURE_WIDTH * CAPTURE_HEIGHT * 4) {
        throw new Error(
          "frame must be a regular BGRA file of the capture size",
        );
      }
      const buffer = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT * 4 + 1);
      let length = 0;
      while (length < buffer.length) {
        const count = readSync(
          fd,
          buffer,
          length,
          buffer.length - length,
          null,
        );
        if (count === 0) break;
        length += count;
      }
      bytes = buffer.subarray(0, length);
    } finally {
      closeSync(fd);
    }
    const frame = readFrame(bytes);
    const rows = composite(frame);
    // The lean goes on the sheet because the shape is subtle by design: the constant
    // is 9% of the short side, which is under 3px at full engagement and about 1px at a
    // normal drag. A caption that only says "leaning" invites a reviewer to conclude
    // the feature does nothing; the measured number is what makes the frame checkable.
    const lean = measureLean(frame);
    return {
      rows,
      caption: entry.caption ?? entry.file,
      detail: `LEAN ${lean >= 0 ? "+" : ""}${lean.toFixed(2)}PX`,
    };
  });
  return sheet(plates, manifest?.options);
}

// A manifest is operator input, but it is read the way frames are: a descriptor that
// must be a regular file, no symlink, no blocking FIFO, and a byte limit enforced
// while reading rather than after the whole file is in memory.
const MAX_MANIFEST_BYTES = 1024 * 1024;

function readBoundedText(path, limit) {
  if (constants.O_NOFOLLOW === undefined)
    throw new Error("manifest reads require O_NOFOLLOW");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("manifest must be a regular file");
    if (stat.size > limit) throw new Error(`manifest exceeds ${limit} bytes`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > limit) throw new Error(`manifest exceeds ${limit} bytes`);
    return buffer.subarray(0, length).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function main(argv) {
  const [captureDir, manifestPath, outPath] = argv;
  if (!captureDir || !manifestPath || !outPath) {
    process.stderr.write(
      "usage: pill-capture-sheet.mjs <capture-dir> <manifest.json> <out.png>\n" +
        "\n" +
        "  capture-dir    PILL_CAPTURE_DIR from a painted_deformation_tests run\n" +
        "  manifest.json  the frames to plate, in order, with their captions\n" +
        "  out.png        where to write the sheet\n",
    );
    process.exitCode = 2;
    return;
  }
  const manifest = JSON.parse(
    readBoundedText(manifestPath, MAX_MANIFEST_BYTES),
  );
  const { rows, width, height } = buildSheet(captureDir, manifest);
  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  writeFileSync(outPath, encodePng(rows, width, height));
  process.stdout.write(
    `wrote ${outPath}: ${manifest.frames.length} frames at ${width}x${height}\n`,
  );
}

// Guarded, because `process.argv[1]` is undefined when this module is imported from
// `node -e` or a test runner, and `resolve(undefined)` throws rather than returning a
// path that would simply not match.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main(process.argv.slice(2));
}
