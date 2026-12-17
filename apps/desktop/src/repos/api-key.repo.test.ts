import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: invokeMock,
}));

import type { ApiKeyView } from "@maus-inc/desktop-native-apis";
import type {
  ApiKeyProvider,
  OpenRouterConfig,
  CustomWebSocketTranscriptionConfig,
} from "@maus-inc/types";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../utils/custom-streaming.utils";
import { LocalApiKeyRepo } from "./api-key.repo";
import {
  OPENAI_COMPATIBLE_DEFAULT_TRANSCRIPTION_PATH,
  buildOpenAICompatibleTranscriptionUrl,
} from "../utils/openai-compatible.utils";

describe("LocalApiKeyRepo - transcription path persistence and clear contract", () => {
  let repo: LocalApiKeyRepo;

  beforeEach(() => {
    invokeMock.mockReset();
    repo = new LocalApiKeyRepo();
  });

  it("distinguishes an omitted transcriptionPath from an explicit clear", async () => {
    // 1. Initial key created with custom path
    const initialKey = {
      id: "key-123",
      name: "Custom OpenAI-Compat",
      provider: "openai-compatible" as const,
      createdAt: 1000,
      baseUrl: "https://llm.internal.corp/v1",
      transcriptionPath: "/custom/v2/transcribe",
    };

    // 2. Update without specifying transcriptionPath (omitted / undefined)
    invokeMock.mockResolvedValueOnce({
      ...initialKey,
      name: "Renamed OpenAI-Compat",
    });

    await repo.updateApiKey({
      id: "key-123",
      name: "Renamed OpenAI-Compat",
    });

    expect(invokeMock).toHaveBeenLastCalledWith("api_key_update", {
      request: {
        id: "key-123",
        name: "Renamed OpenAI-Compat",
        clearTranscriptionPath: undefined,
        openRouterConfig: undefined,
      },
    });

    // 3. User clears the custom path in UI (passes transcriptionPath: null)
    invokeMock.mockResolvedValueOnce({
      ...initialKey,
      name: "Renamed OpenAI-Compat",
      transcriptionPath: null,
    });

    const clearedKey = await repo.updateApiKey({
      id: "key-123",
      transcriptionPath: null,
    });

    // Verifies that clearTranscriptionPath: true is explicitly passed in the contract
    expect(invokeMock).toHaveBeenLastCalledWith("api_key_update", {
      request: {
        id: "key-123",
        transcriptionPath: null,
        clearTranscriptionPath: true,
        openRouterConfig: undefined,
      },
    });

    // Verifies that the reloaded key has null transcriptionPath
    expect(clearedKey.transcriptionPath).toBeNull();

    // Verifies the provider receives the default path rather than the stale custom path
    const effectiveUrl = buildOpenAICompatibleTranscriptionUrl(
      clearedKey.baseUrl,
      undefined,
      clearedKey.transcriptionPath,
    );

    expect(effectiveUrl).toBe(
      `https://llm.internal.corp/v1${OPENAI_COMPATIBLE_DEFAULT_TRANSCRIPTION_PATH}`,
    );
    expect(effectiveUrl).not.toContain("/custom/v2/transcribe");
  });

  it("persists a newly configured custom transcription path when provided", async () => {
    const updatedKeyData = {
      id: "key-456",
      name: "Local VLLM",
      provider: "openai-compatible" as const,
      createdAt: 2000,
      baseUrl: "http://127.0.0.1:8000",
      transcriptionPath: "/whisper/endpoint",
    };

    invokeMock.mockResolvedValueOnce(updatedKeyData);

    const saved = await repo.updateApiKey({
      id: "key-456",
      transcriptionPath: "/whisper/endpoint",
    });

    expect(invokeMock).toHaveBeenLastCalledWith("api_key_update", {
      request: {
        id: "key-456",
        transcriptionPath: "/whisper/endpoint",
        clearTranscriptionPath: undefined,
        openRouterConfig: undefined,
      },
    });

    expect(saved.transcriptionPath).toBe("/whisper/endpoint");

    const effectiveUrl = buildOpenAICompatibleTranscriptionUrl(
      saved.baseUrl,
      true,
      saved.transcriptionPath,
    );
    expect(effectiveUrl).toBe("http://127.0.0.1:8000/v1/whisper/endpoint");
  });
});

// The Rust `ApiKeyView` field carries `#[serde(rename = "openRouterConfig")]`,
// which overrides the struct's `rename_all = "camelCase"`. Specta emits that
// rename into the generated binding, so typing the fixture against the binding
// means changing the rename on the Rust side breaks the build here instead of
// silently regressing the read below. Specta widens `provider` to `string`, so
// it is narrowed back to the domain union.
type ApiKeyViewWire = Omit<ApiKeyView, "provider"> & {
  provider: ApiKeyProvider;
};

