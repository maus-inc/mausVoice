import { describe, expect, it } from "vitest";
import {
  DEFAULT_CUSTOM_WEBSOCKET_CONFIG,
  renderStreamingJson,
  validateCustomWebSocketConfig,
} from "./custom-streaming.utils";

const context = {
  model: "model-x",
  language: "en",
  sampleRate: 16_000,
  encoding: "pcm_s16le",
  prompt: "names",
  keywords: ["Maus"],
  sessionId: "session-1",
};

const base = () => ({
  ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Probe"),
  endpointUrl: "wss://speech.example.test/listen",
});

const nested = (depth: number): unknown => {
  let value: unknown = "x";
  for (let index = 0; index < depth; index += 1) value = { a: value };
  return value;
};

const initializationError =
  "Initialization must be valid JSON no larger than 64 KiB and 12 levels deep, and must not contain credentials.";

describe("custom streaming size and structure guards", () => {
  it("renders up to the 256 KiB message limit and rejects one byte over", () => {
    expect(() =>
      renderStreamingJson("a".repeat(262_142), context),
    ).not.toThrow();
    expect(() => renderStreamingJson("a".repeat(262_143), context)).toThrow(
      /256 KiB/,
    );
  });

  it("rejects deeply nested payloads and accepts shallow ones", () => {
    expect(
      validateCustomWebSocketConfig({
        ...base(),
        initialization: { payload: nested(100) },
      }),
    ).toContain(initializationError);
    expect(
      validateCustomWebSocketConfig({
        ...base(),
        initialization: { payload: nested(2) },
      }),
    ).not.toContain(initializationError);
  });

  it("rejects arrays past the 512-entry cap and accepts small ones", () => {
    expect(
      validateCustomWebSocketConfig({
        ...base(),
        initialization: {
          payload: { list: Array.from({ length: 600 }, () => "x") },
        },
      }),
    ).toContain(initializationError);
    expect(
      validateCustomWebSocketConfig({
        ...base(),
        initialization: {
          payload: { list: Array.from({ length: 3 }, () => "x") },
        },
      }),
    ).not.toContain(initializationError);
  });
});
