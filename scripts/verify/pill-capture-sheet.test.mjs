import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { readRegularFile } from "./lib/harness.mjs";

import {
  CAPTURE_HEIGHT,
  CAPTURE_WIDTH,
  buildSheet,
  composite,
  encodePng,
  measureLean,
  readFrame,
  scale,
  sheet,
} from "./pill-capture-sheet.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * A synthetic capture frame: a capsule 120 wide and 32 tall, centred, on a
 * transparent field. Enough to exercise the geometry without a GTK build, which is
 * what lets this run in CI where the pill cannot paint.
 */
function capsule({ lean = 0 } = {}) {
  const bytes = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT * 4);
  const w = 120;
  const h = 32;
  const x0 = 40;
  const y0 = 27;
  for (let y = 0; y < h; y += 1) {
    // The shear: a lean displaces the row by up to `lean` pixels across the height.
    const shift = Math.round((lean * (y - h / 2)) / (h / 2));
    for (let x = 0; x < w; x += 1) {
      // Rounded ends, so the top and bottom rows are shorter than the middle.
      const dx = Math.min(x, w - 1 - x);
      const dy = Math.min(y, h - 1 - y);
      const r = Math.min(h / 2, 8);
      if (dx < r && dy < r && (r - dx) ** 2 + (r - dy) ** 2 > r * r) continue;
      const at = ((y0 + y) * CAPTURE_WIDTH + (x0 + x + shift)) * 4;
      // Premultiplied, as Cairo's ARGB32 actually stores it, so the composite is
      // exercised against the bytes a real capture produces rather than straight
      // alpha. Memory order is B, G, R: blue 220*235/255 = 203, green and red
      // 200*235/255 = 184.
      bytes[at] = 203;
      bytes[at + 1] = 184;
      bytes[at + 2] = 184;
      bytes[at + 3] = 235;
    }
  }
  return bytes;
}

describe("reading a capture frame", () => {
  it("accepts a frame of exactly the canvas size", () => {
    const frame = readFrame(capsule());
    assert.equal(frame.width, CAPTURE_WIDTH);
    assert.equal(frame.height, CAPTURE_HEIGHT);
  });

  it("refuses a truncated frame instead of cropping it", () => {
    // A short write would otherwise plate as a frame with a missing band, which reads
    // as a silhouette that changed shape for no reason.
    assert.throws(
      () => readFrame(Buffer.alloc(CAPTURE_WIDTH * (CAPTURE_HEIGHT - 1) * 4)),
      /expected \d+ for \d+x\d+ BGRA/,
    );
  });

  it("refuses a frame that is too long, which means the constants drifted", () => {
    assert.throws(() =>
      readFrame(Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT * 4 + 4)),
    );
  });
});

describe("compositing", () => {
  it("replaces transparent pixels with the plate colour", () => {
    const rows = composite(readFrame(capsule()));
    assert.deepEqual([...rows[0].slice(0, 4)], [20, 20, 24, 255]);
  });

  it("converts BGRA to RGBA where the pill paints", () => {
    const rows = composite(readFrame(capsule()));
    // The capsule's middle row is y=27+15, near x=100. The alpha is 235 and the stored
    // colour is already premultiplied, so the plate shows through once:
    // R = 184 + 20*(1 - 235/255) = 186, B = 203 + 24*0.078 = 205 (plate blue is 24).
    // The old expectation of 204/186/186 read straight-alpha bytes and then multiplied
    // by alpha again, which is the double-multiply this test now guards against.
    assert.deepEqual(
      [...rows[27 + 15].slice(100 * 4, 100 * 4 + 3)],
      [186, 186, 205],
    );
  });

  it("writes every pixel exactly once", () => {
    // The original had one offset for both the read and the write, so every pixel went
    // to the wrong place and the sheet came out blank while passing every length check.
    const rows = composite(readFrame(capsule()));
    assert.equal(rows.length, CAPTURE_HEIGHT);
    for (const row of rows) assert.equal(row.length, CAPTURE_WIDTH * 4);
    // Every pixel of the plate is opaque, so the check is that the capsule's own
    // colour reached its own rows: a row outside it must keep the plate's blue.
    const inside = rows[27 + 15][100 * 4];
    const outside = rows[0][100 * 4];
    assert.notEqual(inside, outside, "the capsule did not survive compositing");
    assert.equal(outside, 20);
  });
});

