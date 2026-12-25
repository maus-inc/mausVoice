import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";

const mocks = vi.hoisted(() => ({
  startLiveProviderSession: vi.fn(),
  warningMock: vi.fn(),
  infoMock: vi.fn(),
}));

vi.mock("../../sessions/provider-startup.utils", () => ({
  getLiveProviderStartupTimeoutMs: vi.fn(() => 15_000),
  startLiveProviderSession: mocks.startLiveProviderSession,
}));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({
    info: mocks.infoMock,
    warning: mocks.warningMock,
    error: vi.fn(),
    verbose: vi.fn(),
    stopwatch: vi.fn(),
  }),
}));

import {
  LIVE_PROVIDER_UNAVAILABLE_WARNING,
  shouldForwardInterimSegment,
  startLiveProviderRecording,
  type LiveProviderStartContext,
  type PendingProviderStartup,
} from "./dictation-live-start";
import type { TranscriptionSession } from "../../types/transcription-session.types";

const buildContext = (
  overrides: Partial<LiveProviderStartContext> = {},
): LiveProviderStartContext => ({
  operationId: 7,
  session: {} as unknown as TranscriptionSession,
  sampleRate: 16_000,
  controller: new AbortController(),
  isCurrentStart: () => true,
  cleanupStartedSession: vi.fn(),
  replayStartupAudio: vi.fn(),
  onLiveProviderUnavailable: vi.fn(),
  isStopping: () => false,
  sendPillStageText: vi.fn(),
  providerStartupRef: {
    current: null,
  } as RefObject<PendingProviderStartup | null>,
  providerStartupAbortControllerRef: {
    current: null,
  } as RefObject<AbortController | null>,
  ...overrides,
});

describe("startLiveProviderRecording", () => {
  beforeEach(() => {
    mocks.startLiveProviderSession.mockReset();
    mocks.warningMock.mockClear();
    mocks.infoMock.mockClear();
  });

  it("replays the buffered audio and clears the stage text once the provider is up", async () => {
    mocks.startLiveProviderSession.mockResolvedValue(undefined);
    const ctx = buildContext();

    await startLiveProviderRecording(ctx);

    expect(ctx.replayStartupAudio).toHaveBeenCalledOnce();
    expect(mocks.startLiveProviderSession).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutMs: 15_000 }),
    );
    expect(ctx.sendPillStageText).toHaveBeenCalledWith(null);
    expect(ctx.onLiveProviderUnavailable).not.toHaveBeenCalled();
    expect(ctx.cleanupStartedSession).not.toHaveBeenCalled();
  });

  it("waits for startup audio backpressure before clearing the connecting stage", async () => {
    mocks.startLiveProviderSession.mockResolvedValue(undefined);
    let finishReplay!: () => void;
    const replayed = new Promise<void>((resolve) => {
      finishReplay = resolve;
    });
    const ctx = buildContext({
      replayStartupAudio: vi.fn(() => replayed),
    });

    const startup = startLiveProviderRecording(ctx);
    await vi.waitFor(() =>
      expect(ctx.replayStartupAudio).toHaveBeenCalledOnce(),
    );
    expect(ctx.sendPillStageText).not.toHaveBeenCalled();

    finishReplay();
    await startup;
    expect(ctx.sendPillStageText).toHaveBeenCalledWith(null);
    expect(ctx.onLiveProviderUnavailable).not.toHaveBeenCalled();
  });

  it("keeps the recording alive when the provider cannot start", async () => {
    const error = new Error("handshake timed out");
    mocks.startLiveProviderSession.mockRejectedValue(error);
    const ctx = buildContext();

    await startLiveProviderRecording(ctx);

    // The old path stopped the recording here, which threw away a take the
    // user had already spoken. The microphone must survive the provider.
    expect(ctx.onLiveProviderUnavailable).toHaveBeenCalledWith(error, true);
    expect(ctx.cleanupStartedSession).toHaveBeenCalledOnce();
    expect(ctx.sendPillStageText).toHaveBeenCalledWith(null);
    expect(ctx.replayStartupAudio).not.toHaveBeenCalled();
    expect(mocks.warningMock).toHaveBeenCalledWith(
      expect.stringContaining("keeping the microphone open"),
    );
  });

  it("marks a provider that failed as the recording stopped without claiming it continues", async () => {
    mocks.startLiveProviderSession.mockRejectedValue(new Error("aborted"));
    const ctx = buildContext({ isStopping: () => true });

    await startLiveProviderRecording(ctx);

    // The take still needs the flag, so the stop path stores the audio rather
    // than finalizing against a dead socket.
    expect(ctx.onLiveProviderUnavailable).toHaveBeenCalledWith(
      expect.any(Error),
      false,
    );
    // A "recording continues" message would be false once the user stopped.
    expect(ctx.sendPillStageText).not.toHaveBeenCalled();
  });

  it("discards a stale start without reporting a provider failure", async () => {
    mocks.startLiveProviderSession.mockRejectedValue(new Error("superseded"));
    const ctx = buildContext({ isCurrentStart: () => false });

    await startLiveProviderRecording(ctx);

    expect(ctx.cleanupStartedSession).toHaveBeenCalledOnce();
    expect(ctx.onLiveProviderUnavailable).not.toHaveBeenCalled();
  });

  it("clears the startup handles it owns and leaves a newer one alone", async () => {
    mocks.startLiveProviderSession.mockResolvedValue(undefined);
    const controller = new AbortController();
    const ownRef: RefObject<PendingProviderStartup | null> = {
      current: { operationId: 7, promise: Promise.resolve() },
    };
    const otherController = new AbortController();
    const controllerRef: RefObject<AbortController | null> = {
      current: controller,
    };

    await startLiveProviderRecording(
      buildContext({
        controller,
        providerStartupRef: ownRef,
        providerStartupAbortControllerRef: controllerRef,
      }),
    );

    expect(ownRef.current).toBeNull();
    expect(controllerRef.current).toBeNull();

    const newerRef: RefObject<PendingProviderStartup | null> = {
      current: { operationId: 8, promise: Promise.resolve() },
    };
    const newerControllerRef: RefObject<AbortController | null> = {
      current: otherController,
    };
    await startLiveProviderRecording(
      buildContext({
        controller,
        providerStartupRef: newerRef,
        providerStartupAbortControllerRef: newerControllerRef,
      }),
    );

    // A late finish must not clear the next recording's handles.
    expect(newerRef.current).not.toBeNull();
    expect(newerControllerRef.current).toBe(otherController);
  });
});

describe("shouldForwardInterimSegment", () => {
  it("forwards every segment for a session that is not live", () => {
    expect(shouldForwardInterimSegment("after-stop", true)).toBe(true);
    expect(shouldForwardInterimSegment("local", true)).toBe(true);
  });

  it("drops a discontinuous live segment the provider already received", () => {
    expect(shouldForwardInterimSegment("live-streaming", true)).toBe(false);
    expect(shouldForwardInterimSegment("live-streaming", false)).toBe(true);
  });
});

describe("LIVE_PROVIDER_UNAVAILABLE_WARNING", () => {
  it("reads as a stored warning rather than a pill label", () => {
    expect(LIVE_PROVIDER_UNAVAILABLE_WARNING).toContain("kept for retry");
  });
});
