#!/usr/bin/env node
// Records the Appearance "Pill loading indicator" previews from the native pill,
// once per locale and style. Each preview plays the two stage labels a dictation
// shows while it loads, in the reader's own language, so the option a person picks
// shows the words they will see on their screen.
//
//   node scripts/verify/pill-loading-previews.mjs all        # scenarios, record, assets
//   node scripts/verify/pill-loading-previews.mjs scenarios
//   node scripts/verify/pill-loading-previews.mjs record     # needs `pill-harness.mjs setup` and `build`
//   node scripts/verify/pill-loading-previews.mjs assets     # matte and encode the recordings
//
// The pill is recorded with the same harness and binary the app ships. The
// recording's window is opaque, so the transparent corners are not in the capture.
// They are recovered from the pill's own shape: the non-black pixels across every
// frame give one bounding box, and the pill is a stadium (fully rounded ends) inside
// it, which is what the native pill draws.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const LOCALES_DIR = join(ROOT, "apps/desktop/src/i18n/locales");
const ASSETS_DIR = join(ROOT, "apps/desktop/src/assets/pill-loading");
const WORK_DIR = join(ROOT, ".qa-artifacts/pill-loading-previews");
const SCENARIO_DIR = join(WORK_DIR, "scenarios");
const HARNESS = join(ROOT, "scripts/verify/pill-harness.mjs");

const LOCALES = [
  "en",
  "es",
  "fr",
  "de",
  "pt",
  "pt-BR",
  "it",
  "zh-TW",
  "zh-CN",
  "ko",
];
const STYLES = [
  "verbatim",
  "circular",
  "circular-only",
  "text-only",
  "line-only",
];

// The loading stage labels the app sends to the pill, in order, from
// DictationSideEffects (`finalizing_audio` on stop) and the transcribing step.
// Their ids are the locale keys, so these are the strings the app shows.
const STAGE_KEYS = ["finalizing_audio", "transcribing"];

// Crop of the 640x400 capture that holds the pill, in capture coordinates.
const CROP = { x: 80, y: 290, w: 480, h: 110 };
const FPS = 30;
// The Appearance artwork is 2x the pill's logical size (240 by 64 for a 120 by 32 pill).
const SCALE = 2;
// A pixel counts as pill when any channel is at least this bright. The pill's
// body and the window are black; the outline and the text are not.
const PILL_THRESHOLD = 8;

const readMessages = (locale) =>
  JSON.parse(readFileSync(join(LOCALES_DIR, `${locale}.json`), "utf8"));

const scenarioFor = (locale, style) => {
  const messages = readMessages(locale);
  const [first, second] = STAGE_KEYS.map((key) => messages[key]);
  return {
    name: `pill-loading-preview-${locale}-${style}`,
    description: `Pill loading indicator preview, ${style}, ${locale}: the two loading stage labels, in that language.`,
    screen: { width: 640, height: 400 },
    focus: { width: 320, height: 200, scale: 2 },
    fps: FPS,
    tailMs: 0,
    steps: [
      {
        caption: first,
        label: "finalizing",
        send: [
          { type: "visibility", visibility: "persistent" },
          { type: "loading_indicator", style },
          { type: "stage_text", text: first },
          { type: "phase", phase: "loading" },
        ],
        holdMs: 1400,
      },
      {
        caption: second,
        label: "transcribing",
        send: [{ type: "stage_text", text: second }],
        holdMs: 1800,
      },
    ],
  };
};

const runName = (locale, style) => `${locale}-${style}`;

const writeScenarios = () => {
  rmSync(SCENARIO_DIR, { recursive: true, force: true });
  mkdirSync(SCENARIO_DIR, { recursive: true });
  for (const locale of LOCALES) {
    for (const style of STYLES) {
      writeFileSync(
        join(SCENARIO_DIR, `${runName(locale, style)}.json`),
        `${JSON.stringify(scenarioFor(locale, style), null, 2)}\n`,
      );
    }
  }
  console.log(`[previews] wrote ${LOCALES.length * STYLES.length} scenarios`);
};

