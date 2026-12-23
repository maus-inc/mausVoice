import type {
  ApiKey,
  ApiKeyProvider,
  PostProcessingMode,
  TranscriptionMode,
} from "@maus-inc/types";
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
  claude: "Claude",
  "openai-compatible": "OpenAI-compatible",
};

const providerNameOf = (provider: ApiKeyProvider): string | null =>
  NAMES[provider] ?? null;

/**
 * The two capability sets, written out here as the runtime states them: the
 * transcription set mirrors `TRANSCRIPTION_CAPABLE_PROVIDERS`, and the
 * generative set mirrors the providers whose repo builders exist. They are
 * fixtures for the resolver, which never reads either by itself.
 */
const TRANSCRIBES = new Set<ApiKeyProvider>([
  "groq",
  "openai",
  "deepgram",
  "gemini",
  "elevenlabs",
  "openai-compatible",
  "speaches",
]);

const GENERATES_TEXT = new Set<ApiKeyProvider>([
  "groq",
  "openai",
  "gemini",
  "ollama",
  "openai-compatible",
  "claude",
]);

const supportsTask =
  (task: "transcription" | "post-processing") => (provider: ApiKeyProvider) =>
    (task === "transcription" ? TRANSCRIBES : GENERATES_TEXT).has(provider);

type TranscriptionOverrides = {
  task: "transcription";
  mode?: TranscriptionMode;
  willRun?: (provider: ApiKeyProvider) => boolean;
} & Partial<{
  apiKeysStatus: "success" | "idle" | "loading" | "error";
  selectedApiKeyId: string | null;
  apiKeyById: Record<string, ApiKey>;
  providerNameOf: (provider: ApiKeyProvider) => string | null;
  supportsTask: (provider: ApiKeyProvider) => boolean;
}>;

type PostProcessingOverrides = {
  task: "post-processing";
  mode?: PostProcessingMode;
  willRun?: (provider: ApiKeyProvider) => boolean;
} & Partial<{
  apiKeysStatus: "success" | "idle" | "loading" | "error";
  selectedApiKeyId: string | null;
  apiKeyById: Record<string, ApiKey>;
  providerNameOf: (provider: ApiKeyProvider) => string | null;
  supportsTask: (provider: ApiKeyProvider) => boolean;
}>;

type ResolveOverrides = TranscriptionOverrides | PostProcessingOverrides;

const baseResolveArgs = {
  apiKeysStatus: "success" as const,
  mode: "api" as const,
  task: "transcription" as const,
  selectedApiKeyId: "key-1" as const,
  apiKeyById: { "key-1": key() },
  providerNameOf,
  supportsTask: supportsTask("transcription"),
  willRun: (() => true) as (provider: ApiKeyProvider) => boolean,
};

