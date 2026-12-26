import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CAPTURE_HEIGHT,
  CAPTURE_WIDTH,
  captureDelays,
  encodeGif,
  framesIn,
  lzwCompress,
  lzwDecompress,
  PAPER,
  plate,
  readFrameFile,
} from "./pill-boundary-recordings.mjs";

/**
 * The clips in `docs/assets/` are evidence, so their encoder is tested rather
 * than trusted. The first version wrote raw indices where GIF wants LZW and
 * produced a file that decoded to a solid colour while its header still read
 * correctly, which is exactly the failure a size check cannot see.
 */
describe("pill boundary recordings", () => {
  it("writes the end code at the decoder width when the last data code grows it", () => {
    // Order-two de Bruijn sequence: every adjacent byte pair is unique.
    // At 8,445 bytes the last data code fills a decoder width boundary after
    // two clears; its end code lands exactly at the end of a byte.
    const a = Array(512).fill(0);
    const sequence = [];
    const generate = (t, period) => {
      if (t > 2) {
        if (2 % period === 0) {
          for (let j = 1; j <= period; j += 1) sequence.push(a[j]);
        }
        return;
      }
      a[t] = a[t - period];
      generate(t + 1, period);
      for (let j = a[t - period] + 1; j < 256; j += 1) {
        a[t] = j;
        generate(t + 1, t);
      }
    };
    generate(1, 1);
    for (const size of [8444, 8445, 8446]) {
      const input = Buffer.from(sequence.slice(0, size));
      assert.deepEqual(Buffer.from(lzwDecompress(lzwCompress(input))), input);
    }
  });

  it("compresses to LZW rather than writing raw indices", () => {
    // A constant frame is the worst case for a naive dictionary, and it is
    // deliberately *not* the case that grows the code size: one entry is added
    // per emitted code and this run emits 184 of them, so `next` ends at 442
    // and the width never leaves 9 bits. The growth and the dictionary reset
    // are exercised by the round-trip test below, which is written to reach
    // them; this test only has to prove the stream is compressed at all.
    const pixels = CAPTURE_WIDTH * CAPTURE_HEIGHT;
    const data = lzwCompress(Buffer.alloc(pixels, 7));
    assert.ok(data.length > 0);
    // Raw indices would be at least one byte per pixel. A constant frame
    // compresses far below that; anything at or above it means the stream was
    // not compressed at all.
    assert.ok(data.length < pixels / 4, `encoded ${data.length} for ${pixels}`);
  });

  it("distinguishes an early-clear literal stream from a filled dictionary", () => {
    // A legal stream that clears every two literals round-trips but never widens.
    // The observation must measure those actual wire codes, not infer a full
    // table from the uncompressed input's length.
    const codes = [256];
    for (let index = 0; index < 2000; index += 1) {
      codes.push(index % 251);
      if (index % 2 === 1) codes.push(256);
    }
    codes.push(257);
    const bytes = Buffer.alloc(Math.ceil((codes.length * 9) / 8));
    codes.forEach((code, index) => {
      for (let bit = 0; bit < 9; bit += 1) {
        if (code & (1 << bit))
          bytes[Math.floor((index * 9 + bit) / 8)] |=
            1 << ((index * 9 + bit) % 8);
      }
    });
    const stream = [];
    const decoded = lzwDecompress(bytes, 8, (item) => stream.push(item));
    assert.equal(decoded.length, 2000);
    assert.equal(Math.max(...stream.map(({ width }) => width)), 9);
    assert.equal(
      stream.filter(({ code, next }) => code === 256 && next >= 4095).length,
      0,
    );
  });

  it("round trips through the code-width growth the format requires", () => {
    // A constant frame never grows past the first table fill: one entry is
    // added per emitted code and the run ends long before 512. That is why the
    // size assertion above passes even when the width never changes. This
    // stream leaves the table no repeats to exploit, so it adds an entry per
    // pixel and crosses 512 entries (9 -> 10 bits) inside the first 300.
    const pixels = CAPTURE_WIDTH * CAPTURE_HEIGHT;
    const indices = Buffer.alloc(pixels);
    let seed = 1;
    for (let index = 0; index < pixels; index += 1) {
      // Park every 251st pixel on the previous index: without the occasional
      // repeat there is no `code === table.length` case at all, and the decoder
      // would never prove it handles the entry it learns on the last code.
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      indices[index] =
        index % 251 === 0 && index > 0 ? indices[index - 1] : seed % 251;
    }
    const encoded = lzwCompress(indices);
    const stream = [];
    const decoded = lzwDecompress(encoded, 8, (code) => stream.push(code));
    assert.equal(decoded.length, indices.length);
    assert.deepEqual(Buffer.from(decoded), indices);
    // The stream has to actually cross the 9-bit boundary, otherwise this test
    // is the size test again with more steps.
    assert.ok(
      encoded.length * 8 > pixels * 2,
      "stream stayed inside 9-bit codes",
    );
    // Inspect codes actually read from the encoded byte stream, not a second
    // simulation of what the encoder ought to have emitted.
    assert.equal(Math.max(...stream.map(({ width }) => width)), 12);
    const fullTableClears = stream.filter(
      ({ code, next }) => code === 256 && next >= 4095,
    );
    assert.equal(fullTableClears.length, 4);
  });

  it("rejects missing and stale numbered frames instead of mixing captures", () => {
    const dir = mkdtempSync(join(tmpdir(), "maus-recording-"));
    try {
      for (const name of [
        "000.bgra",
        "001.bgra",
        "edge000.bgra",
        "lean000.bgra",
      ]) {
        writeFileSync(join(dir, name), "");
      }
      assert.deepEqual(framesIn(dir, "", 2), ["000.bgra", "001.bgra"]);
      assert.throws(() => framesIn(dir, "", 3), /incomplete or stale/);
      writeFileSync(join(dir, "002.bgra"), "old");
      assert.throws(() => framesIn(dir, "", 2), /incomplete or stale/);
      assert.deepEqual(framesIn(dir, "edge", 1), ["edge000.bgra"]);
      assert.deepEqual(framesIn(dir, "lean", 1), ["lean000.bgra"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves the duration of a decimated 60 Hz capture in the GIF", () => {
    const delays = captureDelays(48, 2);
    assert.deepEqual(delays.slice(0, 3), [3, 4, 3]);
    assert.equal(
      delays.reduce((sum, value) => sum + value, 0),
      160,
    );
    const frame = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT, 0);
    const gif = encodeGif([frame, frame, frame], { delays });
    const marker = Buffer.from([0x21, 0xf9, 4, 4]);
    const written = [];
    let at = 0;
    while ((at = gif.indexOf(marker, at)) !== -1) {
      written.push(gif.readUInt16LE(at + 4));
      at += marker.length;
    }
    assert.deepEqual(written, [3, 4, 3]);
  });

  it("writes the header and the trailer the format defines", () => {
    const frame = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT, 0);
    const gif = encodeGif([frame, frame]);
    assert.equal(gif.subarray(0, 6).toString("ascii"), "GIF89a");
    assert.equal(gif.readUInt16LE(6), CAPTURE_WIDTH);
    assert.equal(gif.readUInt16LE(8), CAPTURE_HEIGHT);
    assert.equal(gif[gif.length - 1], 0x3b);
    // Two frames means two graphics control extensions, each opening 0x21
    // 0xf9 and carrying one packed field, a delay and a transparent index.
    let controls = 0;
    for (let index = 0; index < gif.length - 1; index += 1) {
      if (gif[index] === 0x21 && gif[index + 1] === 0xf9) controls += 1;
    }
    assert.equal(controls, 2);
  });

  it("composites premultiplied alpha over the paper exactly once", () => {
    // The capture is cairo `ARgb32`, so a half-opaque 30-grey pixel arrives
    // stored as 15. Flattening it over paper must give the same answer as
    // compositing the straight colour once; multiplying by alpha again gives a
    // darker pixel, and antialiased edges are nothing but such pixels.
    const buffer = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT * 4, 0);
    const write = (index, b, g, r, a) => {
      buffer[index] = b;
      buffer[index + 1] = g;
      buffer[index + 2] = r;
      buffer[index + 3] = a;
    };
    write(0, 15, 15, 15, 128); // premultiplied half-opaque near-black
    write(4, 0, 0, 0, 0); // fully transparent: must be paper

    const rgb = plate(buffer);
    const alpha = 128 / 255;
    const expected = [0, 1, 2].map((channel) =>
      Math.min(255, Math.round(15 + PAPER[channel] * (1 - alpha))),
    );
    assert.deepEqual([rgb[0], rgb[1], rgb[2]], expected);
    assert.deepEqual([rgb[3], rgb[4], rgb[5]], [...PAPER]);

    // And the wrong formula is measurably different, so this cannot pass by
    // accident if someone reintroduces it.
    const doubled = Math.round(15 * alpha + PAPER[0] * (1 - alpha));
    assert.notEqual(doubled, expected[0]);
  });

  it("writes a looping extension of exactly the length the format defines", () => {
    const frame = Buffer.alloc(CAPTURE_WIDTH * CAPTURE_HEIGHT, 0);
    const gif = encodeGif([frame, frame]);
    const start = gif.indexOf(Buffer.from([0x21, 0xff, 0x0b]));
    assert.notEqual(start, -1, "the application extension must be present");
    assert.equal(
      gif.subarray(start + 3, start + 14).toString("ascii"),
      "NETSCAPE2.0",
    );
    // A length byte of 3, the loop count, and the zero-length terminator. The
    // terminator is the byte that keeps the frame count: without it a decoder
    // reads the next frame's 0x21 as another sub-block length and stops after
    // one frame.
    assert.deepEqual(
      [...gif.subarray(start + 14, start + 19)],
      [3, 1, 0, 0, 0],
      "the sub-block is a length, the loop count, and one terminator",
    );
    // The byte after the terminator is the first frame's control extension.
    assert.deepEqual([...gif.subarray(start + 19, start + 21)], [0x21, 0xf9]);
  });

  it("plates a frame that is not the pill canvas rather than reading it short", () => {
    // The size is checked where a frame is plated, so a wrong capture
    // directory fails loudly instead of producing a short, wrong image.
    assert.throws(() => plate(Buffer.alloc(10)), /expected 68800/);
  });
});

