import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));

import {
  beginNativeRecording,
  resetNativeRecordingSession,
  currentNativeRecording,
} from "./native-recording-session";
import { stopLocalDataSubsystems } from "./stop-local-data-subsystems";

beforeEach(() => {
  invoke.mockReset();
  resetNativeRecordingSession();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Open a recording so the stop below has an admission to present. */
const startRecording = async (): Promise<void> => {
  invoke.mockImplementation((command: string) => {
    if (command === "recording_generation") return Promise.resolve(7);
    if (command === "start_recording") {
      return Promise.resolve({ sampleRate: 16_000 });
    }
    return Promise.resolve(new ArrayBuffer(4));
  });
  await beginNativeRecording(null);
};

it("stops the listener and recording before waiting on compositor cleanup", async () => {
  await startRecording();
  let release!: () => void;
  invoke.mockImplementation((command: string) =>
    command === "sync_compositor_hotkeys"
      ? new Promise<void>((resolve) => {
          release = resolve;
        })
      : Promise.resolve(new ArrayBuffer(4)),
  );
  const stopping = stopLocalDataSubsystems();
  try {
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "recording_generation",
      "start_recording",
      "stop_key_listener",
      "stop_recording",
      "acknowledge_recording",
      "sync_hotkey_combos",
      "sync_compositor_hotkeys",
    ]);
  } finally {
    release?.();
    await stopping;
  }
});

it("times out a stalled grab cleanup without starting overlapping retries", async () => {
  await startRecording();
  vi.useFakeTimers();
  let release!: () => void;
  invoke.mockImplementation((command: string) =>
    command === "sync_compositor_hotkeys"
      ? new Promise<void>((resolve) => {
          release = resolve;
        })
      : Promise.resolve(new ArrayBuffer(4)),
  );
  const first = stopLocalDataSubsystems();
  let firstError: unknown;
  void first.catch((error) => {
    firstError = error;
  });
  let retry: Promise<void> | undefined;
  let retryError: unknown;
  try {
    // Let the listener, recorder and cleanup reach their deferred IPC.
    await vi.advanceTimersByTimeAsync(0);
    expect(release).toBeDefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(firstError).toBeInstanceOf(Error);
    expect(invoke.mock.calls.map(([command]) => command)).toContain(
      "stop_recording",
    );

    retry = stopLocalDataSubsystems();
    void retry.catch((error) => {
      retryError = error;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(retryError).toBeInstanceOf(Error);
    // The timed-out waiter did not cancel the underlying IPC. Retry must join
    // it, not race another cleanup or pretend the wipe is safe to finish.
    expect(
      invoke.mock.calls.filter(([name]) => name === "sync_compositor_hotkeys"),
    ).toHaveLength(1);
  } finally {
    release?.();
    await Promise.allSettled([first, ...(retry ? [retry] : [])]);
  }
  invoke.mockResolvedValue(undefined);
  await stopLocalDataSubsystems();
  expect(
    invoke.mock.calls.filter(([name]) => name === "sync_compositor_hotkeys"),
  ).toHaveLength(2);
});

it("waits for the keyboard listener before stopping recording", async () => {
  await startRecording();
  let release!: () => void;
  invoke.mockImplementation((command: string) =>
    command === "stop_key_listener"
      ? new Promise<void>((resolve) => {
          release = resolve;
        })
      : Promise.resolve(new ArrayBuffer(4)),
  );
  const stopping = stopLocalDataSubsystems();
  await vi.waitFor(() => expect(release).toBeDefined());
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "recording_generation",
    "start_recording",
    "stop_key_listener",
  ]);
  release();
  await stopping;
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "recording_generation",
    "start_recording",
    "stop_key_listener",
    "stop_recording",
    "acknowledge_recording",
    "sync_hotkey_combos",
    "sync_compositor_hotkeys",
  ]);
});