const resolve = (
  overrides: ResolveOverrides = {
    task: "transcription",
    mode: "api",
    willRun: () => true,
  },
): AiProviderSummary =>
  resolveAiProviderSummary({ ...baseResolveArgs, ...overrides });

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
      expect(
        resolve({
          task: "transcription",
          apiKeysStatus,
          selectedApiKeyId: null,
        }),
      ).toEqual({
        kind: "loading",
      });
      expect(
        resolve({
          task: "transcription",
          apiKeysStatus,
          selectedApiKeyId: "key-1",
        }),
      ).toEqual({
        kind: "loading",
      });
    }
  });

  it("reports a local task even when a key is still selected", () => {
    // Switching to local leaves the last cloud selection in place, and the row
    // must describe what runs rather than what is remembered.
    expect(
      resolve({
        task: "transcription",
        mode: "local",
        selectedApiKeyId: "key-1",
        willRun: () => false,
      }),
    ).toEqual({
      kind: "local",
    });
  });

  it("reports Local post processing as local instead of the remembered provider", () => {
    // Post processing gained a third mode after this resolver was written for
    // api and none, and the missing case reported the still-selected provider
    // as if it were styling the transcript. A Local task is answered by the
    // mode alone, whatever key the switch left selected.
    expect(
      resolve({
        task: "post-processing",
        mode: "local",
        selectedApiKeyId: "key-1",
        willRun: () => true,
      }),
    ).toEqual({
      kind: "local",
    });
  });

  it("moves between all three post-processing modes without a reload", () => {
    // The resolver is a pure function of the mode, selection and key list, so
    // each switch re-answers from the state it is given. This is the truth
    // table the Settings Overview and the AI and models page both read.
    const common = {
      task: "post-processing" as const,
      selectedApiKeyId: "key-1",
      supportsTask: supportsTask("post-processing"),
      willRun: () => true,
    };

    expect(resolve({ ...common, mode: "api" })).toMatchObject({
      kind: "configured",
      providerName: "OpenAI",
    });
    expect(resolve({ ...common, mode: "local" })).toEqual({ kind: "local" });
    expect(resolve({ ...common, mode: "none" })).toEqual({ kind: "off" });
    expect(resolve({ ...common, mode: "api" })).toMatchObject({
      kind: "configured",
      providerName: "OpenAI",
    });
  });

  it("reports a switched-off task", () => {
    expect(
      resolve({
        task: "post-processing",
        mode: "none",
        selectedApiKeyId: "key-1",
        willRun: () => false,
      }),
    ).toEqual({
      kind: "off",
    });
  });

  it("answers a credential-free mode from the mode alone, whatever the key list is doing", () => {
    // CodeAnt's finding: the key-list gate used to run first, so a local task
    // or a switched-off task said nothing at all while the keys were loading,
    // and said nothing permanently if the load failed. Neither answer depends
    // on a key, so neither may wait for one.
    for (const apiKeysStatus of ["idle", "loading", "error"] as const) {
      expect(
        resolve({
          task: "transcription",
          apiKeysStatus,
          mode: "local",
          willRun: () => false,
        }),
      ).toEqual({
        kind: "local",
      });
      expect(
        resolve({
          task: "post-processing",
          apiKeysStatus,
          mode: "local",
          willRun: () => false,
        }),
      ).toEqual({
        kind: "local",
      });
      expect(
        resolve({
          task: "post-processing",
          apiKeysStatus,
          mode: "none",
          willRun: () => false,
        }),
      ).toEqual({
        kind: "off",
      });
    }

    // And it is not merely a different label: the unresolved selection that is
    // still sitting in the store does not leak into either answer.
    expect(
      resolve({
        apiKeysStatus: "error",
        task: "transcription",
        mode: "local",
        selectedApiKeyId: "key-1",
        willRun: () => false,
      }),
    ).toEqual({ kind: "local" });
    expect(
      resolve({
        apiKeysStatus: "error",
        task: "post-processing",
        mode: "local",
        selectedApiKeyId: "key-1",
        willRun: () => false,
      }),
    ).toEqual({ kind: "local" });
  });

  it("reports a provider task with nothing selected", () => {
    expect(resolve({ task: "transcription", selectedApiKeyId: null })).toEqual({
      kind: "not-configured",
    });
  });

  it("reports a selection whose record is gone", () => {
    expect(resolve({ task: "transcription", apiKeyById: {} })).toEqual({
      kind: "missing-key",
    });
  });

  it("reports a provider this build cannot read", () => {
    const unknown = key({ provider: "a-newer-build" as ApiKeyProvider });
    expect(
      resolve({
        task: "transcription",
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
    expect(
      resolve({ task: "transcription", apiKeyById: { "key-1": locked } }),
    ).toMatchObject({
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
    expect(
      resolve({ task: "transcription", apiKeyById: { "key-1": incomplete } }),
    ).toMatchObject({
      kind: "needs-attention",
      provider: "openai-compatible",
    });
  });

  it("treats a provider with a display name as readable even without a credential", () => {
    // Ollama needs no key, so it is usable rather than incomplete. It also
    // cannot transcribe, so the readable-without-a-credential case is checked
    // on the task it actually performs.
    const ollama = key({
      provider: "ollama",
      keyFull: null,
      baseUrl: "http://localhost:11434",
    });
    expect(
      resolve({
        task: "post-processing",
        apiKeyById: { "key-1": ollama },
        supportsTask: supportsTask("post-processing"),
      }),
    ).toMatchObject({
      kind: "configured",
      providerName: "Ollama",
    });
  });

  it("never asks for capability on a provider this build cannot read", () => {
    // The page's post-processing predicate calls `getModelProviderRepo`, which
    // returns undefined for a provider string it has no case for. Judging
    // capability before the display name would therefore throw on exactly the
    // record the unknown-provider state exists to survive — a downgrade, or a
    // row written by a newer build. The precedence is what keeps that safe, so
    // it is asserted rather than left implicit.
    let asked = 0;
    const summary = resolve({
      task: "transcription",
      apiKeyById: {
        "key-1": key({ provider: "a-newer-build" as ApiKeyProvider }),
      },
      providerNameOf: () => null,
      supportsTask: () => {
        asked += 1;
        throw new Error(
          "capability must not be probed for an unreadable provider",
        );
      },
    });

    expect(summary).toEqual({ kind: "unknown-provider" });
    expect(asked).toBe(0);
  });

  it("reports needs-setup when a usable key will not dispatch", () => {
    // CodeAnt P2: a usable Ollama or OpenAI Compatible key whose model has not
    // been chosen builds no repo, so the row must not claim success while the
    // task silently does nothing. `willRun` is the dispatcher's answer, asked
    // here so the resolver never restates it.
    expect(
      resolve({
        task: "post-processing",
        supportsTask: supportsTask("post-processing"),
        willRun: () => false,
      }),
    ).toMatchObject({
      kind: "needs-setup",
      provider: "openai",
      providerName: "OpenAI",
    });
  });

  it("carries the record through so a row can name the key", () => {
    const summary = resolve({
      task: "transcription",
      apiKeyById: {
        "key-1": key({ name: "Personal Deepgram", provider: "deepgram" }),
      },
    });
    expect(summary).toHaveProperty("apiKey.name", "Personal Deepgram");
    expect(summary).toHaveProperty("providerName", "Deepgram");
  });

  it("reports a readable provider that cannot do this task instead of Configured", () => {
    // A Claude key is perfectly usable, and Claude cannot transcribe. The row
    // used to say "Configured" here while `getTranscriptionPrefs` fell back to
    // the local model, so the person was told a task would run over the API
    // that never did.
    const claude = key({ provider: "claude", name: "Work Claude" });
    // Claude serves generative text and cannot transcribe, which is the real
    // shape of this case rather than an invented predicate.
    const summary = resolve({
      task: "transcription",
      apiKeyById: { "key-1": claude },
      supportsTask: supportsTask("transcription"),
    });

    expect(summary).toMatchObject({
      kind: "unsupported-for-task",
      provider: "claude",
      providerName: "Claude",
    });
    expect(summary).toHaveProperty("apiKey.name", "Work Claude");
  });

  it("judges capability before the credential, so a task mismatch outranks a bad key", () => {
    // Re-entering the key would not fix a provider that cannot do the task, so
    // the row must not send the person to a key form that leaves them where
    // they started.
    const lockedClaude = key({
      provider: "claude",
      keyFull: null,
      credentialStatus: "needs_reentry",
      credentialIssue: "decryption_failed",
    });

    expect(
      resolve({
        task: "transcription",
        apiKeyById: { "key-1": lockedClaude },
        supportsTask: supportsTask("transcription"),
      }),
    ).toMatchObject({ kind: "unsupported-for-task" });
  });

  it("accepts the same provider for one task and rejects it for the other", () => {
    // The two tasks do not share a provider set, and the resolver must read the
    // task it was given rather than assume one.
    const groq = key({ provider: "groq" });
    const common = {
      apiKeyById: { "key-1": groq },
      selectedApiKeyId: "key-1",
    };

    expect(
      resolve({
        task: "transcription",
        ...common,
        supportsTask: supportsTask("transcription"),
      }),
    ).toMatchObject({ kind: "configured" });
    expect(
      resolve({
        task: "post-processing",
        ...common,
        supportsTask: supportsTask("post-processing"),
      }),
    ).toMatchObject({ kind: "configured" });

    const deepgram = key({ provider: "deepgram" });
    expect(
      resolve({
        task: "transcription",
        apiKeyById: { "key-1": deepgram },
        supportsTask: supportsTask("transcription"),
      }),
    ).toMatchObject({ kind: "configured" });
    expect(
      resolve({
        task: "transcription",
        apiKeyById: { "key-1": deepgram },
        supportsTask: supportsTask("post-processing"),
      }),
    ).toMatchObject({ kind: "unsupported-for-task" });
  });
});
