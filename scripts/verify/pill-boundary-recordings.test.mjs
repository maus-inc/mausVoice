import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CAPTURE_HEIGHT,
  CAPTURE_WIDTH,
  encodeGif,
  lzwCompress,
  PAPER,
  plate,
} from "./pill-boundary-recordings.mjs";

/**
 * The clips in `docs/assets/` are evidence, so their encoder is tested rather
 * than trusted. The first version wrote raw indices where GIF wants LZW and
 * produced a file that decoded to a solid colour while its header still read
 * correctly, which is exactly the failure a size check cannot see.
 */
describe("pill boundary recordings", () => {
  it("compresses to LZW rather than writing raw indices", () => {
    // A constant stream is the case a naive dictionary handles worst: every
    // pair is new until the table fills, then the code size has to grow.
    const pixels = CAPTURE_WIDTH * CAPTURE_HEIGHT;
    const data = lzwCompress(Buffer.alloc(pixels, 7));
    assert.ok(data.length > 0);
    // Raw indices would be at least one byte per pixel. A constant frame
    // compresses far below that; anything at or above it means the stream was
    // not compressed at all.
    assert.ok(data.length < pixels / 4, `encoded ${data.length} for ${pixels}`);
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
      Math.min(
        255,
        Math.round(15 + PAPER[channel] * (1 - alpha)),
      ),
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