describe("LocalApiKeyRepo - custom streaming configuration", () => {
  let repo: LocalApiKeyRepo;

  beforeEach(() => {
    invokeMock.mockReset();
    repo = new LocalApiKeyRepo();
  });

  it("does not expose malformed stored streaming JSON as a saved config", async () => {
    const wire: ApiKeyViewWire = {
      id: "custom-ws-key",
      name: "Local speech",
      provider: "custom-websocket",
      createdAt: 1000,
      credentialStatus: "usable",
      credentialIssue: null,
      customStreamingConfig: JSON.stringify({
        protocol: "custom-websocket",
        endpointUrl: "wss://speech.example.test",
        auth: { type: "temporary-token", tokenUrl: "http://insecure.test" },
      }),
    };
    invokeMock.mockResolvedValueOnce([wire]);

    const [loaded] = await repo.listApiKeys();

    expect(loaded?.customStreamingConfig).toBeNull();
  });

  it("serializes, reloads, and explicitly clears the saved configuration", async () => {
    const config: CustomWebSocketTranscriptionConfig = {
      ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Local speech server"),
      endpointUrl: "ws://127.0.0.1:9000/stt",
      auth: { type: "none" },
    };
    let wire: ApiKeyViewWire = {
      id: "custom-ws-key",
      name: "Local speech",
      provider: "custom-websocket",
      createdAt: 1000,
      credentialStatus: "usable",
      credentialIssue: null,
      customStreamingConfig: null,
    };

    invokeMock.mockImplementationOnce((_command, { apiKey }) => {
      expect(apiKey.customStreamingConfig).toBe(JSON.stringify(config));
      wire = { ...wire, customStreamingConfig: apiKey.customStreamingConfig };
      return Promise.resolve(wire);
    });
    const created = await repo.createApiKey({
      id: wire.id,
      name: wire.name,
      provider: "custom-websocket",
      key: "",
      customStreamingConfig: config,
    });
    expect(created.customStreamingConfig).toEqual(config);

    invokeMock.mockImplementationOnce((_command, { request }) => {
      expect(request.customStreamingConfig).toBe(JSON.stringify(config));
      expect(request).not.toHaveProperty("custom_streaming_config");
      wire = { ...wire, customStreamingConfig: request.customStreamingConfig };
      return Promise.resolve(wire);
    });
    await repo.updateApiKey({
      id: wire.id,
      customStreamingConfig: config,
    });

    invokeMock.mockResolvedValueOnce([wire]);
    const [reloaded] = await repo.listApiKeys();
    expect(reloaded.customStreamingConfig).toEqual(config);

    invokeMock.mockImplementationOnce((_command, { request }) => {
      expect(request.clearCustomStreamingConfig).toBe(true);
      expect(request).not.toHaveProperty("customStreamingConfig");
      wire = { ...wire, customStreamingConfig: null };
      return Promise.resolve(wire);
    });
    await repo.updateApiKey({
      id: wire.id,
      customStreamingConfig: null,
    });
  });
});

describe("LocalApiKeyRepo - openRouterConfig wire key casing", () => {
  let repo: LocalApiKeyRepo;

  const storedConfig: OpenRouterConfig = {
    favoriteModels: ["anthropic/claude-sonnet-4"],
    providerRouting: { order: ["anthropic", "together"] },
  };

  beforeEach(() => {
    invokeMock.mockReset();
    repo = new LocalApiKeyRepo();
  });

  it("reads the camel-R openRouterConfig wire key and parses it", async () => {
    const wire: ApiKeyViewWire = {
      id: "key-openrouter",
      name: "OpenRouter",
      provider: "openrouter",
      createdAt: 1000,
      credentialStatus: "usable",
      credentialIssue: null,
      openRouterConfig: JSON.stringify(storedConfig),
    };

    invokeMock.mockResolvedValueOnce([wire]);

    const [key] = await repo.listApiKeys();

    expect(key.openRouterConfig).toEqual(storedConfig);
    expect(key.credentialStatus).toBe("usable");
    expect(key.credentialIssue).toBeNull();
  });

  it("preserves legacy credential attention metadata from the native wire shape", async () => {
    const wire: ApiKeyViewWire = {
      id: "key-voquill-groq",
      name: "Personal Groq",
      provider: "groq",
      createdAt: 1000,
      keySuffix: "9999",
      keyFull: null,
      credentialStatus: "needs_reentry",
      credentialIssue: "legacy_encryption",
    };

    invokeMock.mockResolvedValueOnce([wire]);

    const [key] = await repo.listApiKeys();

    expect(key.keyFull).toBeNull();
    expect(key.credentialStatus).toBe("needs_reentry");
    expect(key.credentialIssue).toBe("legacy_encryption");
  });

  it("round-trips the serialized update through the native wire shape", async () => {
    const wire: ApiKeyViewWire = {
      id: "key-openrouter",
      name: "OpenRouter",
      provider: "openrouter",
      createdAt: 1000,
      credentialStatus: "usable",
      credentialIssue: null,
      openRouterConfig: null,
    };
    invokeMock.mockImplementationOnce((command, { request }) => {
      expect(command).toBe("api_key_update");
      expect(request.id).toBe(wire.id);
      expect(request).not.toHaveProperty("openrouterConfig");
      expect(JSON.parse(request.openRouterConfig)).toEqual(storedConfig);
      wire.openRouterConfig = request.openRouterConfig;
      return Promise.resolve(wire);
    });
    await repo.updateApiKey({ id: wire.id, openRouterConfig: storedConfig });

    invokeMock.mockResolvedValueOnce([wire]);
    const [reloaded] = await repo.listApiKeys();
    expect(reloaded.openRouterConfig).toEqual(storedConfig);
  });
});
