#!/usr/bin/env node
/**
 * Writes the static grain tile the sticky page-caption edge fades content
 * through: `apps/desktop/src/assets/header-edge-grain.png`.
 *
 *   pnpm --filter desktop run gen:header-edge-grain
 *
 * Why a generated tile instead of CSS noise
 * ----------------------------------------
 * The edge treatment needs texture fine enough to read as surface, not as a
 * pattern. Every CSS-only route is worse: an SVG `feTurbulence` filter is
 * re-rasterised and expensive, a canvas or per-frame generator is work on the
 * scroll path, and a gradient lattice reads as a visible weave. One small
 * tiled PNG is rasterised once by the engine and costs one textured quad.
 *
 * The tile carries both polarities, a white speckle and a black speckle at the
 * same low alpha, so a single asset serves both schemes: on the light silver
 * surface the dark speckles are the visible half, on the dark onyx surface the
 * light ones are. No second asset, no per-scheme branch, no recolouring.
 *
 * The output is committed, and `generate-header-edge-grain.test.mjs` re-runs
 * this generator and fails when the committed tile drifts from it, so the
 * values below are the only source of truth.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const OUTPUT = join(here, "..", "src", "assets", "header-edge-grain.png");

/** Tile edge in pixels. Small enough to be a cheap texture, large enough that
 * the repeat does not line up into a visible lattice at low alpha. */
export const GRAIN_SIZE = 64;
/** Peak alpha of one speckle, out of 255. Calibrated against the reference
 * capture: at this peak the rendered edge measures a luminance standard
 * deviation of about 1.5 levels, the same as the reference's fade region, which
 * reads as texture at 1:1 and disappears at reading distance. */
export const GRAIN_PEAK_ALPHA = 22;
/** Share of pixels that receive a speckle; the rest stay fully transparent.
 * Most speckles land below the peak because the alpha is squared-random, so
 * the field reads as grain rather than as dithering. */
const GRAIN_COVERAGE = 0.95;
const SEED = 0x9e3779b9;

/** mulberry32: a tiny deterministic PRNG, so the tile is reproducible. */
const random = (seed) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const crc32 = (buffer) => {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
};

const chunk = (type, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

const encodePng = (width, height, rgba) => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

/**
 * The tile's pixels: each covered pixel is one speckle, white or black, with a
 * squared-random alpha so most speckles are faint and a few carry the peak.
 */
export const buildGrainPixels = () => {
  const next = random(SEED);
  const rgba = Buffer.alloc(GRAIN_SIZE * GRAIN_SIZE * 4);
  for (let index = 0; index < GRAIN_SIZE * GRAIN_SIZE; index += 1) {
    if (next() > GRAIN_COVERAGE) {
      continue;
    }
    const ink = next() < 0.5 ? 0 : 255;
    const alpha = Math.round(next() ** 2 * GRAIN_PEAK_ALPHA);
    const offset = index * 4;
    rgba[offset] = ink;
    rgba[offset + 1] = ink;
    rgba[offset + 2] = ink;
    rgba[offset + 3] = alpha;
  }
  return rgba;
};

export const buildGrainPng = () =>
  encodePng(GRAIN_SIZE, GRAIN_SIZE, buildGrainPixels());

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const png = buildGrainPng();
  writeFileSync(OUTPUT, png);
  console.log(`wrote ${OUTPUT} (${png.length} bytes)`);
}