describe("frame reads are bounded before any bytes are taken", () => {
  const frameBytes = CAPTURE_WIDTH * CAPTURE_HEIGHT * 4;
  const tempDir = () => mkdtempSync(join(tmpdir(), "frame-read-"));

  it("accepts a frame of exactly the capture size", () => {
    const file = join(tempDir(), "000.bgra");
    writeFileSync(file, Buffer.alloc(frameBytes, 7));
    assert.equal(readFrameFile(file).length, frameBytes);
  });

  it("rejects an oversized frame without loading it", () => {
    const file = join(tempDir(), "000.bgra");
    writeFileSync(file, Buffer.alloc(frameBytes * 4, 0));
    assert.throws(() => readFrameFile(file), /regular file of/);
  });

  it("rejects a symlink under a frame name", () => {
    const dir = tempDir();
    const target = join(dir, "real.bgra");
    writeFileSync(target, Buffer.alloc(frameBytes, 0));
    const link = join(dir, "000.bgra");
    symlinkSync(target, link);
    assert.throws(() => readFrameFile(link));
  });

  it("rejects a FIFO under a frame name instead of blocking", (t) => {
    const dir = tempDir();
    const fifo = join(dir, "000.bgra");
    const made = spawnSync("mkfifo", [fifo]);
    if (made.error?.code === "ENOENT") {
      t.skip("mkfifo not available on this host");
      return;
    }
    assert.equal(
      made.status,
      0,
      "mkfifo failed for a reason other than absence",
    );
    assert.throws(() => readFrameFile(fifo), /regular file of/);
  });
});
