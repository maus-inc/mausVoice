import { describe, expect, it } from "vitest";
import { readableRecording } from "./whole-recording.utils";

describe("readableRecording", () => {
  it("returns the samples and the rate when the payload has audio", () => {
    expect(
      readableRecording({ samples: [0.1, 0.2], sampleRate: 16_000 }),
    ).toEqual({ samples: [0.1, 0.2], rate: 16_000 });
  });

  it("reads a Float32Array payload too", () => {
    const samples = new Float32Array([0.3]);
    expect(readableRecording({ samples, sampleRate: 48_000 })).toEqual({
      samples,
      rate: 48_000,
    });
  });

  it("returns null when there is no audio to read", () => {
    expect(readableRecording({ samples: [], sampleRate: 16_000 })).toBeNull();
    expect(readableRecording({ samples: [0.1] })).toBeNull();
    expect(readableRecording({ samples: [0.1], sampleRate: 0 })).toBeNull();
    expect(readableRecording({ samples: [0.1], sampleRate: -1 })).toBeNull();
  });
});