const record = () => {
  // Recording reads the scenario files, so write them first. A clean checkout
  // then records without a separate `scenarios` step.
  writeScenarios();
  for (const locale of LOCALES) {
    for (const style of STYLES) {
      const name = runName(locale, style);
      const scenario = join(SCENARIO_DIR, `${name}.json`);
      const out = join(WORK_DIR, "runs", name);
      const result = spawnSync(
        "node",
        [HARNESS, "record", scenario, "--out", out],
        { cwd: ROOT, stdio: "inherit", timeout: 300_000 },
      );
      if (result.status !== 0) {
        throw new Error(`recording ${name} failed (exit ${result.status})`);
      }
    }
  }
};

// ----- matting -----

const ffmpegBin = process.env.FFMPEG ?? "ffmpeg";

const decodeCrop = (framesDir) => {
  const result = spawnSync(
    ffmpegBin,
    [
      "-v",
      "error",
      "-i",
      join(framesDir, "f%06d.png"),
      "-vf",
      `crop=${CROP.w}:${CROP.h}:${CROP.x}:${CROP.y}`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ],
    { maxBuffer: 1 << 30 },
  );
  if (result.status !== 0) {
    throw new Error(`ffmpeg decode failed: ${result.error ?? result.stderr}`);
  }
  const bytes = CROP.w * CROP.h * 3;
  const frames = [];
  for (let i = 0; i + bytes <= result.stdout.length; i += bytes) {
    frames.push(result.stdout.subarray(i, i + bytes));
  }
  return frames;
};

// One pass over a frame: how many of its pixels are pill, and their bounding box
// in crop coordinates (inclusive start, exclusive end). The box is null when the
// frame has no pill.
const measureFrame = (frame) => {
  let lit = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < CROP.h; y += 1) {
    for (let x = 0; x < CROP.w; x += 1) {
      const i = (y * CROP.w + x) * 3;
      if (Math.max(frame[i], frame[i + 1], frame[i + 2]) < PILL_THRESHOLD) {
        continue;
      }
      lit += 1;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return {
    lit,
    box: lit === 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 },
  };
};

// Keeps the frames from the pill being fully drawn to the frame before it leaves.
// The pill fades in over its first half second, with the outline before the stage
// text, and empties at the end. A frame counts as drawn when it carries at least
// 90% of the median pill coverage, which does not depend on the style having text.
const drawnFrames = (frames) => {
  const measured = frames.map(measureFrame);
  const litCounts = measured
    .map((m) => m.lit)
    .filter((lit) => lit > 0)
    .sort((a, b) => a - b);
  if (litCounts.length === 0) throw new Error("no pill pixels in any frame");
  const full = litCounts[Math.floor(litCounts.length / 2)] * 0.9;
  const first = measured.findIndex((m) => m.lit >= full);
  let last = measured.length - 1;
  while (last > first && measured[last].lit < full) last -= 1;
  return measured
    .slice(first, last + 1)
    .map((m, i) => ({ frame: frames[first + i], box: m.box }));
};

// The union of every drawn frame's box: the canvas all frames share.
const unionBox = (drawn) =>
  drawn.reduce(
    (union, { box }) => ({
      x0: Math.min(union.x0, box.x0),
      y0: Math.min(union.y0, box.y0),
      x1: Math.max(union.x1, box.x1),
      y1: Math.max(union.y1, box.y1),
    }),
    { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
  );

// Coverage of a stadium (fully rounded rectangle) at a pixel centre, 0 to 1.
// Its height is the box height, its ends are half-circles of that radius.
const stadiumCoverage = (box, px, py) => {
  const height = box.y1 - box.y0;
  const radius = height / 2;
  const left = box.x0 + radius;
  const right = box.x1 - radius;
  const centreY = box.y0 + radius;
  const qx = Math.min(Math.max(px, left), right);
  const distance = Math.hypot(px - qx, py - centreY) - radius;
  return Math.min(Math.max(0.5 - distance, 0), 1);
};

// RGBA frames on the canvas, each frame's pill matted to its own box. Pixels
// outside the pill's stadium are transparent.
const matte = (drawn, canvas) => {
  const width = canvas.x1 - canvas.x0;
  const height = canvas.y1 - canvas.y0;
  const frames = drawn.map(({ frame, box }) => {
    const rgba = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const sx = canvas.x0 + x;
        const sy = canvas.y0 + y;
        const alpha = stadiumCoverage(box, sx + 0.5, sy + 0.5);
        if (alpha <= 0) continue;
        const src = (sy * CROP.w + sx) * 3;
        const dst = (y * width + x) * 4;
        rgba[dst] = frame[src];
        rgba[dst + 1] = frame[src + 1];
        rgba[dst + 2] = frame[src + 2];
        rgba[dst + 3] = Math.round(alpha * 255);
      }
    }
    return rgba;
  });
  return { frames, width, height };
};