describe("measuring the lean", () => {
  it("reads zero for a symmetric shape", () => {
    const lean = measureLean(readFrame(capsule()));
    assert.ok(Math.abs(lean) < 0.6, `a symmetric capsule measured ${lean}`);
  });

  it("reads a shear when the rows are displaced", () => {
    // This is the whole point of the sheet: a squeeze and a shear have the same
    // bounding box, so the box cannot be the measurement.
    const flat = measureLean(readFrame(capsule()));
    const sheared = measureLean(readFrame(capsule({ lean: 6 })));
    assert.ok(
      Math.abs(sheared - flat) > 2,
      `a 6px shear moved the reading by ${(sheared - flat).toFixed(2)}`,
    );
  });

  it("measures the frame, not the opaque plate it is composited onto", () => {
    // Reading the composited rows counts the background as ink, so every row's
    // centroid is the middle of the image and the answer is always zero.
    const frame = readFrame(capsule({ lean: 6 }));
    const fromPlate = (() => {
      const rows = composite(frame);
      const centres = [];
      for (let y = 27; y < 27 + 32; y += 1) {
        let sum = 0;
        let count = 0;
        for (let x = 0; x < CAPTURE_WIDTH; x += 1) {
          if (rows[y][x * 4 + 3] > 4) {
            sum += x;
            count += 1;
          }
        }
        centres.push(sum / count);
      }
      return centres[0] - centres[centres.length - 1];
    })();
    assert.ok(
      Math.abs(fromPlate) < 1,
      `the plate should be useless, it read ${fromPlate}`,
    );
    assert.ok(Math.abs(measureLean(frame)) > 2);
  });

  it("refuses a frame with nothing painted on it", () => {
    assert.throws(
      () =>
        measureLean(
          readFrame(Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT * 4)),
        ),
      /nothing painted/,
    );
  });
});

