import { describe, expect, it } from "vitest";
import {
  MAX_SOCKET_BUFFERED_BYTES,
  MAX_SOCKET_MESSAGE_BYTES,
  MAX_TRANSCRIPT_CHARACTERS,
  maxAudioBufferSamples,
} from "./streaming-limits";

describe("streaming limits", () => {
  it("caps the audio buffer at five seconds for each supported sample rate", () => {
    for (const rate of [8000, 16000, 22050, 24000, 44100, 48000]) {
      expect(maxAudioBufferSamples(rate)).toBe(rate * 5);
    }
  });

  it("keeps the transcript cap bounded", () => {
    expect(MAX_TRANSCRIPT_CHARACTERS).toBe(200_000);
  });

  it("keeps the socket buffer cap at 512 KiB", () => {
    expect(MAX_SOCKET_BUFFERED_BYTES).toBe(512 * 1024);
  });

  it("keeps the socket message and frame cap at 256 KiB", () => {
    expect(MAX_SOCKET_MESSAGE_BYTES).toBe(256 * 1024);
  });
});
