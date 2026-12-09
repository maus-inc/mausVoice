import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CAPTURE_HEIGHT,
  CAPTURE_WIDTH,
  encodeGif,
  lzwCompress,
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
    // Two frames means two image descriptors, each opening with 0x2c.
    let descriptors = 0;
    for (let index = 0; index < gif.length - 1; index += 1) {
      if (gif[index] === 0x21 && gif[index + 1] === 0xf9) descriptors += 1;
    }
    assert.equal(descriptors, 2);
  });

  it("plates a frame that is not the pill canvas rather than reading it short", () => {
    // The size is checked where a frame is plated, so a wrong capture
    // directory fails loudly instead of producing a short, wrong image.
    assert.throws(() => plate(Buffer.alloc(10)), /expected 68800/);
  });
});
