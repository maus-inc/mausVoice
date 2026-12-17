import { describe, expect, it } from "vitest";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../utils/custom-streaming.utils";
import {
  createTranscriptionSession,
  resolveTranscriptionSessionKind,
  SpeechmaticsTranscriptionSession,
  CustomWebSocketTranscriptionSession,
  OpenAIRealtimeTranscriptionSession,
  XaiTranscriptionSession,
} from "./index";

describe("transcription session factory", () => {
  it.each([
    "assemblyai",
    "azure",
    "deepgram",
    "elevenlabs",
    "gladia",
    "soniox",
    "speechmatics",
    "speaches",
    "xai",
  ] as const)("selects %s streaming by default", (provider) => {
    expect(resolveTranscriptionSessionKind({ mode: "api", provider })).toBe(
      "live-streaming",
    );
  });

  it.each([
    "aldea",
    "cerebras",
    "claude",
    "deepseek",
    "groq",
    "ollama",
    "openai-compatible",
    "openrouter",
  ] as const)("preserves the after-stop route for %s", (provider) => {
    expect(resolveTranscriptionSessionKind({ mode: "api", provider })).toBe(
      "after-stop",
    );
  });

  it("uses the saved OpenAI Realtime-compatible endpoint only when configured", () => {
    expect(
      resolveTranscriptionSessionKind({
        mode: "api",
        provider: "openai-compatible",
        customStreamingConfig: {
          protocol: "openai-realtime",
          endpointUrl: "wss://speech.example.test/realtime",
          model: "gpt-4o-transcribe",
          sampleRate: 24_000,
          auth: { type: "bearer" },
          connectionTimeoutMs: 10_000,
        },
      }),
    ).toBe("live-streaming");
    expect(
      resolveTranscriptionSessionKind({
        mode: "api",
        provider: "openai-compatible",
      }),
    ).toBe("after-stop");
  });

  it("builds configured OpenAI-compatible and custom WebSocket streaming sessions", () => {
    const realtimeSession = createTranscriptionSession({
      mode: "api",
      provider: "openai-compatible",
      apiKeyId: "compatible-key",
      apiKeyValue: "secret",
      transcriptionModel: null,
      customStreamingConfig: {
        protocol: "openai-realtime",
        endpointUrl: "wss://speech.example.test/realtime",
        model: "gpt-4o-transcribe",
        sampleRate: 24_000,
        auth: { type: "bearer" },
        connectionTimeoutMs: 10_000,
      },
      warnings: [],
    });
    const customSession = createTranscriptionSession({
      mode: "api",
      provider: "custom-websocket",
      apiKeyId: "custom-key",
      apiKeyValue: "secret",
      transcriptionModel: null,
      customStreamingConfig: DEFAULT_CUSTOM_WEBSOCKET_CONFIG(),
      warnings: [],
    });

    expect(realtimeSession).toBeInstanceOf(OpenAIRealtimeTranscriptionSession);
    expect(realtimeSession.supportsStreaming()).toBe(true);
    expect(customSession).toBeInstanceOf(CustomWebSocketTranscriptionSession);
    expect(customSession.supportsStreaming()).toBe(true);
  });

  it("keeps OpenAI batch-only models on the batch route", () => {
    expect(
      resolveTranscriptionSessionKind({
        mode: "api",
        provider: "openai",
        transcriptionModel: "whisper-1",
      }),
    ).toBe("after-stop");
  });

  it("keeps non-Live Gemini transcription models on the batch route", () => {
    expect(
      resolveTranscriptionSessionKind({
        mode: "api",
        provider: "gemini",
        transcriptionModel: "gemini-3.5-transcribe",
      }),
    ).toBe("after-stop");
  });

  it("uses Speaches Realtime when the endpoint supports secure WebSockets", () => {
    const session = createTranscriptionSession({
      mode: "api",
      provider: "speaches",
      apiKeyId: "speaches-key",
      apiKeyValue: "",
      baseUrl: "http://localhost:8000",
      transcriptionModel: "Systran/faster-whisper-small.en",
      warnings: [],
    });

    expect(session).toBeInstanceOf(OpenAIRealtimeTranscriptionSession);
    expect(session.supportsStreaming()).toBe(true);
    expect(
      resolveTranscriptionSessionKind({
        mode: "api",
        provider: "speaches",
        baseUrl: "http://localhost:8000",
      }),
    ).toBe("live-streaming");
  });

  it("keeps Speaches batch on endpoints that would require insecure remote WebSockets", () => {
    expect(
      resolveTranscriptionSessionKind({
        mode: "api",
        provider: "speaches",
        baseUrl: "http://speech.internal:8000",
      }),
    ).toBe("after-stop");
  });

  it("selects native xAI live transcription by default", () => {
    const session = createTranscriptionSession({
      mode: "api",
      provider: "xai",
      apiKeyId: "xai-key",
      apiKeyValue: "secret",
      transcriptionModel: null,
      warnings: [],
    });

    expect(session).toBeInstanceOf(XaiTranscriptionSession);
    expect(session.supportsStreaming()).toBe(true);
    expect(
      resolveTranscriptionSessionKind({ mode: "api", provider: "xai" }),
    ).toBe("live-streaming");
  });

  it("selects Speechmatics live transcription without a manual opt-in", () => {
    const session = createTranscriptionSession({
      mode: "api",
      provider: "speechmatics",
      apiKeyId: "speechmatics-key",
      apiKeyValue: "secret",
      transcriptionModel: null,
      warnings: [],
    });

    expect(session).toBeInstanceOf(SpeechmaticsTranscriptionSession);
    expect(session.supportsStreaming()).toBe(true);
    expect(
      resolveTranscriptionSessionKind({
        mode: "api",
        provider: "speechmatics",
      }),
    ).toBe("live-streaming");
  });
});
