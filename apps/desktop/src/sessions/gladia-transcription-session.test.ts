import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendAudio: vi.fn(),
  finalize: vi.fn().mockResolvedValue("final transcript"),
  cleanup: vi.fn(),
  warning: vi.fn(),
  getWarnings: vi.fn(() => [] as string[]),
  createSession: vi.fn(),
  sessionOptions: null as null | {
    onReady?: () => void;
    onConnectionInterrupted?: () => void;
    onFinalSegment?: (segment: string) => void;
  },
}));

vi.mock("@maus-inc/voice-ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@maus-inc/voice-ai")>()),
  convertFloat32ToPCM16: (samples: Float32Array) =>
    new Int16Array(samples.length).buffer,
  createGladiaStreamingSession: (options: {
    onReady?: () => void;
    onConnectionInterrupted?: () => void;
    onFinalSegment?: (segment: string) => void;
  }) => {
    mocks.sessionOptions = options;
    return mocks.createSession();
  },
  normalizeGladiaModel: (model: string | null) =>
    model === "solaria-1" ? model : "solaria-1",
}));

vi.mock("../actions/transcribe.actions", () => ({
  transcribeAudio: vi.fn(),
}));

vi.mock("../store", () => ({
  getAppState: () => ({}),
}));

vi.mock("../utils/user.utils", () => ({
  loadMyEffectiveDictationLanguage: vi.fn().mockResolvedValue("en-US"),
}));

vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    error: vi.fn(),
    info: vi.fn(),
    verbose: vi.fn(),
    warning: mocks.warning,
  }),
}));

vi.mock("../utils/prompt.utils", () => ({
  collectDictionaryEntries: () => ({ sources: [], replacements: [] }),
}));

import { GladiaTranscriptionSession } from "./gladia-transcription-session";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";
import { transcribeAudio } from "../actions/transcribe.actions";

beforeEach(() => {
  mocks.sessionOptions = null;
  mocks.sendAudio.mockClear();
  mocks.finalize.mockClear();
  mocks.cleanup.mockClear();
  mocks.warning.mockClear();
  mocks.getWarnings.mockClear();
  vi.mocked(transcribeAudio).mockReset();
  mocks.createSession.mockReset().mockReturnValue({
    sendAudio: mocks.sendAudio,
    finalize: mocks.finalize,
    cleanup: mocks.cleanup,
    getWarnings: mocks.getWarnings,
  });
});

