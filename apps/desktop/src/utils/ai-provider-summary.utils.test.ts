import type { ApiKey, ApiKeyProvider } from "@maus-inc/types";
import { describe, expect, it } from "vitest";
import {
  resolveAiProviderSummary,
  type AiProviderSummary,
} from "./ai-provider-summary.utils";

const key = (overrides: Partial<ApiKey> = {}): ApiKey => ({
  id: "key-1",
  name: "Work OpenAI",
  provider: "openai",
  keyFull: "placeholder-key-value",
  keySuffix: "1234",
  credentialStatus: "usable",
  credentialIssue: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

const NAMES: Partial<Record<ApiKeyProvider, string>> = {
  openai: "OpenAI",
  deepgram: "Deepgram",
  groq: "Groq",
  gemini: "Gemini",
  ollama: "Ollama",
  "openai-compatible": "OpenAI-compatible",
};

const providerNameOf = (provider: ApiKeyProvider): string | null =>
  NAMES[provider] ?? null;

const resolve = (
  overrides: Partial<Parameters<typeof resolveAiProviderSummary>[0]> = {},
): AiProviderSummary =>
  resolveAiProviderSummary({
    apiKeysStatus: "success",
    mode: "api",
    selectedApiKeyId: "key-1",
    apiKeyById: { "key-1": key() },
    providerNameOf,
    ...overrides,
  });

describe("resolveAiProviderSummary", () => {
  it("reports the usable key the task will dispatch with", () => {
    const summary = resolve();

    expect(summary).toMatchObject({
      kind: "configured",
      provider: "openai",
      providerName: "OpenAI",
    });
    expect(summary).toHaveProperty("apiKey.id", "key-1");
  });

  it("judges nothing until the key list has loaded", () => {
    // A selection the app has not read yet is not the same as no selection,
    // and reporting either one early flashes a wrong answer at every launch.
    for (const apiKeysStatus of ["idle", "loading", "error"] as const) {
      expect(resolve({ apiKeysStatus, selectedApiKeyId: null })).toEqual({
        kind: "loading",
      });
      expect(resolve({ apiKeysStatus, selectedApiKeyId: "key-1" })).toEqual({
        kind: "loading",
      });
    }
  });

  it("reports a local task even when a key is still selected", () => {
    // Switching to local leaves the last cloud selection in place, and the row
    // must describe what runs rather than what is remembered.
    expect(resolve({ mode: "local", selectedApiKeyId: "key-1" })).toEqual({
      kind: "local",
    });
  });

  it("reports a switched-off task", () => {
    expect(resolve({ mode: "none", selectedApiKeyId: "key-1" })).toEqual({
      kind: "off",
    });
  });

  it("reports a provider task with nothing selected", () => {
    expect(resolve({ selectedApiKeyId: null })).toEqual({
      kind: "not-configured",
    });
  });

  it("reports a selection whose record is gone", () => {
    expect(resolve({ apiKeyById: {} })).toEqual({ kind: "missing-key" });
  });

  it("reports a provider this build cannot read", () => {
    const unknown = key({ provider: "a-newer-build" as ApiKeyProvider });
    expect(
      resolve({
        apiKeyById: { "key-1": unknown },
        providerNameOf: () => null,
      }),
    ).toEqual({ kind: "unknown-provider" });
  });

  it("separates a key that cannot be unlocked from one that is incomplete", () => {
    const locked = key({
      keyFull: null,
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
    });
    expect(resolve({ apiKeyById: { "key-1": locked } })).toMatchObject({
      kind: "needs-reentry",
      provider: "openai",
      providerName: "OpenAI",
    });

    const incomplete = key({
      provider: "openai-compatible",
      keyFull: "",
      baseUrl: "",
      credentialStatus: "invalid_format",
      credentialIssue: "missing_endpoint",
    });
    expect(resolve({ apiKeyById: { "key-1": incomplete } })).toMatchObject({
      kind: "needs-attention",
      provider: "openai-compatible",
    });
  });

  it("treats a provider with a display name as readable even without a credential", () => {
    // Ollama needs no key, so it is usable rather than incomplete.
    const ollama = key({
      provider: "ollama",
      keyFull: null,
      baseUrl: "http://localhost:11434",
    });
    expect(resolve({ apiKeyById: { "key-1": ollama } })).toMatchObject({
      kind: "configured",
      providerName: "Ollama",
    });
  });

  it("carries the record through so a row can name the key", () => {
    const summary = resolve({
      apiKeyById: {
        "key-1": key({ name: "Personal Deepgram", provider: "deepgram" }),
      },
    });
    expect(summary).toHaveProperty("apiKey.name", "Personal Deepgram");
    expect(summary).toHaveProperty("providerName", "Deepgram");
  });
});