const encode = ({ frames, width, height }, outFile, { still = false }) => {
  const input = Buffer.concat(
    still ? [frames[Math.floor(frames.length * 0.75)]] : frames,
  );
  const args = [
    "-v",
    "error",
    "-y",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-s",
    `${width}x${height}`,
    "-r",
    String(FPS),
    "-i",
    "pipe:0",
    "-vf",
    `scale=iw*${SCALE}:ih*${SCALE}:flags=lanczos`,
  ];
  if (still) {
    args.push("-frames:v", "1", outFile);
  } else {
    args.push(
      "-c:v",
      "libwebp_anim",
      "-lossless",
      "0",
      "-q:v",
      "80",
      "-loop",
      "0",
      "-an",
      "-fps_mode",
      "passthrough",
      outFile,
    );
  }
  const result = spawnSync(ffmpegBin, args, { input, maxBuffer: 1 << 30 });
  if (result.status !== 0) {
    throw new Error(
      `encode ${outFile} failed: ${result.error ?? result.stderr}`,
    );
  }
};

// With a run name (`zh-CN-circular`), only that run is matted and the rest of the
// assets are left as they are. Without one, every asset is rebuilt.
// The frames are played back at the encoder's rate, so a capture that arrived
// at another rate plays too fast or too slow. A stall while another job runs
// does this: the frames bunch up and the clip runs at several times the speed.
// Such a run must be recorded again, not encoded.
const CAPTURE_FPS_RANGE = [25, 35];
const assertCaptureRate = (runDir, name) => {
  const { captureFps } = JSON.parse(
    readFileSync(join(runDir, "timeline.json"), "utf8"),
  );
  const [low, high] = CAPTURE_FPS_RANGE;
  if (!(captureFps >= low && captureFps <= high)) {
    throw new Error(
      `${name}: captured at ${captureFps} fps, expected ${low}-${high}; record it again`,
    );
  }
};

const assets = (only) => {
  const known = LOCALES.flatMap((locale) =>
    STYLES.map((style) => ({ locale, style, name: runName(locale, style) })),
  );
  if (only && !known.some((run) => run.name === only)) {
    throw new Error(
      `unknown run "${only}": expected one of ${known.map((run) => run.name).join(", ")}`,
    );
  }
  const selected = known.filter((run) => !only || run.name === only);
  // Check every selected run before anything is deleted or written, so a
  // rejected run cannot leave the asset folder with some locales missing.
  for (const { name } of selected)
    assertCaptureRate(join(WORK_DIR, "runs", name), name);
  if (!only) rmSync(ASSETS_DIR, { recursive: true, force: true });
  for (const { locale, style, name } of selected) {
    const dir = join(ASSETS_DIR, locale);
    mkdirSync(dir, { recursive: true });
    const runDir = join(WORK_DIR, "runs", name);
    const drawn = drawnFrames(decodeCrop(join(runDir, "frames-raw")));
    const matted = matte(drawn, unionBox(drawn));
    encode(matted, join(dir, `${style}.webp`), { still: false });
    encode(matted, join(dir, `${style}-still.png`), { still: true });
    console.log(
      `[previews] ${locale} ${style}: ${matted.frames.length} frames, ${matted.width}x${matted.height}`,
    );
  }
};

const command = process.argv[2] ?? "all";
if (command === "all") {
  writeScenarios();
  record();
  assets();
} else if (command === "scenarios") {
  writeScenarios();
} else if (command === "record") {
  record();
} else if (command === "assets") {
  assets(process.argv[3]);
} else {
  throw new Error(`unknown command: ${command}`);
}
