import { describe, expect, it, vi } from "vitest";
import type { TranscriptionSession } from "../types/transcription-session.types";
import {
  getLiveProviderStartupTimeoutMs,
  LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
  MAX_LIVE_PROVIDER_STARTUP_TIMEOUT_MS,
  startLiveProviderSession,
} from "./provider-startup.utils";
import { DEFAULT_CUSTOM_WEBSOCKET_CONFIG } from "../utils/custom-streaming.utils";

const pendingSession = (
  onRecordingStart: TranscriptionSession["onRecordingStart"],
) => ({ onRecordingStart }) as TranscriptionSession;

describe("live provider startup", () => {
  it("uses a 15-second startup budget for providers without custom timing", () => {
    expect(LIVE_PROVIDER_STARTUP_TIMEOUT_MS).toBe(15_000);
    expect(getLiveProviderStartupTimeoutMs()).toBe(15_000);
  });

  it("keeps a readiness allowance after the OpenAI Realtime connection timeout", () => {
    const config = {
      protocol: "openai-realtime" as const,
      endpointUrl: "wss://api.example.test/realtime",
      model: "gpt-realtime",
      sampleRate: 24_000 as const,
      auth: { type: "none" as const },
      connectionTimeoutMs: 1_000,
    };
    expect(
      getLiveProviderStartupTimeoutMs({
        transcriptionPrefsSnapshot: {
          mode: "api",
          provider: "custom-websocket",
          apiKeyId: "custom-key",
          apiKeyValue: "secret",
          transcriptionModel: null,
          customStreamingConfig: config,
          warnings: [],
        },
      }),
    ).toBe(16_000);
  });

  it("budgets custom connection, initialization, readiness, and retry phases", () => {
    const config = DEFAULT_CUSTOM_WEBSOCKET_CONFIG();
    expect(
      getLiveProviderStartupTimeoutMs({
        transcriptionPrefsSnapshot: {
          mode: "api",
          provider: "custom-websocket",
          apiKeyId: "custom-key",
          apiKeyValue: "secret",
          transcriptionModel: null,
          customStreamingConfig: config,
          warnings: [],
        },
      }),
    ).toBe(30_000);

    config.connectionTimeoutMs = 60_000;
    config.reconnect = { maxAttempts: 5, delayMs: 10_000 };
    config.auth = {
      type: "temporary-token",
      tokenUrl: "https://api.example.test/token",
      tokenPath: "token",
      tokenPayload: {},
      tokenTarget: "bearer",
      timeoutMs: 60_000,
    };
    expect(
      getLiveProviderStartupTimeoutMs({
        transcriptionPrefsSnapshot: {
          mode: "api",
          provider: "custom-websocket",
          apiKeyId: "custom-key",
          apiKeyValue: "secret",
          transcriptionModel: null,
          customStreamingConfig: config,
          warnings: [],
        },
      }),
    ).toBe(MAX_LIVE_PROVIDER_STARTUP_TIMEOUT_MS);
  });

  it("aborts the provider operation when startup times out", async () => {
    const controller = new AbortController();
    const onRecordingStart = vi.fn(() => new Promise<void>(() => undefined));

    await expect(
      startLiveProviderSession({
        session: pendingSession(onRecordingStart),
        sampleRate: 16_000,
        controller,
        timeoutMs: 5,
      }),
    ).rejects.toThrow(
      "Live transcription provider startup timed out after 5ms",
    );

    expect(onRecordingStart).toHaveBeenCalledWith(16_000, controller.signal);
    expect(controller.signal.aborted).toBe(true);
    expect(controller.signal.reason).toMatchObject({ name: "TimeoutError" });
  });

  it("passes the recording language snapshot into provider startup", async () => {
    const controller = new AbortController();
    const onRecordingStart = vi.fn().mockResolvedValue(undefined);
    const options = { dictationLanguage: "fr-FR" };

    await startLiveProviderSession({
      session: pendingSession(onRecordingStart),
      sampleRate: 16_000,
      controller,
      options,
    });

    expect(onRecordingStart).toHaveBeenCalledWith(
      16_000,
      controller.signal,
      options,
    );
  });

  it("returns as soon as the provider reports startup readiness", async () => {
    const controller = new AbortController();
    const onRecordingStart = vi.fn().mockResolvedValue(undefined);

    await expect(
      startLiveProviderSession({
        session: pendingSession(onRecordingStart),
        sampleRate: 16_000,
        controller,
        timeoutMs: 100,
      }),
    ).resolves.toBeUndefined();

    expect(controller.signal.aborted).toBe(false);
  });

  it("settles promptly when the provider ignores caller cancellation", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Dictation canceled", "AbortError");
    const onRecordingStart = vi.fn(() => new Promise<void>(() => undefined));
    const startup = startLiveProviderSession({
      session: pendingSession(onRecordingStart),
      sampleRate: 16_000,
      controller,
      timeoutMs: 10_000,
    });
    const rejected = expect(startup).rejects.toBe(reason);

    controller.abort(reason);

    await rejected;
    expect(onRecordingStart).toHaveBeenCalledOnce();
  });

  it("removes the abort listener when provider startup throws synchronously", async () => {
    const controller = new AbortController();
    const error = new Error("provider setup failed");
    const onRecordingStart = vi.fn(() => {
      throw error;
    });
    const removeEventListener = vi.spyOn(
      controller.signal,
      "removeEventListener",
    );

    await expect(
      startLiveProviderSession({
        session: pendingSession(onRecordingStart),
        sampleRate: 16_000,
        controller,
      }),
    ).rejects.toBe(error);

    expect(onRecordingStart).toHaveBeenCalledOnce();
    expect(removeEventListener).toHaveBeenCalledWith(
      "abort",
      expect.any(Function),
    );
  });

  it("does not start the provider when the controller is already aborted", async () => {
    const controller = new AbortController();
    const reason = new Error("already canceled");
    controller.abort(reason);
    const onRecordingStart = vi.fn().mockResolvedValue(undefined);

    await expect(
      startLiveProviderSession({
        session: pendingSession(onRecordingStart),
        sampleRate: 16_000,
        controller,
      }),
    ).rejects.toBe(reason);
    expect(onRecordingStart).not.toHaveBeenCalled();
  });
});