describe("GladiaTranscriptionSession", () => {
  it("buffers audio until the validated live session is ready", async () => {
    const session = new GladiaTranscriptionSession("key", "solaria-1");
    const onSegment = vi.fn();
    session.setInterimResultCallback(onSegment);

    const started = session.onRecordingStart(16000);
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    session.writeAudioChunk(new Float32Array(320).fill(0.25));
    expect(mocks.sendAudio).not.toHaveBeenCalled();

    mocks.sessionOptions?.onReady?.();
    await started;
    expect(mocks.sendAudio).toHaveBeenCalledOnce();
    expect(mocks.sendAudio.mock.calls[0]?.[0]).toBeInstanceOf(ArrayBuffer);

    mocks.sessionOptions?.onConnectionInterrupted?.();
    session.writeAudioChunk(new Float32Array(320).fill(0.25));
    expect(mocks.sendAudio).toHaveBeenCalledOnce();
    mocks.sessionOptions?.onReady?.();
    expect(mocks.sendAudio).toHaveBeenCalledTimes(2);

    mocks.sessionOptions?.onFinalSegment?.("committed");
    expect(onSegment).toHaveBeenCalledWith("committed");
  });

  it("finalizes a startup batch fallback from the captured waveform", async () => {
    mocks.createSession.mockImplementationOnce(() => {
      throw new Error("Connect startup failed");
    });
    vi.mocked(transcribeAudio).mockResolvedValue({
      rawTranscript: "recovered from stop audio",
      metadata: {},
      warnings: [],
    } as never);
    const session = new GladiaTranscriptionSession("key", "solaria-1");
    const options = {
      transcriptionPrefsSnapshot: {
        mode: "api" as const,
        provider: "gladia" as const,
        apiKeyId: "gladia-key",
        apiKeyValue: "key",
        transcriptionModel: "solaria-1",
        warnings: [],
      },
    };
    await session.onRecordingStart(16_000, undefined, options);

    expect(session.usesCapturedAudioForFinalize).toBe(true);
    const audio = {
      samples: new Float32Array(16_000).fill(0.2),
      sampleRate: 16_000,
    };
    await expect(session.finalize(audio, options)).resolves.toMatchObject({
      rawTranscript: "recovered from stop audio",
    });
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ samples: audio.samples, sampleRate: 16_000 }),
    );
    expect(session.usesCapturedAudioForFinalize).toBe(false);
  });

  it("returns the provider result and exposes a pause-safe 179-minute cap", async () => {
    const session = new GladiaTranscriptionSession("key", "solaria-1");
    const started = session.onRecordingStart(16000);
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await started;

    expect(session.getMaximumRecordingDurationMs()).toBe(179 * 60 * 1000);
    const result = await session.finalize({
      samples: new Float32Array(0),
      sampleRate: 16000,
    });
    expect(result).toMatchObject({
      rawTranscript: "final transcript",
      metadata: {
        inferenceDevice: "API • Gladia (Streaming)",
        modelSize: "solaria-1",
        transcriptionMode: "api",
      },
      warnings: [],
    });
    expect(mocks.finalize).toHaveBeenCalledOnce();
    expect(mocks.cleanup).toHaveBeenCalledOnce();
  });

  it("records Gladia's normalized model for an unsupported persisted value", async () => {
    const session = new GladiaTranscriptionSession("key", "retired-model");
    const started = session.onRecordingStart(16000);
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await started;

    const result = await session.finalize({
      samples: new Float32Array(0),
      sampleRate: 16000,
    });

    // createGladiaStreamingSession normalizes the actual wire request. History
    // must describe that effective model rather than the stale value.
    expect(result.metadata.modelSize).toBe("solaria-1");
  });

  it("hands locally buffered reconnect audio to the SDK before finalizing", async () => {
    const session = new GladiaTranscriptionSession("key", "solaria-1");
    const started = session.onRecordingStart(16000);
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await started;
    mocks.sessionOptions?.onConnectionInterrupted?.();
    session.writeAudioChunk(new Float32Array(320).fill(0.25));
    expect(mocks.sendAudio).not.toHaveBeenCalled();

    await session.finalize({
      samples: new Float32Array(0),
      sampleRate: 16000,
    });

    expect(mocks.sendAudio).toHaveBeenCalledOnce();
    expect(mocks.finalize).toHaveBeenCalledOnce();
    expect(mocks.cleanup).toHaveBeenCalledOnce();
  });

  it("falls back to Gladia batch transcription when Connect setup fails", async () => {
    mocks.createSession.mockImplementationOnce(() => {
      throw new Error("connect setup failed");
    });
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "Recovered with batch.",
      sanitizedTranscript: "Recovered with batch.",
      warnings: [],
      metadata: {},
    });
    const session = new GladiaTranscriptionSession("key", "solaria-1");
    const options = {
      dictationLanguage: "fr-FR",
      transcriptionPrefsSnapshot: {
        mode: "api" as const,
        provider: "gladia" as const,
        apiKeyId: "gladia-key",
        apiKeyValue: "key",
        transcriptionModel: "solaria-1",
        warnings: [],
      },
    };
    await session.onRecordingStart(16_000, undefined, options);

    expect(session.supportsStreaming()).toBe(false);
    session.writeAudioChunk(new Float32Array(1_600).fill(0.25), 0);
    const result = await session.finalize(
      { samples: new Float32Array(1_600).fill(0.25), sampleRate: 16_000 },
      options,
    );

    expect(transcribeAudio).toHaveBeenCalled();
    expect(result.rawTranscript).toBe("Recovered with batch.");
    expect(result.warnings).toContain(
      "Gladia Connect streaming could not start, so this recording used its batch transcription route.",
    );
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ dictationLanguage: "fr-FR" }),
    );
  });

  it("recovers an empty unconfirmed Connect result with the captured Gladia batch route", async () => {
    mocks.finalize.mockResolvedValueOnce("");
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "Recovered complete transcript.",
      sanitizedTranscript: "Recovered complete transcript.",
      warnings: [],
      metadata: {},
    });
    const prefs = {
      mode: "api" as const,
      provider: "gladia" as const,
      apiKeyId: "take-gladia-key",
      apiKeyValue: "gladia-take-secret",
      transcriptionModel: "solaria-1",
      warnings: [],
    };
    const session = new GladiaTranscriptionSession(
      "gladia-take-secret",
      "solaria-1",
    );
    const options = { transcriptionPrefsSnapshot: prefs };
    const startup = session.onRecordingStart(16_000, undefined, options);
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await startup;

    const result = await session.finalize({
      samples: new Float32Array(1_600).fill(0.2),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("Recovered complete transcript.");
    expect(result.warnings).toContain(
      "Gladia Realtime did not confirm a complete transcript; the same provider's batch route was tried.",
    );
    expect(transcribeAudio).toHaveBeenCalledWith(
      expect.objectContaining({ transcriptionPrefsSnapshot: prefs }),
    );
  });

  it("recovers a nonempty unconfirmed stream and emits only the missing tail", async () => {
    mocks.finalize.mockResolvedValueOnce("opening words");
    mocks.getWarnings.mockReturnValueOnce([
      "Gladia finalization timed out; using finalized text received so far.",
    ]);
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "opening words through the end",
      sanitizedTranscript: "opening words through the end",
      warnings: [],
      metadata: {},
    });
    const prefs = {
      mode: "api" as const,
      provider: "gladia" as const,
      apiKeyId: "gladia-key",
      apiKeyValue: "key",
      transcriptionModel: null,
      warnings: [],
    };
    const session = new GladiaTranscriptionSession("key", "solaria-1");
    const segments: string[] = [];
    session.setInterimResultCallback((segment) => segments.push(segment));
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: prefs,
    });
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await startup;
    mocks.sessionOptions?.onFinalSegment?.("opening words");

    const result = await session.finalize({
      samples: new Float32Array(1_600).fill(0.2),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("opening words through the end");
    expect(result.warnings).toContain(
      "Gladia Realtime did not confirm a complete transcript; the same provider's batch route was tried.",
    );
    expect(transcribeAudio).toHaveBeenCalledOnce();
    expect(segments).toEqual(["opening words", "through the end"]);
  });

  it("recovers an unconfirmed stream from the SDK settlement with no warning", async () => {
    // The gate must read the SDK's settlement, not the warning text. With a
    // timed-out settlement and no warning at all, this stream is unconfirmed
    // and the batch route still has to run.
    mocks.createSession.mockReturnValueOnce({
      sendAudio: mocks.sendAudio,
      finalize: mocks.finalize,
      cleanup: mocks.cleanup,
      getWarnings: mocks.getWarnings,
      getSettlement: () => "timeout" as const,
    });
    vi.mocked(transcribeAudio).mockResolvedValueOnce({
      rawTranscript: "opening words through the end",
      sanitizedTranscript: "opening words through the end",
      warnings: [],
      metadata: {},
    });
    const prefs = {
      mode: "api" as const,
      provider: "gladia" as const,
      apiKeyId: "gladia-key",
      apiKeyValue: "key",
      transcriptionModel: null,
      warnings: [],
    };
    const session = new GladiaTranscriptionSession("key", "solaria-1");
    const segments: string[] = [];
    session.setInterimResultCallback((segment) => segments.push(segment));
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: prefs,
    });
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await startup;
    mocks.sessionOptions?.onFinalSegment?.("opening words");

    const result = await session.finalize({
      samples: new Float32Array(1_600).fill(0.2),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("opening words through the end");
    expect(result.warnings).toContain(
      "Gladia Realtime did not confirm a complete transcript; the same provider's batch route was tried.",
    );
    expect(transcribeAudio).toHaveBeenCalledOnce();
    expect(segments).toContain("through the end");
  });

  it("keeps empty-stream recovery inside the original stop deadline", async () => {
    vi.useFakeTimers();
    mocks.finalize.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve(""), 20_000);
        }),
    );
    vi.mocked(transcribeAudio).mockReturnValueOnce(
      new Promise(() => undefined) as never,
    );
    const prefs = {
      mode: "api" as const,
      provider: "gladia" as const,
      apiKeyId: "take-gladia-key",
      apiKeyValue: "gladia-take-secret",
      transcriptionModel: "solaria-1",
      warnings: [],
    };
    const session = new GladiaTranscriptionSession("gladia-take-secret", null);
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: prefs,
    });
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await startup;

    const finalizing = session.finalize({
      samples: new Float32Array(1_600),
      sampleRate: 16_000,
    });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(transcribeAudio).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(
      FINALIZATION_BOUNDS.outerMs -
        FINALIZATION_BOUNDS.recoveryReturnReserveMs -
        20_000,
    );

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: null,
      warnings: expect.arrayContaining([
        expect.stringContaining("batch recovery exceeded its time budget"),
      ]),
    });
    vi.useRealTimers();
  });

  it("does not start paid batch recovery after cancellation during live finalization", async () => {
    let resolveLiveFinalize!: (transcript: string) => void;
    mocks.finalize.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveLiveFinalize = resolve;
        }),
    );
    const prefs = {
      mode: "api" as const,
      provider: "gladia" as const,
      apiKeyId: "take-gladia-key",
      apiKeyValue: "gladia-take-secret",
      transcriptionModel: "solaria-1",
      warnings: [],
    };
    const session = new GladiaTranscriptionSession("gladia-take-secret", null);
    const startup = session.onRecordingStart(16_000, undefined, {
      transcriptionPrefsSnapshot: prefs,
    });
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.sessionOptions?.onReady?.();
    await startup;

    const finalizing = session.finalize({
      samples: new Float32Array(1_600),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(mocks.finalize).toHaveBeenCalledOnce());
    session.cancel();
    resolveLiveFinalize("");

    await expect(finalizing).resolves.toMatchObject({ rawTranscript: null });
    expect(transcribeAudio).not.toHaveBeenCalled();
  });

  it("unblocks startup and contains SDK cleanup errors", async () => {
    const session = new GladiaTranscriptionSession("key", null);
    const started = session.onRecordingStart(16000);
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    mocks.cleanup.mockImplementationOnce(() => {
      throw new Error("SDK cleanup failed");
    });

    expect(() => session.cleanup()).not.toThrow();
    await expect(started).resolves.toBeUndefined();
    session.writeAudioChunk(new Float32Array(320).fill(0.25));

    expect(mocks.cleanup).toHaveBeenCalledOnce();
    expect(mocks.sendAudio).not.toHaveBeenCalled();
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining("Gladia cleanup failed: SDK cleanup failed"),
    );
  });

  it("cleans buffers and the SDK session idempotently during startup", async () => {
    const session = new GladiaTranscriptionSession("key", null);
    const started = session.onRecordingStart(16000);
    await vi.waitFor(() => expect(mocks.sessionOptions).not.toBeNull());
    session.cleanup();
    session.cleanup();
    await expect(started).resolves.toBeUndefined();

    expect(mocks.cleanup).toHaveBeenCalledOnce();
  });
});
