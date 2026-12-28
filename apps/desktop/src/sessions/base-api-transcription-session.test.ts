import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  batchStartup: vi.fn(),
  batchFinalize: vi.fn(),
  batchInstances: [] as Array<{
    cleanup: ReturnType<typeof vi.fn>;
    onRecordingStart: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("./batch-transcription-session", () => ({
  BatchTranscriptionSession: class {
    cleanup = vi.fn();
    onRecordingStart = vi.fn((...args: unknown[]) =>
      mocks.batchStartup(...args),
    );
    finalize = vi.fn((...args: unknown[]) => mocks.batchFinalize(...args));
    writeAudioChunk = vi.fn();

    constructor() {
      mocks.batchInstances.push(this);
    }
  },
}));

vi.mock("../repos/transcription-capabilities", () => ({
  supportsBatchTranscription: () => true,
}));

import {
  BaseApiTranscriptionSession,
  type BaseApiStreamSession,
} from "./base-api-transcription-session";
import type { FinalizationOutcome } from "./streaming-session.utils";
import { FINALIZATION_BOUNDS } from "./finalization-bounds";

class TestTranscriptionSession extends BaseApiTranscriptionSession {
  constructor() {
    super({ providerLabel: "Deepgram", inferenceDevice: "api" });
  }

  async onRecordingStart(): Promise<void> {}

  begin(): Promise<void> {
    return this.beginWith(async () => {
      throw new Error("realtime startup failed");
    });
  }

  beginWith(startRealtime: () => Promise<void>): Promise<void> {
    return this.startRealtimeWithBatchFallback(
      startRealtime,
      16_000,
      undefined,
      {
        transcriptionPrefsSnapshot: {
          mode: "api",
          provider: "deepgram",
          apiKeyId: "key-id",
          apiKeyValue: "test-key",
          transcriptionModel: null,
          warnings: [],
        },
      },
    );
  }

  setStreamSession(session: BaseApiStreamSession): void {
    this.streamSession = session;
  }

  supportsStreaming(): boolean {
    return true;
  }

  get hasBatchFallback(): boolean {
    return this.isUsingBatchFallback;
  }

  deliverInterim(text: string): void {
    this.emitInterimResult(text);
  }
}

describe("BaseApiTranscriptionSession startup fallback lifecycle", () => {
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    mocks.batchStartup.mockReset().mockResolvedValue(undefined);
    mocks.batchFinalize.mockReset().mockResolvedValue({
      rawTranscript: null,
      metadata: {},
      warnings: [],
    });
    mocks.batchInstances.length = 0;
  });

  it("advertises captured-audio finalization only while the startup batch fallback is active", async () => {
    const session = new TestTranscriptionSession();

    expect(session.usesCapturedAudioForFinalize).toBe(false);
    await session.begin();
    expect(session.usesCapturedAudioForFinalize).toBe(true);

    session.cleanup();
    expect(session.usesCapturedAudioForFinalize).toBe(false);
  });

  it("does not publish a batch fallback if cleanup occurs during its startup", async () => {
    let resolveStartup!: () => void;
    mocks.batchStartup.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveStartup = resolve;
      }),
    );
    const session = new TestTranscriptionSession();

    const startup = session.begin();
    await vi.waitFor(() => {
      expect(mocks.batchInstances).toHaveLength(1);
      expect(mocks.batchInstances[0]?.onRecordingStart).toHaveBeenCalled();
    });

    session.cleanup();
    resolveStartup();

    await expect(startup).rejects.toThrow(
      "Transcription session was cleaned up during startup",
    );
    expect(mocks.batchInstances[0]?.cleanup).toHaveBeenCalledOnce();
    expect(session.hasBatchFallback).toBe(false);
  });

  it("retains the partial stream result when same-provider batch recovery exceeds its budget", async () => {
    vi.useFakeTimers();
    mocks.batchFinalize.mockReturnValue(new Promise(() => undefined));
    const session = new TestTranscriptionSession();
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(async () => ({
        transcript: "partial transcript",
        settlement: "timeout" as const,
      })),
    });
    await session.beginWith(async () => undefined);

    const finalizing = session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(
      FINALIZATION_BOUNDS.outerMs - FINALIZATION_BOUNDS.recoveryReturnReserveMs,
    );

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "partial transcript",
      warnings: expect.arrayContaining([
        expect.stringContaining("same provider's batch route was tried"),
        expect.stringContaining("batch recovery exceeded its time budget"),
      ]),
    });
    expect(mocks.batchInstances[0]?.cleanup).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("bounds batch recovery startup by the same remaining stop deadline", async () => {
    vi.useFakeTimers();
    mocks.batchStartup.mockReturnValue(new Promise(() => undefined));
    const session = new TestTranscriptionSession();
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(
        () =>
          new Promise<FinalizationOutcome>((resolve) => {
            setTimeout(
              () =>
                resolve({
                  transcript: "partial transcript",
                  settlement: "timeout",
                }),
              15_000,
            );
          }),
      ),
    });
    await session.beginWith(async () => undefined);

    const finalizing = session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(
      FINALIZATION_BOUNDS.outerMs -
        FINALIZATION_BOUNDS.recoveryReturnReserveMs -
        15_000,
    );

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "partial transcript",
      warnings: expect.arrayContaining([
        expect.stringContaining("same provider's batch route was tried"),
        expect.stringContaining("batch recovery exceeded its time budget"),
      ]),
    });
    expect(mocks.batchInstances[0]?.cleanup).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("cancels a pending recovery deadline when the session is cleaned up", async () => {
    mocks.batchStartup.mockReturnValue(new Promise(() => undefined));
    const session = new TestTranscriptionSession();
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(async () => ({
        transcript: "partial transcript",
        settlement: "timeout" as const,
      })),
    });
    await session.beginWith(async () => undefined);

    const finalizing = session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(mocks.batchInstances).toHaveLength(1));

    session.cancel();

    const result = await finalizing;
    expect(result.rawTranscript).toBe("partial transcript");
    expect(
      result.warnings.some((warning) =>
        warning.includes("batch recovery exceeded its time budget"),
      ),
    ).toBe(false);
    expect(mocks.batchInstances[0]?.cleanup).toHaveBeenCalledOnce();
  });

  it("budgets batch recovery from the start of streaming finalization", async () => {
    vi.useFakeTimers();
    mocks.batchFinalize.mockReturnValue(new Promise(() => undefined));
    const session = new TestTranscriptionSession();
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(
        () =>
          new Promise<FinalizationOutcome>((resolve) => {
            setTimeout(
              () =>
                resolve({
                  transcript: "partial transcript",
                  settlement: "timeout",
                }),
              15_000,
            );
          }),
      ),
    });
    await session.beginWith(async () => undefined);

    const finalizing = session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(
      FINALIZATION_BOUNDS.outerMs -
        FINALIZATION_BOUNDS.recoveryReturnReserveMs -
        15_000,
    );

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "partial transcript",
      warnings: expect.arrayContaining([
        expect.stringContaining("same provider's batch route was tried"),
        expect.stringContaining("batch recovery exceeded its time budget"),
      ]),
    });
    expect(mocks.batchInstances[0]?.cleanup).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it("delivers only the unrepeated suffix without duplicating the insertion separator", async () => {
    mocks.batchFinalize.mockResolvedValue({
      rawTranscript: "Hello world",
      metadata: { transcriptionMode: "api" },
      warnings: [],
    });
    const session = new TestTranscriptionSession();
    const onInterim = vi.fn();
    session.setInterimResultCallback(onInterim);
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(async () => ({
        transcript: "Hello",
        settlement: "timeout" as const,
      })),
    });
    await session.beginWith(async () => undefined);
    session.deliverInterim("Hello");

    const result = await session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("Hello world");
    expect(onInterim.mock.calls.map(([text]) => text)).toEqual([
      "Hello",
      "world",
    ]);
    expect(
      result.warnings.some((warning) =>
        warning.includes("recovered transcript differs"),
      ),
    ).toBe(false);
    expect(mocks.batchInstances[0]?.cleanup).toHaveBeenCalledOnce();
  });

  it("keeps adjacent interim chunks separate so recovery reconciles instead of conflicting", async () => {
    mocks.batchFinalize.mockResolvedValue({
      rawTranscript: "Hello world",
      metadata: { transcriptionMode: "api" },
      warnings: [],
    });
    const session = new TestTranscriptionSession();
    const onInterim = vi.fn();
    session.setInterimResultCallback(onInterim);
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(async () => ({
        transcript: "Hello",
        settlement: "timeout" as const,
      })),
    });
    await session.beginWith(async () => undefined);
    session.deliverInterim("Hello");
    session.deliverInterim("world");

    const result = await session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("Hello world");
    expect(
      result.warnings.some((warning) =>
        warning.includes("recovered transcript differs"),
      ),
    ).toBe(false);
  });

  it("delivers the full recovered result when the stream result was never emitted", async () => {
    mocks.batchFinalize.mockResolvedValue({
      rawTranscript: "Hello world",
      metadata: { transcriptionMode: "api" },
      warnings: [],
    });
    const session = new TestTranscriptionSession();
    const onInterim = vi.fn();
    session.setInterimResultCallback(onInterim);
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(async () => ({
        transcript: "Hello",
        settlement: "timeout" as const,
      })),
    });
    await session.beginWith(async () => undefined);

    const result = await session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("Hello world");
    expect(onInterim).toHaveBeenCalledExactlyOnceWith("Hello world");
  });

  it("does not start batch recovery when cleanup closes the turn during live finalization", async () => {
    let resolveLiveFinalization!: (result: FinalizationOutcome) => void;
    const liveFinalize = vi.fn(
      () =>
        new Promise<FinalizationOutcome>((resolve) => {
          resolveLiveFinalization = resolve;
        }),
    );
    const onRecoverySettled = vi.fn();
    const session = new TestTranscriptionSession();
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: liveFinalize,
      onRecoverySettled,
    });
    await session.beginWith(async () => undefined);

    const finalizing = session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(liveFinalize).toHaveBeenCalledOnce());

    session.cleanup();
    resolveLiveFinalization({
      transcript: "partial transcript",
      settlement: "timeout",
    });

    await expect(finalizing).resolves.toMatchObject({
      rawTranscript: "partial transcript",
    });
    expect(mocks.batchInstances).toHaveLength(0);
    expect(mocks.batchStartup).not.toHaveBeenCalled();
    expect(mocks.batchFinalize).not.toHaveBeenCalled();
    expect(onRecoverySettled).toHaveBeenCalledExactlyOnceWith("cancelled");
  });

  it("does not deliver a recovered transcript after session cleanup", async () => {
    let resolveRecovery!: (result: {
      rawTranscript: string;
      metadata: { transcriptionMode: "api" };
      warnings: string[];
    }) => void;
    mocks.batchFinalize.mockReturnValue(
      new Promise((resolve) => {
        resolveRecovery = resolve;
      }),
    );
    const session = new TestTranscriptionSession();
    const onInterim = vi.fn();
    session.setInterimResultCallback(onInterim);
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(async () => ({
        transcript: "Hello",
        settlement: "timeout" as const,
      })),
    });
    await session.beginWith(async () => undefined);

    const finalizing = session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });
    await vi.waitFor(() => expect(mocks.batchFinalize).toHaveBeenCalledOnce());
    session.cleanup();
    resolveRecovery({
      rawTranscript: "Hello world",
      metadata: { transcriptionMode: "api" },
      warnings: [],
    });

    await expect(finalizing).resolves.toMatchObject({ rawTranscript: "Hello" });
    expect(onInterim).not.toHaveBeenCalled();
  });

  it("keeps conflicting batch recovery in History without replaying over inserted text", async () => {
    mocks.batchFinalize.mockResolvedValue({
      rawTranscript: "Different replacement",
      metadata: { transcriptionMode: "api" },
      warnings: [],
    });
    const session = new TestTranscriptionSession();
    const onInterim = vi.fn();
    session.setInterimResultCallback(onInterim);
    session.setStreamSession({
      cleanup: vi.fn(),
      finalize: vi.fn(async () => ({
        transcript: "Inserted prefix",
        settlement: "timeout" as const,
      })),
    });
    await session.beginWith(async () => undefined);
    session.deliverInterim("Inserted prefix");

    const result = await session.finalize({
      samples: new Float32Array(16_000),
      sampleRate: 16_000,
    });

    expect(result.rawTranscript).toBe("Different replacement");
    expect(onInterim).toHaveBeenCalledExactlyOnceWith("Inserted prefix");
    expect(result.warnings).toContain(
      "The recovered transcript differs from text already inserted; it was saved in History but not replayed. Use History's copy action if you need to replace the inserted text.",
    );
  });

  it("cleans up a realtime session that resolves after cancellation", async () => {
    let resolveRealtime!: () => void;
    const realtimeStartup = new Promise<void>((resolve) => {
      resolveRealtime = resolve;
    });
    const streamCleanup = vi.fn();
    const session = new TestTranscriptionSession();

    const startup = session.beginWith(async () => {
      await realtimeStartup;
      session.setStreamSession({
        cleanup: streamCleanup,
        finalize: vi.fn(async () => ({
          transcript: "",
          settlement: "confirmed" as const,
        })),
      });
    });
    await Promise.resolve();
    session.cleanup();
    resolveRealtime();

    await expect(startup).rejects.toThrow(
      "Transcription session was cleaned up during startup",
    );
    expect(streamCleanup).toHaveBeenCalledOnce();
    expect(mocks.batchInstances).toHaveLength(0);
  });
});
