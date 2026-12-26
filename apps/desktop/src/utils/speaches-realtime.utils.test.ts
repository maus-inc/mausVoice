import { describe, expect, it } from "vitest";
import {
  createSpeachesRealtimeConfig,
  supportsSpeachesRealtime,
} from "./speaches-realtime.utils";

describe("Speaches Realtime configuration", () => {
  it("builds a WSS Realtime transcription URL, retaining a base path", () => {
    expect(
      createSpeachesRealtimeConfig({
        baseUrl: "https://speech.example.test/speaches",
        model: "faster-whisper-large-v3",
        apiKey: "  speaches-secret  ",
      }),
    ).toEqual({
      protocol: "openai-realtime",
      endpointUrl: "wss://speech.example.test/speaches/v1/realtime",
      model: "faster-whisper-large-v3",
      sampleRate: 24_000,
      auth: { type: "bearer" },
      queryParams: { intent: "transcription" },
      connectionTimeoutMs: 10_000,
    });
  });

  it("allows keyless loopback Speaches and uses the batch model default", () => {
    const config = createSpeachesRealtimeConfig({
      baseUrl: "http://localhost:8000",
    });
    expect(config.endpointUrl).toBe("ws://localhost:8000/v1/realtime");
    expect(config.model).toBe("Systran/faster-whisper-large-v3");
    expect(config.auth).toEqual({ type: "none" });
    expect(supportsSpeachesRealtime()).toBe(true);
  });

  it.each([
    "http://speech.example.test:8000",
    "http://192.168.1.20:8000",
    "not a URL",
  ])(
    "keeps batch mode for an endpoint that cannot use a safe realtime socket: %s",
    (url) => {
      expect(supportsSpeachesRealtime(url)).toBe(false);
    },
  );

  it.each([
    "https://user:password@speech.example.test",
    "https://speech.example.test?token=secret",
  ])(
    "rejects credentials or query values embedded in the base URL: %s",
    (url) => {
      expect(() => createSpeachesRealtimeConfig({ baseUrl: url })).toThrow(
        "Speaches URL must not contain credentials or query data",
      );
    },
  );
});
