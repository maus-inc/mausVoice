import { describe, expect, it } from "vitest";
import { parseWavFile } from "../helpers/wav.utils";

const chunk = (id: string, payload: Buffer): Buffer => {
  const header = Buffer.alloc(8);
  header.write(id, 0, "latin1");
  header.writeUInt32LE(payload.length, 4);
  return payload.length % 2 === 0
    ? Buffer.concat([header, payload])
    : Buffer.concat([header, payload, Buffer.alloc(1)]);
};

const wav = ({
  channels = 1,
  bitsPerSample = 16,
  sampleRate = 44_100,
  samples,
  extraChunks = [],
}: {
  channels?: number;
  bitsPerSample?: number;
  sampleRate?: number;
  samples?: number[];
  extraChunks?: Buffer[];
}): Buffer => {
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt16LE((channels * bitsPerSample) / 8, 8);
  fmt.writeUInt16LE(bitsPerSample, 14);

  const data = Buffer.alloc((samples?.length ?? 0) * 2);
  samples?.forEach((value, index) => {
    data.writeInt16LE(Math.round(value * 32767), index * 2);
  });

  const body = Buffer.concat([
    Buffer.from("WAVE", "latin1"),
    chunk("fmt ", fmt),
    ...extraChunks,
    chunk("data", data),
  ]);
  const header = Buffer.alloc(8);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
};

describe("parseWavFile", () => {
  it("decodes the payload of a file whose data chunk follows another chunk", () => {
    const list = chunk(
      "LIST",
      Buffer.from("INFOISFT\u0000lame\u0000", "latin1"),
    );
    const { samples, sampleRate } = parseWavFile(
      wav({ samples: [0, 0.5, -0.5, 1], extraChunks: [list] }),
    );

    expect(sampleRate).toBe(44_100);
    expect(
      Array.from(samples).map((value) => Number(value.toFixed(4))),
    ).toEqual([0, 0.5, -0.5, 1]);
  });

  it("decodes a canonical file with no chunk between fmt and data", () => {
    const { samples } = parseWavFile(wav({ samples: [0.25, -0.25] }));

    expect(
      Array.from(samples).map((value) => Number(value.toFixed(4))),
    ).toEqual([0.25, -0.25]);
  });

  it("rejects a file with no data chunk", () => {
    const body = Buffer.concat([
      Buffer.from("WAVE", "latin1"),
      chunk("fmt ", Buffer.alloc(16)),
    ]);
    const header = Buffer.alloc(8);
    header.write("RIFF", 0, "latin1");
    header.writeUInt32LE(body.length, 4);

    expect(() => parseWavFile(Buffer.concat([header, body]))).toThrow(
      "missing data chunk",
    );
  });

  it("rejects stereo and 8-bit payloads", () => {
    expect(() => parseWavFile(wav({ channels: 2, samples: [0] }))).toThrow(
      "Unsupported channel count: 2",
    );
    expect(() => parseWavFile(wav({ bitsPerSample: 8, samples: [0] }))).toThrow(
      "Unsupported bits per sample: 8",
    );
  });

  it("rejects a buffer that is not RIFF", () => {
    expect(() => parseWavFile(Buffer.alloc(16))).toThrow("missing RIFF header");
  });
});