describe("scaling and encoding", () => {
  it("upscales by the whole factor in both directions", () => {
    const rows = composite(readFrame(capsule()));
    const big = scale(rows, 2);
    assert.equal(big.length, CAPTURE_HEIGHT * 2);
    assert.equal(big[0].length, CAPTURE_WIDTH * 2 * 4);
  });

  it("gives every output row its own buffer", () => {
    // A scale that pushed one buffer twice would still pass the length checks above,
    // because both slots would report the right length. The difference only shows when
    // a caller writes to one row, which the sheet does not do today -- so this asserts
    // the aliasing directly rather than waiting for a caller to depend on it.
    const big = scale(composite(readFrame(capsule())), 2);
    assert.notEqual(big[0], big[1], "two output rows share one buffer");
    big[0][0] = 251;
    assert.notEqual(big[1][0], 251, "writing one output row changed another");
  });

  it("writes a PNG with the width and height it was given", () => {
    const rows = composite(readFrame(capsule()));
    const png = encodePng(rows, CAPTURE_WIDTH, CAPTURE_HEIGHT);
    assert.deepEqual(
      [...png.slice(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    // IHDR follows the signature: 4-byte length, "IHDR", then width and height.
    assert.equal(png.readUInt32BE(16), CAPTURE_WIDTH);
    assert.equal(png.readUInt32BE(20), CAPTURE_HEIGHT);
    // Colour type 6 is RGBA; 2 would drop the alpha the plate depends on.
    assert.equal(png[25], 6);
  });
});

describe("assembling a sheet", () => {
  it("plates one row per frame with its caption", () => {
    const rows = composite(readFrame(capsule()));
    const built = sheet([
      { rows, caption: "REST", detail: "LEAN +0.00PX" },
      { rows, caption: "LEANING", detail: "LEAN -1.50PX" },
    ]);
    assert.equal(built.width, CAPTURE_WIDTH * 2 + 16);
    assert.ok(built.height > CAPTURE_HEIGHT * 2);
    for (const row of built.rows) assert.equal(row.length, built.width * 4);
  });

  it("fills the whole sheet, so no plate renders transparent", () => {
    const rows = composite(readFrame(capsule()));
    const built = sheet([{ rows, caption: "REST" }]);
    for (const row of built.rows) {
      for (let x = 0; x < built.width; x += 1)
        assert.equal(row[x * 4 + 3], 255);
    }
  });

  it("renders an unknown glyph rather than dropping it", () => {
    const rows = composite(readFrame(capsule()));
    const plain = sheet([{ rows, caption: "" }]);
    const odd = sheet([{ rows, caption: "\u0000" }]);
    // A dropped glyph would leave the two identical.
    assert.notDeepEqual(plain.rows[8], odd.rows[8]);
  });
});

describe("sheet input boundaries", () => {
  it("rejects invalid and excessive layouts before allocating", () => {
    const rows = composite(readFrame(capsule()));
    for (const options of [
      { factor: 0 },
      { factor: 1.5 },
      { factor: 1000 },
      { pad: -1 },
      { pad: 1.5 },
      { pad: 10000 },
      { labelHeight: 0 },
      { labelHeight: 6 },
      { labelHeight: 10000 },
    ]) {
      assert.throws(
        () => sheet([{ rows, caption: "test" }], options),
        /factor|pad|labelHeight/,
      );
    }
    assert.throws(
      () => sheet(Array(10000).fill({ rows, caption: "test" })),
      /plates|sheet/,
    );
  });

  it("reserves the measured lean when the caption exceeds the label width", () => {
    const rows = composite(readFrame(capsule()));
    const detail = "LEAN +1.23PX";
    const long = sheet([{ rows, caption: "A".repeat(200), detail }]);
    const shortened = sheet([
      { rows, caption: "A".repeat(49) + "...", detail },
    ]);
    assert.deepEqual(long.rows.slice(8, 15), shortened.rows.slice(8, 15));
    const noDetail = sheet([{ rows, caption: "A".repeat(200) }]);
    assert.notDeepEqual(long.rows.slice(8, 15), noDetail.rows.slice(8, 15));
  });

  it("refuses a read with no bound instead of allocating on NaN", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "pill-sheet-unbounded-"));
    try {
      const file = resolve(dir, "000.bgra");
      writeFileSync(file, capsule());
      assert.throws(
        () => readRegularFile({ path: file, what: "frame" }),
        /frame reads need an exact size or a limit/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses traversal, absolute names and symlinks before reading frames", () => {
    const parent = mkdtempSync(resolve(tmpdir(), "pill-sheet-path-"));
    const dir = resolve(parent, "capture");
    try {
      // Make an outside frame with exactly the expected length, so a byte-count
      // check alone would accept the disclosure.
      const outside = resolve(parent, "outside.bgra");
      writeFileSync(outside, capsule());
      mkdirSync(dir);
      symlinkSync(outside, resolve(dir, "000.bgra"));
      for (const file of [
        "../outside.bgra",
        outside,
        "nested/000.bgra",
        "000.bgra",
      ]) {
        assert.throws(
          () => buildSheet(dir, { frames: [{ file }] }),
          /frame|symlink|ELOOP/i,
        );
      }
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("the published sheet", () => {
  it("keeps lean captures in their own cleaned namespace", () => {
    const source = readFileSync(
      resolve(repoRoot, "packages/rust_gtk_pill/src/pill.rs"),
      "utf8",
    );
    const start = source.indexOf("fn record_the_lean_on_owner()");
    const end = source.indexOf("thread_local!", start);
    assert.ok(start >= 0 && end > start, "lean recorder must be identifiable");
    const recorder = source.slice(start, end);
    assert.match(
      recorder,
      /clear_capture_frames\(std::path::Path::new\(&dir\), "lean"\)/,
    );
    assert.match(recorder, /dump\(state, &format!\("lean\{frame:03\}"\)\)/);
    assert.doesNotMatch(recorder, /format!\("\{frame:03\}"\)/);
  });

  it("plates the frames the manifest names, in manifest order", () => {
    // The manifest is the record of which frame is which state. If a re-record shifts
    // the frame numbers, the captions become wrong without anything failing -- a sheet
    // that says "FULL LEAN" over a rest frame is worse than no sheet, because it is
    // evidence that contradicts itself.
    const manifest = JSON.parse(
      readFileSync(
        resolve(repoRoot, "docs/visual-verification/pill-sheets/lean.json"),
        "utf8",
      ),
    );
    const numbered = manifest.frames.map((frame) =>
      Number(frame.file.slice(4, 7)),
    );
    for (let index = 1; index < numbered.length; index += 1) {
      assert.ok(
        numbered[index] > numbered[index - 1],
        `plates must run in recording order: ${numbered.join(", ")}`,
      );
    }
    // The first plate is the rest state, so a sheet that opens on a deformed pill is
    // missing the baseline the rest of the frames are read against.
    assert.equal(numbered[0], 0, "the sheet must open on the rest frame");
  });

  it("labels the recorder's asserted approach, hold, and departure frames", () => {
    // record_the_lean asserts the contact requested at these exact frame indices.
    // This checks the manifest's labels, not native window-manager behavior.
    const manifest = JSON.parse(
      readFileSync(
        resolve(repoRoot, "docs/visual-verification/pill-sheets/lean.json"),
        "utf8",
      ),
    );
    assert.deepEqual(
      manifest.frames.map(({ file, caption }) => [file, caption]),
      [
        ["lean000.bgra", "REST, NO CONTACT"],
        ["lean009.bgra", "FIRST TOUCH, LEAN GROWING"],
        ["lean014.bgra", "FULL PRESS TARGET, SPRING RISING"],
        ["lean019.bgra", "PRESSED WHILE TRAVELLING"],
        ["lean023.bgra", "HELD STILL, LEAN DECAYS, DENT HOLDS"],
        ["lean046.bgra", "PAST THE EDGE, MOVING AGAIN"],
        ["lean058.bgra", "STOPPED INSIDE, LEAN EASING OUT"],
      ],
    );
  });

  it("reads the recorder's frames off disk and labels each with its lean", () => {
    // The manifest is a path and a file name; nothing else in the suite exercises the
    // join between them. A typo there is the difference between a sheet of the real
    // timeline and one that plates the wrong frame, and it cannot be caught by
    // importing a frame directly the way the tests above do.
    const dir = mkdtempSync(resolve(tmpdir(), "pill-sheet-"));
    try {
      writeFileSync(resolve(dir, "000.bgra"), capsule());
      writeFileSync(resolve(dir, "007.bgra"), capsule({ lean: 6 }));

      const built = buildSheet(dir, {
        frames: [
          { file: "000.bgra", caption: "REST" },
          { file: "007.bgra", caption: "DRAGGING" },
        ],
      });

      // Compare labels against independently assembled expected plates: merely
      // checking dimensions cannot detect a lost measurement in buildSheet.
      const expected = sheet([
        {
          rows: composite(readFrame(capsule())),
          caption: "REST",
          detail: `LEAN +${measureLean(readFrame(capsule())).toFixed(2)}PX`,
        },
        {
          rows: composite(readFrame(capsule({ lean: 6 }))),
          caption: "DRAGGING",
          detail: `LEAN ${measureLean(readFrame(capsule({ lean: 6 }))).toFixed(2)}PX`,
        },
      ]);
      const secondTop = 8 + (CAPTURE_HEIGHT * 2 + 14 + 8);
      assert.deepEqual(built.rows.slice(8, 15), expected.rows.slice(8, 15));
      assert.deepEqual(
        built.rows.slice(secondTop, secondTop + 7),
        expected.rows.slice(secondTop, secondTop + 7),
      );
      assert.notDeepEqual(
        built.rows.slice(8, 15),
        built.rows.slice(secondTop, secondTop + 7),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names frames that exist in the capture manifest", () => {
    const manifest = JSON.parse(
      readFileSync(
        resolve(repoRoot, "docs/visual-verification/pill-sheets/lean.json"),
        "utf8",
      ),
    );
    assert.ok(
      manifest.frames.length >= 4,
      "the sheet needs enough states to read",
    );
    for (const frame of manifest.frames) {
      assert.match(
        frame.file,
        /^lean\d{3}\.bgra$/,
        "frames are named by the recorder",
      );
      assert.ok(frame.caption?.length > 0, "every plate needs a caption");
    }
  });
});
