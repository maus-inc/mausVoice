import { describe, expect, it, vi } from "vitest";
import { CLAUDE_MODELS } from "./claude.utils";
import { DEEPSEEK_MODELS } from "./deepseek.utils";
import { elevenlabsTranscribeAudio } from "./elevenlabs.utils";
import { isOpenAIRealtimeTranscriptionModel } from "./openai.utils";
import {
  GEMINI_GENERATE_TEXT_MODELS,
  GEMINI_TRANSCRIPTION_MODELS,
} from "./gemini.utils";
import { xaiTranscribeAudio } from "./xai.utils";

/**
 * The arguments of the nth transport call.
 *
 * `customFetch.mock.calls[0]!` is a forbidden non-null assertion, and when the
 * provider stops calling the transport at all the `TypeError` it leaves behind
 * is about destructuring `undefined` rather than about the missing request.
 */
const transportCall = <T>(
  mocked: { mock: { calls: readonly unknown[][] } },
  call = 0,
): T => {
  const args = mocked.mock.calls[call];
  if (!args) {
    throw new Error(
      `Expected customFetch to be called at index ${call}, but it was called ${mocked.mock.calls.length} time(s)`,
    );
  }
  return args as T;
};

describe("provider fallback catalogs", () => {
  it("only marks OpenAI Realtime-compatible transcription models as live", () => {
    expect(isOpenAIRealtimeTranscriptionModel("gpt-live-transcribe")).toBe(
      true,
    );
    expect(isOpenAIRealtimeTranscriptionModel("gpt-4o-transcribe")).toBe(true);
    expect(
      isOpenAIRealtimeTranscriptionModel("gpt-4o-mini-transcribe-2025-03-20"),
    ).toBe(true);
    expect(isOpenAIRealtimeTranscriptionModel("whisper-1")).toBe(false);
    expect(isOpenAIRealtimeTranscriptionModel("gpt-4o")).toBe(false);
  });

  it("contains current Claude, DeepSeek, and Gemini fallbacks", () => {
    expect(CLAUDE_MODELS).toEqual([
      "claude-sonnet-5",
      "claude-haiku-4-5",
      "claude-opus-5",
      "claude-fable-5",
    ]);
    expect(DEEPSEEK_MODELS).toEqual(["deepseek-v4-flash", "deepseek-v4-pro"]);
    expect(GEMINI_GENERATE_TEXT_MODELS).toContain("gemini-3.8-flash");
    expect(GEMINI_GENERATE_TEXT_MODELS).toContain("gemini-3.5-flash");
    expect(GEMINI_TRANSCRIPTION_MODELS).toContain("gemini-3.5-transcribe");
    expect(GEMINI_TRANSCRIPTION_MODELS).toContain("gemini-3.5-transcribe-live");
    expect(GEMINI_TRANSCRIPTION_MODELS).toContain("gemini-3.8-flash");
    // Pin fallback precondition: at least one non-transcribe model must exist
    // so GeminiTranscribeAudioRepo can fallback on 403/404.
    const nonTranscribe = GEMINI_TRANSCRIPTION_MODELS.filter(
      (m) => !m.includes("-transcribe"),
    );
    expect(nonTranscribe.length).toBeGreaterThan(0);
    expect(GEMINI_TRANSCRIPTION_MODELS).toContain("gemini-3.7-flash");
  });
});

describe("current speech APIs", () => {
  it("uses xAI's model-less STT contract and appends the file last", async () => {
    const customFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ text: "hello" }), {
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(
      xaiTranscribeAudio({
        apiKey: "xai-key",
        blob: new ArrayBuffer(4),
        ext: "wav",
        language: "en",
        customFetch,
      }),
    ).resolves.toEqual({ text: "hello", wordsUsed: 1 });

    const [url, init] = transportCall<[unknown, RequestInit?]>(customFetch);
    expect(url).toBe("https://api.x.ai/v1/stt");
    const body = init?.body as FormData;
    expect(Array.from(body.keys())).toEqual(["format", "language", "file"]);
    expect(body.get("format")).toBe("true");
    expect(body.has("model")).toBe(false);
  });

  it("leaves xAI formatting disabled when language detection is automatic", async () => {
    const customFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ text: "hello" }), {
        headers: { "content-type": "application/json" },
      }),
    );

    await xaiTranscribeAudio({
      apiKey: "xai-key",
      blob: new ArrayBuffer(4),
      ext: "wav",
      language: "auto",
      customFetch,
    });

    const body = customFetch.mock.calls[0]?.[1]?.body as FormData;
    expect(Array.from(body.keys())).toEqual(["file"]);
    expect(body.has("format")).toBe(false);
    expect(body.has("language")).toBe(false);
  });

  it("uses ElevenLabs Scribe v2", async () => {
    const customFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ text: "hello" }), {
        headers: { "content-type": "application/json" },
      }),
    );

    await elevenlabsTranscribeAudio({
      apiKey: "eleven-key",
      blob: new ArrayBuffer(4),
      ext: "wav",
      customFetch,
    });

    const body = customFetch.mock.calls[0]?.[1]?.body as FormData;
    expect(body.get("model_id")).toBe("scribe_v2");
  });
});
