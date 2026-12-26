import { describe, expect, it, vi } from "vitest";
import {
  buildCustomWebSocketConnectArgs,
  DEFAULT_CUSTOM_WEBSOCKET_CONFIG,
  encodeCustomAudioChunk,
  getJsonPath,
  parseJsonPath,
  renderStreamingJson,
  resolveCustomWebSocketConnectArgs,
  shouldSendCustomInitialization,
  validateCustomWebSocketConfig,
} from "./custom-streaming.utils";

const context = {
  model: "model-x",
  language: "en",
  sampleRate: 16_000,
  encoding: "pcm_s16le",
  prompt: "names",
  keywords: ["Maus", "Voice"],
  sessionId: "session-1",
};

const config = () => ({
  ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Local STT"),
  endpointUrl: "wss://speech.example.test/listen",
});

describe("custom streaming configuration", () => {
  it("requires TLS except for explicit loopback development endpoints", () => {
    expect(validateCustomWebSocketConfig(config())).toEqual([]);
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        endpointUrl: "ws://example.test",
      }),
    ).toContain(
      "Use a valid wss:// endpoint. ws:// is allowed only for localhost.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        endpointUrl: "ws://127.0.0.1:9000",
      }),
    ).toEqual([]);
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        endpointUrl: "wss://user:pass@speech.example.test",
      }),
    ).toContain(
      "Use a valid wss:// endpoint. ws:// is allowed only for localhost.",
    );
  });

  it("bounds serialized JSON payloads including escaped strings and object keys", () => {
    const initializationError =
      "Initialization must be valid JSON no larger than 64 KiB and 12 levels deep, and must not contain credentials.";
    const escapedPayload = {
      ...config(),
      initialization: {
        payload: { message: "\u0000".repeat(12 * 1_024) },
      },
    };
    const oversizedKeyPayload = {
      ...config(),
      initialization: {
        payload: { ["k".repeat(65 * 1_024)]: null },
      },
    };

    expect(validateCustomWebSocketConfig(escapedPayload)).toContain(
      initializationError,
    );
    expect(validateCustomWebSocketConfig(oversizedKeyPayload)).toContain(
      initializationError,
    );

    const oversizedWholeConfig = {
      ...config(),
      queryParams: Object.fromEntries(
        Array.from({ length: 32 }, (_, index) => [
          `parameter-${index}`,
          "v".repeat(2_048),
        ]),
      ),
    };
    expect(validateCustomWebSocketConfig(oversizedWholeConfig)).toContain(
      "Configuration must not exceed 64 KiB or 12 nested levels.",
    );
  });

  it("rejects credential-bearing static query and header values", () => {
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        queryParams: { api_key: "plaintext-secret" },
      }),
    ).toContain(
      "Configure authentication query parameters through the Authentication section.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        headers: { Authorization: "plaintext-secret" },
      }),
    ).toContain(
      "Configure Authorization through the Authentication section so its value uses the encrypted API-key field.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        queryParams: { jwt: "plaintext-secret" },
      }),
    ).toContain(
      "Configure authentication query parameters through the Authentication section.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        headers: { "X-Session-Token": "plaintext-secret" },
      }),
    ).toContain(
      "Configure X-Session-Token through the Authentication section so its value uses the encrypted API-key field.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        headers: { "X-Client_Secret": "plaintext-secret" },
      }),
    ).toContain(
      "Configure X-Client_Secret through the Authentication section so its value uses the encrypted API-key field.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        queryParams: { "refresh_access-token": "plaintext-secret" },
      }),
    ).toContain(
      "Configure authentication query parameters through the Authentication section.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        initialization: {
          payload: { options: { api_key: "plaintext-secret" } },
        },
      }),
    ).toContain(
      "Initialization must be valid JSON no larger than 64 KiB and 12 levels deep, and must not contain credentials.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        auth: { type: "query", parameterName: "jwt" },
        queryParams: { jwt: "plaintext-secret" },
      }),
    ).toContain(
      "Configure authentication query parameters through the Authentication section.",
    );
  });

  it("rejects access-key names outside encrypted auth", () => {
    for (const name of [
      "X-Customer-Access-Key",
      "X-PrivateKey",
      "Cookie",
      "X-Webhook-Signature",
      "X-Provider-Passphrase",
      "PWD",
    ]) {
      expect(
        validateCustomWebSocketConfig({
          ...config(),
          headers: { [name]: "plaintext-secret" },
        }),
      ).toContain(
        `Configure ${name} through the Authentication section so its value uses the encrypted API-key field.`,
      );
    }
    for (const name of [
      "customer_access_key",
      "providerAccessKey",
      "sig",
      "X-Goog-Signature",
    ]) {
      expect(
        validateCustomWebSocketConfig({
          ...config(),
          queryParams: { [name]: "plaintext-secret" },
        }),
      ).toContain(
        "Configure authentication query parameters through the Authentication section.",
      );
    }
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        endpointUrl:
          "wss://speech.example.test/listen?access_key=plaintext-secret",
      }),
    ).toContain(
      "Use a valid wss:// endpoint. ws:// is allowed only for localhost.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        initialization: { payload: { accessKey: "plaintext-secret" } },
      }),
    ).toContain(
      "Initialization must be valid JSON no larger than 64 KiB and 12 levels deep, and must not contain credentials.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        initialization: { payload: { cookie: "session=plaintext-secret" } },
      }),
    ).toContain(
      "Initialization must be valid JSON no larger than 64 KiB and 12 levels deep, and must not contain credentials.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        endpointUrl:
          "wss://speech.example.test/listen?X-Goog-Signature=signed-url-secret",
      }),
    ).toContain(
      "Use a valid wss:// endpoint. ws:// is allowed only for localhost.",
    );
  });

  it("builds bearer and query auth only at connect time", () => {
    const bearer = buildCustomWebSocketConnectArgs(
      {
        ...config(),
        queryParams: { model: "{{model}}", lang: "{{language}}" },
      },
      "secret-token",
      context,
    );
    expect(bearer.url).toBe(
      "wss://speech.example.test/listen?model=model-x&lang=en",
    );
    expect(bearer.headers).toEqual({ Authorization: "Bearer secret-token" });
    expect(JSON.stringify(config())).not.toContain("secret-token");

    const queryAuth = buildCustomWebSocketConnectArgs(
      { ...config(), auth: { type: "query", parameterName: "token" } },
      "a+b/secret",
      context,
    );
    expect(new URL(queryAuth.url).searchParams.get("token")).toBe("a+b/secret");
    expect(queryAuth.headers).toEqual({});
  });

  it("exchanges the encrypted API key for a short-lived WebSocket token", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: { token: "short-lived-secret" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;
    const tokenConfig = {
      ...config(),
      auth: {
        type: "temporary-token" as const,
        tokenUrl: "https://api.deepgram.com/session-token",
        tokenPath: "data.token",
        tokenPayload: { model: "{{model}}", language: "{{language}}" },
        tokenTarget: "query" as const,
        parameterName: "session_token",
        timeoutMs: 5_000,
      },
    };

    const args = await resolveCustomWebSocketConnectArgs(
      tokenConfig,
      "long-lived-api-key",
      context,
      fetcher,
    );

    expect(fetcher).toHaveBeenCalledWith(
      "https://api.deepgram.com/session-token",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer long-lived-api-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: "model-x", language: "en" }),
        redirect: "error",
      }),
    );
    expect(new URL(args.url).searchParams.get("session_token")).toBe(
      "short-lived-secret",
    );
    expect(args.url).not.toContain("long-lived-api-key");
    expect(args.headers).toEqual({});
    expect(JSON.stringify(tokenConfig)).not.toContain("short-lived-secret");
  });

  it("times out a token response whose body read stalls after headers", async () => {
    let cancelCalled = false;
    const stalledBody = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelCalled = true;
        return new Promise<void>(() => undefined);
      },
    });
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(stalledBody, { status: 200 }),
      ) as unknown as typeof fetch;
    const tokenConfig = {
      ...config(),
      auth: {
        type: "temporary-token" as const,
        tokenUrl: "https://api.deepgram.com/session-token",
        tokenPath: "token",
        tokenPayload: {},
        tokenTarget: "bearer" as const,
        timeoutMs: 1_000,
      },
    };

    vi.useFakeTimers();
    try {
      const pending = resolveCustomWebSocketConnectArgs(
        tokenConfig,
        "long-lived-api-key",
        context,
        fetcher,
      );
      const timeoutAssertion = expect(pending).rejects.toThrow(
        "Short-lived token request timed out.",
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await timeoutAssertion;
      expect(cancelCalled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      description: "an oversized content-length response",
      status: 200,
      headers: new Headers({ "content-length": String(65 * 1_024) }),
      expectedError: "Token endpoint response exceeded 64 KiB.",
    },
    {
      description: "an unsuccessful response",
      status: 401,
      headers: new Headers(),
      expectedError: "Token endpoint returned HTTP 401.",
    },
  ])(
    "does not wait for stalled body cancellation when handling $description",
    async ({ status, headers, expectedError }) => {
      let cancelCalled = false;
      let resolveCancellation!: () => void;
      const cancellation = new Promise<void>((resolve) => {
        resolveCancellation = resolve;
      });
      const stalledBody = new ReadableStream<Uint8Array>({
        cancel: () => {
          cancelCalled = true;
          return cancellation;
        },
      });
      const fetcher = vi
        .fn()
        .mockResolvedValue(
          new Response(stalledBody, { status, headers }),
        ) as unknown as typeof fetch;
      const tokenConfig = {
        ...config(),
        auth: {
          type: "temporary-token" as const,
          tokenUrl: "https://api.deepgram.com/session-token",
          tokenPath: "token",
          tokenPayload: {},
          tokenTarget: "bearer" as const,
          timeoutMs: 5_000,
        },
      };

      const pending = resolveCustomWebSocketConnectArgs(
        tokenConfig,
        "long-lived-api-key",
        context,
        fetcher,
      );
      const settled = pending.then(
        () => ({ kind: "resolved" as const }),
        (error: unknown) => ({ kind: "rejected" as const, error }),
      );
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        settled,
        new Promise<{ kind: "stalled" }>((resolve) => {
          timeoutId = setTimeout(() => resolve({ kind: "stalled" }), 100);
        }),
      ]);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (outcome.kind === "stalled") {
        // Release the deliberately wedged mock so a regression fails cleanly.
        resolveCancellation();
        await pending.catch(() => undefined);
      }

      expect(outcome.kind).toBe("rejected");
      if (outcome.kind === "rejected") {
        expect(outcome.error).toMatchObject({ message: expectedError });
      }
      expect(cancelCalled).toBe(true);
    },
  );

  it("rejects a temporary-token issuer outside the approved HTTPS scope before making a request", async () => {
    const fetcher = vi.fn();
    const unsupportedConfig = {
      ...config(),
      auth: {
        type: "temporary-token" as const,
        tokenUrl: "https://auth.example.test/token",
        tokenPath: "token",
        tokenPayload: {},
        tokenTarget: "bearer" as const,
        timeoutMs: 5_000,
      },
    };

    expect(validateCustomWebSocketConfig(unsupportedConfig)).toContain(
      "The token URL must be HTTPS on a host in mausVoice's approved network policy. Use a supported provider's token endpoint.",
    );
    await expect(
      resolveCustomWebSocketConnectArgs(
        unsupportedConfig,
        "long-lived-api-key",
        context,
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toThrow(
      "The token URL must be HTTPS on a host in mausVoice's approved network policy. Use a supported provider's token endpoint.",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("bounds temporary-token response bodies before parsing them", async () => {
    const oversizedBody = new Uint8Array(64 * 1_024 + 1);
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(oversizedBody, { status: 200 }),
      ) as unknown as typeof fetch;
    const tokenConfig = {
      ...config(),
      auth: {
        type: "temporary-token" as const,
        tokenUrl: "https://api.deepgram.com/token",
        tokenPath: "token",
        tokenPayload: {},
        tokenTarget: "bearer" as const,
        timeoutMs: 5_000,
      },
    };

    await expect(
      resolveCustomWebSocketConnectArgs(
        tokenConfig,
        "long-lived-api-key",
        context,
        fetcher,
      ),
    ).rejects.toThrow("Token endpoint response exceeded 64 KiB.");
  });

  it("rejects insecure temporary-token endpoints before making a request", async () => {
    const fetcher = vi.fn();
    const unsupported = {
      ...config(),
      auth: {
        type: "temporary-token" as const,
        tokenUrl: "http://auth.example.test/token",
        tokenPath: "token",
        tokenPayload: {},
        tokenTarget: "bearer" as const,
        timeoutMs: 5_000,
      },
    };
    const issues = validateCustomWebSocketConfig(unsupported);

    expect(issues).toContain(
      "The token URL must be HTTPS on a host in mausVoice's approved network policy. Use a supported provider's token endpoint.",
    );
    await expect(
      resolveCustomWebSocketConnectArgs(
        unsupported,
        "long-lived-api-key",
        context,
        fetcher as unknown as typeof fetch,
      ),
    ).rejects.toThrow(
      "The token URL must be HTTPS on a host in mausVoice's approved network policy. Use a supported provider's token endpoint.",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects unsupported templates and duplicate authentication query keys", () => {
    expect(() =>
      buildCustomWebSocketConnectArgs(
        { ...config(), queryParams: { q: "{{applicationSecret}}" } },
        "secret",
        context,
      ),
    ).toThrow("Unsupported template variable");
    expect(() =>
      buildCustomWebSocketConnectArgs(
        {
          ...config(),
          queryParams: { model: "already-set" },
          auth: { type: "query", parameterName: "model" },
        },
        "secret",
        context,
      ),
    ).toThrow("authentication query parameter must be unique");
  });

  it("rejects finalization waits that exceed the app stop budget", () => {
    const finalization = {
      ...config().finalization,
      timeoutMs: 70_001,
    };
    expect(
      validateCustomWebSocketConfig({ ...config(), finalization }),
    ).toContain(
      "Finalization needs a JSON message or completion event and a 1,000 to 70,000 ms timeout.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        finalization: { ...finalization, timeoutMs: 70_000 },
      }),
    ).toEqual([]);
  });

  it("requires a completion signal when finalization sends no payload", () => {
    const withoutFinalizationMessage = {
      ...config(),
      finalization: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Local STT").finalization,
        payload: null,
        completionEventValue: "",
      },
      transcriptMapping: {
        ...DEFAULT_CUSTOM_WEBSOCKET_CONFIG("Local STT").transcriptMapping,
        completionEventValue: "",
      },
    };
    expect(validateCustomWebSocketConfig(withoutFinalizationMessage)).toContain(
      "Finalization needs a JSON message or completion event and a 1,000 to 70,000 ms timeout.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...withoutFinalizationMessage,
        transcriptMapping: {
          ...withoutFinalizationMessage.transcriptMapping,
          completionEventValue: "done",
        },
      }),
    ).toEqual([]);
  });

  it("skips absent initialization payloads but preserves explicit JSON values", () => {
    expect(shouldSendCustomInitialization(null)).toBe(false);
    expect(shouldSendCustomInitialization({})).toBe(false);
    expect(shouldSendCustomInitialization({ type: "start" })).toBe(true);
    expect(shouldSendCustomInitialization([])).toBe(true);
    expect(shouldSendCustomInitialization(false)).toBe(true);
  });

  it("rejects non-string JSON audio types and empty final event names", () => {
    const base = config();
    expect(
      validateCustomWebSocketConfig({
        ...base,
        audio: {
          ...base.audio,
          mode: "base64-json",
          jsonType: 12,
        } as never,
      }),
    ).toContain(
      "Base64 JSON audio needs a message type and a safe field path.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...base,
        transcriptMapping: {
          ...base.transcriptMapping,
          finalEventValue: "",
        },
      }),
    ).toContain("Final transcript event name cannot be empty.");
  });

  it("rejects missing and reserved JSON paths without throwing", () => {
    expect(parseJsonPath(undefined)).toBeNull();
    expect(parseJsonPath(null)).toBeNull();
    expect(parseJsonPath("type.audio")).toEqual(["type", "audio"]);
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        audio: {
          ...config().audio,
          mode: "base64-json",
          jsonType: "audio",
          jsonAudioPath: "type.data",
        },
      }),
    ).toContain(
      "Base64 JSON audio needs a message type and a safe field path.",
    );
  });

  it("accepts valid JSON near the exact serialized byte limit", () => {
    const payload = Array.from({ length: 128 }, () =>
      Array.from({ length: 64 }, () => true),
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        initialization: { payload },
      }),
    ).toEqual([]);
  });

  it("bounds rendered initialization size before expanding repeated templates", () => {
    const prompt = "p".repeat(4_096);
    const initialization = Array.from({ length: 129 }, () => "{{prompt}}").join(
      "",
    );
    expect(() =>
      renderStreamingJson({ message: initialization }, { ...context, prompt }),
    ).toThrow(
      "Rendered initialization exceeds the 256 KiB WebSocket message limit.",
    );
  });

  it("rejects control characters and non-ByteString static header values", () => {
    for (const value of ["safe\r\nX-Injected: yes", "non-ByteString-€"]) {
      expect(
        validateCustomWebSocketConfig({
          ...config(),
          headers: { "X-Custom": value },
        }),
      ).toContain("The X-Custom header value contains unsupported characters.");
    }
  });

  it("rejects invalid static header names and credential headers", () => {
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        headers: { "Bad Name": "x" },
      }),
    ).toContain(
      "The Bad Name header name must contain only HTTP token characters.",
    );
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        headers: { Authorization: "x" },
      }),
    ).toContain(
      "Configure Authorization through the Authentication section so its value uses the encrypted API-key field.",
    );
  });

  it("renders only approved variables in JSON data and rejects prototype paths", () => {
    expect(
      renderStreamingJson(
        {
          model: "{{model}}",
          audio: { rate: "{{sampleRate}}" },
          words: "{{keywords}}",
        },
        context,
      ),
    ).toEqual({
      model: "model-x",
      audio: { rate: "16000" },
      words: "Maus, Voice",
    });
    expect(parseJsonPath("data.transcript")).toEqual(["data", "transcript"]);
    expect(parseJsonPath("data.__proto__.text")).toBeNull();
    expect(
      getJsonPath({ data: { transcript: "ready" } }, "data.transcript"),
    ).toBe("ready");
    expect(getJsonPath({}, "constructor.prototype")).toBeUndefined();
  });

  it("creates arrays for numeric JSON audio path segments", () => {
    const encoded = encodeCustomAudioChunk(Float32Array.of(0), 16_000, {
      mode: "base64-json",
      encoding: "pcm_s16le",
      chunkDurationMs: 100,
      jsonType: "audio.append",
      jsonAudioPath: "data.0.audio",
    }) as string;

    expect(JSON.parse(encoded)).toMatchObject({
      type: "audio.append",
      data: [{ audio: "AAA=" }],
    });
  });

  it("rejects unsafe sparse-array indexes in base64 JSON audio paths", () => {
    const audioConfig = {
      mode: "base64-json" as const,
      encoding: "pcm_s16le" as const,
      chunkDurationMs: 100,
      jsonType: "audio.append",
      jsonAudioPath: "data.1025.audio",
    };
    expect(() =>
      encodeCustomAudioChunk(Float32Array.of(0), 16_000, audioConfig),
    ).toThrow("Base64 audio path is invalid.");
    expect(
      validateCustomWebSocketConfig({
        ...config(),
        audio: audioConfig,
      }),
    ).toContain(
      "Base64 JSON audio needs a message type and a safe field path.",
    );
  });

  it("encodes little-endian PCM16 and WAV or JSON-wrapped audio", () => {
    const samples = Float32Array.of(-1, 0, 1);
    const pcm = encodeCustomAudioChunk(samples, 16_000, {
      mode: "binary",
      encoding: "pcm_s16le",
      chunkDurationMs: 100,
      jsonType: "audio",
      jsonAudioPath: "audio",
    }) as Uint8Array;
    expect([...pcm]).toEqual([0, 128, 0, 0, 255, 127]);

    const wav = encodeCustomAudioChunk(samples, 16_000, {
      mode: "binary",
      encoding: "wav_pcm16",
      chunkDurationMs: 100,
      jsonType: "audio",
      jsonAudioPath: "audio",
    }) as Uint8Array;
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.slice(8, 12))).toBe("WAVE");
    expect(wav.byteLength).toBe(50);

    const json = encodeCustomAudioChunk(samples, 16_000, {
      mode: "base64-json",
      encoding: "pcm_s16le",
      chunkDurationMs: 100,
      jsonType: "audio.append",
      jsonAudioPath: "data.audio",
    }) as string;
    const message = JSON.parse(json) as {
      type: string;
      data: { audio: string };
    };
    expect(message.type).toBe("audio.append");
    expect(
      Array.from(atob(message.data.audio)).map((c) => c.charCodeAt(0)),
    ).toEqual([0, 128, 0, 0, 255, 127]);
  });
});

const limitsContext = {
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
      renderStreamingJson("a".repeat(262_142), limitsContext),
    ).not.toThrow();
    expect(() =>
      renderStreamingJson("a".repeat(262_143), limitsContext),
    ).toThrow(/256 KiB/);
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
