import { beforeEach, describe, expect, it, vi } from "vitest";

// The redaction rules key on the provider prefix, so the fixture is realistic in the value it produces; it is assembled from two parts so that a secret scanner reading this repository does not report a live key.
const GROQ_KEY = "gsk" + "_test";

const { invokeMock, loggerVerboseMock, pluginFetchMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  loggerVerboseMock: vi.fn(),
  pluginFetchMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: pluginFetchMock }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ verbose: loggerVerboseMock }),
}));

import {
  GeminiModelProviderRepo,
  GroqModelProviderRepo,
  OpenAICompatibleModelProviderRepo,
  OpenAIModelProviderRepo,
  OpenRouterModelProviderRepo,
  SonioxModelProviderRepo,
  XaiModelProviderRepo,
} from "./model-provider.repo";

describe("provider model discovery", () => {
  it("exposes Soniox realtime transcription without generative models", async () => {
    const repo = new SonioxModelProviderRepo();
    expect(repo.supportsGenerativeTextModels).toBe(false);
    expect(repo.supportsTranscriptionModels).toBe(true);
    await expect(repo.getGenerativeTextModels()).resolves.toEqual([]);
    await expect(repo.getTranscriptionModels()).resolves.toEqual(["stt-rt-v6"]);
  });

  beforeEach(() => {
    invokeMock.mockReset();
    loggerVerboseMock.mockReset();
    pluginFetchMock.mockReset();
  });

  /**
   * The headers of one request to plugin-http, as a plain object. `secureFetch`
   * walks a redirect chain a hop at a time and rewrites the headers per hop, so
   * a hop is handed a `Headers` rather than the caller's own object: the names
   * arrive lower-cased, as the fetch standard lower-cases them, and the
   * assertions below read the content rather than the container.
   */
  const sentHeaders = (call: number): Record<string, string> =>
    Object.fromEntries(
      new Headers(
        (pluginFetchMock.mock.calls[call]?.[1] as RequestInit | undefined)
          ?.headers,
      ).entries(),
    );

  it("uses Groq's live model catalog instead of a hard-coded LLM list", async () => {
    pluginFetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              { id: "future-provider/model-v2" },
              { id: "whisper-large-v3-turbo" },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    const repo = new GroqModelProviderRepo();
    const options = { apiKey: GROQ_KEY };

    await expect(repo.getGenerativeTextModels(options)).resolves.toEqual([
      "future-provider/model-v2",
    ]);
    await expect(repo.getTranscriptionModels(options)).resolves.toEqual([
      "whisper-large-v3-turbo",
    ]);
    expect(pluginFetchMock).toHaveBeenCalledWith(
      "https://api.groq.com/openai/v1/models",
      expect.objectContaining({ method: "GET" }),
    );
    expect(sentHeaders(0)).toMatchObject({
      authorization: `Bearer ${GROQ_KEY}`,
    });
  });

  it("uses successful Gemini discovery without inventing omitted transcription models", async () => {
    pluginFetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-future-flash",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-future-flash-image",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-embedding-future",
                supportedGenerationMethods: ["embedContent"],
              },
            ],
          }),
        ),
      ),
    );
    const repo = new GeminiModelProviderRepo();

    await expect(
      repo.getGenerativeTextModels({ apiKey: "gemini-key" }),
    ).resolves.toEqual(["gemini-future-flash"]);
    await expect(
      repo.getTranscriptionModels({ apiKey: "gemini-key" }),
    ).resolves.toEqual(["gemini-future-flash"]);
    expect(pluginFetchMock).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      expect.objectContaining({ method: "GET" }),
    );
    expect(sentHeaders(0)).toMatchObject({ "x-goog-api-key": "gemini-key" });
  });

  it("includes dedicated transcribe model for transcription but not for generation", async () => {
    pluginFetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-3.5-transcribe",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-3.5-transcribe-live",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-3.8-flash",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
        ),
      ),
    );
    const repo = new GeminiModelProviderRepo();

    await expect(
      repo.getGenerativeTextModels({ apiKey: "gemini-key" }),
    ).resolves.toEqual(["gemini-3.8-flash"]);
    await expect(
      repo.getTranscriptionModels({ apiKey: "gemini-key" }),
    ).resolves.toEqual([
      "gemini-3.5-transcribe",
      "gemini-3.5-transcribe-live",
      "gemini-3.8-flash",
    ]);
  });

  it("follows Gemini model catalog page tokens", async () => {
    const nextPageToken = "next/page+token";
    const pages = [
      new Response(
        JSON.stringify({
          models: [
            {
              name: "models/gemini-3.5-transcribe",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
          nextPageToken,
        }),
      ),
      new Response(
        JSON.stringify({
          models: [
            {
              name: "models/gemini-future-flash",
              supportedGenerationMethods: ["generateContent"],
            },
          ],
        }),
      ),
    ];
    pluginFetchMock.mockImplementation(() => {
      const page = pages.shift();
      if (!page) throw new Error("Unexpected Gemini pagination request");
      return Promise.resolve(page);
    });
    const repo = new GeminiModelProviderRepo();

    await expect(
      repo.getTranscriptionModels({ apiKey: "gemini-key" }),
    ).resolves.toEqual(["gemini-3.5-transcribe", "gemini-future-flash"]);
    expect(pluginFetchMock).toHaveBeenCalledTimes(2);
    expect(pluginFetchMock).toHaveBeenNthCalledWith(
      1,
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      expect.objectContaining({ method: "GET" }),
    );
    expect(pluginFetchMock).toHaveBeenNthCalledWith(
      2,
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&pageToken=next%2Fpage%2Btoken",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("stops Gemini discovery when a page token repeats", async () => {
    pluginFetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-discovered-flash",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
            nextPageToken: "repeated-token",
          }),
        ),
      ),
    );
    const repo = new GeminiModelProviderRepo();

    const models = await repo.getTranscriptionModels({ apiKey: "gemini-key" });

    expect(pluginFetchMock).toHaveBeenCalledTimes(2);
    expect(models).toContain("gemini-3.5-transcribe");
    expect(models).not.toContain("gemini-discovered-flash");
    expect(loggerVerboseMock).toHaveBeenCalledWith(
      "Gemini model discovery failed (model discovery returned a repeated page token)",
    );
  });

  it("separates OpenAI chat and file-transcription models", async () => {
    pluginFetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: [
              { id: "gpt-5.7-luna" },
              { id: "gpt-image-2" },
              { id: "gpt-live-transcribe" },
              { id: "whisper-1" },
            ],
          }),
        ),
      ),
    );
    const repo = new OpenAIModelProviderRepo();

    await expect(
      repo.getGenerativeTextModels({ apiKey: "openai-key" }),
    ).resolves.toEqual(["gpt-5.7-luna"]);
    await expect(
      repo.getTranscriptionModels({ apiKey: "openai-key" }),
    ).resolves.toEqual(["gpt-live-transcribe", "whisper-1"]);
  });

  it("loads OpenRouter's STT-only catalog for its transcription picker", async () => {
    pluginFetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ id: "openai/whisper-large-v3" }, { id: "openai/whisper-1" }],
        }),
        { status: 200 },
      ),
    );

    await expect(
      new OpenRouterModelProviderRepo().getTranscriptionModels({
        apiKey: "openrouter-key",
      }),
    ).resolves.toEqual(["openai/whisper-1", "openai/whisper-large-v3"]);
    expect(pluginFetchMock).toHaveBeenCalledWith(
      "https://openrouter.ai/api/v1/models?output_modalities=transcription",
      expect.objectContaining({ method: "GET" }),
    );
    expect(sentHeaders(0)).toMatchObject({
      authorization: "Bearer openrouter-key",
    });
  });

  it("logs provider HTTP failures before using a fallback catalog", async () => {
    pluginFetchMock.mockResolvedValue(
      new Response(null, { status: 401, statusText: "Unauthorized" }),
    );

    const mockGeminiKey = ["mock", "gemini", "key"].join("-");
    await expect(
      new GeminiModelProviderRepo().getGenerativeTextModels({
        apiKey: mockGeminiKey,
      }),
    ).resolves.not.toEqual([]);
    expect(loggerVerboseMock).toHaveBeenCalledWith(
      "Gemini model discovery failed (HTTP 401 Unauthorized)",
    );
    expect(JSON.stringify(loggerVerboseMock.mock.calls)).not.toContain(
      mockGeminiKey,
    );
  });

  it("logs caught discovery errors without leaking transport details", async () => {
    const mockOpenAiKey = ["mock", "openai", "key"].join("-");
    pluginFetchMock.mockRejectedValue(
      new Error(`socket failed at a URL containing ${mockOpenAiKey}`),
    );

    await expect(
      new OpenAIModelProviderRepo().getGenerativeTextModels({
        apiKey: mockOpenAiKey,
      }),
    ).resolves.not.toEqual([]);
    expect(loggerVerboseMock).toHaveBeenCalledWith(
      "OpenAI model discovery failed (request or response parsing failed)",
    );
    expect(JSON.stringify(loggerVerboseMock.mock.calls)).not.toContain(
      mockOpenAiKey,
    );
  });

  it("does not show a fake model selector for xAI's dedicated STT route", async () => {
    await expect(
      new XaiModelProviderRepo().getTranscriptionModels(),
    ).resolves.toEqual([]);
  });

  it("uses shared isGeminiTranscribeModel predicate for dedicated detection", async () => {
    // Table-driven: transcribe vs live-transcribe disagreement (finding 6)
    const { isGeminiTranscribeModel } = await import("@maus-inc/voice-ai");
    const cases: Array<[string, boolean]> = [
      ["gemini-3.5-transcribe", true],
      ["gemini-3.5-transcribe-live", false],
      ["gemini-2.5-flash", false],
      ["gemini-3.8-flash", false],
    ];
    for (const [model, expected] of cases) {
      expect(isGeminiTranscribeModel(model)).toBe(expected);
    }
  });

  it("fetches a saved custom catalog while preserving its path prefix", async () => {
    invokeMock.mockResolvedValue({
      status: 200,
      headers: { "content-type": "application/json" },
      bodyBase64: btoa(
        JSON.stringify({ data: [{ id: "custom/latest-model" }] }),
      ),
    });
    const repo = new OpenAICompatibleModelProviderRepo();

    await expect(
      repo.getGenerativeTextModels({
        apiKeyId: "custom-key-id",
        apiKey: "secret",
        baseUrl: "https://llm.example.com/proxy/openai",
        includeV1Path: true,
      }),
    ).resolves.toEqual(["custom/latest-model"]);
    expect(invokeMock).toHaveBeenCalledWith(
      "openai_compatible_http_request",
      expect.objectContaining({
        apiKeyId: "custom-key-id",
        request: expect.objectContaining({
          url: "https://llm.example.com/proxy/openai/v1/models",
        }),
      }),
    );
  });
});