it("attempts recording stop even when the listener fails and reports failure", async () => {
  await startRecording();
  const failure = new Error("listener failed");
  invoke.mockImplementation((command: string) =>
    command === "stop_key_listener"
      ? Promise.reject(failure)
      : Promise.resolve(new ArrayBuffer(4)),
  );
  await expect(stopLocalDataSubsystems()).rejects.toBe(failure);
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "recording_generation",
    "start_recording",
    "stop_key_listener",
    "stop_recording",
    "acknowledge_recording",
    "sync_hotkey_combos",
    "sync_compositor_hotkeys",
  ]);
});

it.each(["sync_hotkey_combos", "sync_compositor_hotkeys"] as const)(
  "still stops both subsystems when %s cleanup fails",
  async (failedCommand) => {
    await startRecording();
    const failure = new Error("grab cleanup failed");
    invoke.mockImplementation((command: string) =>
      command === failedCommand ? Promise.reject(failure) : Promise.resolve(),
    );
    await expect(stopLocalDataSubsystems()).rejects.toBe(failure);
    const commands = invoke.mock.calls.map(([command]) => command);
    expect(commands).toContain("sync_hotkey_combos");
    expect(commands).toContain("sync_compositor_hotkeys");
    expect(commands).toContain("stop_key_listener");
    expect(commands).toContain("stop_recording");
  },
);

it("reports the first failure when grab cleanup and listener stop both fail", async () => {
  await startRecording();
  const grabFailure = new Error("grab cleanup failed");
  const listenerFailure = new Error("listener failed");
  invoke.mockImplementation((command: string) => {
    if (command === "sync_hotkey_combos") return Promise.reject(grabFailure);
    if (command === "stop_key_listener") return Promise.reject(listenerFailure);
    return Promise.resolve(new ArrayBuffer(4));
  });

  await expect(stopLocalDataSubsystems()).rejects.toBe(listenerFailure);
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "recording_generation",
    "start_recording",
    "stop_key_listener",
    "stop_recording",
    "acknowledge_recording",
    "sync_hotkey_combos",
    "sync_compositor_hotkeys",
  ]);
});

it("discards the failed stop's admission and reports the original error", async () => {
  await startRecording();
  const ownerId = currentNativeRecording()!.ownerId;
  const stopError = new Error("audio worker failed");
  const discard = vi
    .fn(() => Promise.resolve())
    .mockRejectedValueOnce(new Error("device held"));
  invoke.mockImplementation((command: string) => {
    if (command === "stop_recording") return Promise.reject(stopError);
    if (command === "discard_recording") return discard();
    return Promise.resolve();
  });
  await expect(stopLocalDataSubsystems()).rejects.toBe(stopError);
  await stopLocalDataSubsystems();
  // A successful retry retired the tuple: a second teardown sends no recording IPC.
  await stopLocalDataSubsystems();
  const scopedDiscard = ["discard_recording", { ownerId, generation: 7 }];
  expect(
    invoke.mock.calls.filter(([name]) => name === "discard_recording"),
  ).toEqual([scopedDiscard, scopedDiscard]);
  expect(
    invoke.mock.calls.filter(([name]) => name === "stop_recording"),
  ).toHaveLength(1);
  expect(currentNativeRecording()).toBeNull();
});

it("does not authorize a wipe on partial audio before device release", async () => {
  await startRecording();
  const payload = { samples: [0.25], sampleRate: 16_000, captureFailed: true };
  invoke.mockImplementation((command: string) => {
    if (command === "stop_recording") return Promise.resolve(payload);
    if (command === "discard_recording")
      return Promise.reject(new Error("device held"));
    return Promise.resolve();
  });
  await expect(stopLocalDataSubsystems()).rejects.toThrow("device held");
  invoke.mockResolvedValue(null);
  await stopLocalDataSubsystems();
  expect(
    invoke.mock.calls.filter(([command]) => command === "stop_recording"),
  ).toHaveLength(1);
  expect(
    invoke.mock.calls.filter(([command]) => command === "discard_recording"),
  ).toHaveLength(2);
});
