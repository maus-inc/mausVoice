// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deleteSample = vi.fn(() => Promise.resolve());

vi.mock("../repos", () => ({
  getVoiceActivationRepo: () => ({ deleteSample }),
}));
vi.mock("./log.utils", () => ({
  getLogger: () => ({ warning: vi.fn() }),
}));

import { getAppState } from "../store";
import {
  cancelVoiceSampleDelete,
  resetPendingVoiceSampleDeletes,
  scheduleVoiceSampleDelete,
  VOICE_SAMPLE_UNDO_MS,
} from "./pending-voice-sample-delete";

const sample = (id: string) => ({
  id,
  kind: "start" as const,
  durationMs: 1_000,
  createdAt: 1,
});

beforeEach(() => {
  vi.useFakeTimers();
  resetPendingVoiceSampleDeletes();
  deleteSample.mockClear();
});

afterEach(() => {
  resetPendingVoiceSampleDeletes();
  vi.useRealTimers();
});

describe("pending voice sample deletes", () => {
  it("keeps the pending descriptor in the app store", () => {
    scheduleVoiceSampleDelete({ sample: sample("a"), index: 0 });

    expect(getAppState().pendingVoiceSampleDeletes.a).toMatchObject({
      sample: { id: "a" },
      index: 0,
    });
  });

  it("deletes the file and clears the entry after the undo window", async () => {
    scheduleVoiceSampleDelete({ sample: sample("a"), index: 0 });

    await vi.advanceTimersByTimeAsync(VOICE_SAMPLE_UNDO_MS);

    expect(deleteSample).toHaveBeenCalledWith("a");
    expect(getAppState().pendingVoiceSampleDeletes.a).toBeUndefined();
  });

  it("cancels without deleting and returns the descriptor", () => {
    scheduleVoiceSampleDelete({ sample: sample("a"), index: 0 });

    expect(cancelVoiceSampleDelete("a")).toEqual({
      sample: sample("a"),
      index: 0,
    });
    expect(deleteSample).not.toHaveBeenCalled();
    expect(getAppState().pendingVoiceSampleDeletes.a).toBeUndefined();
  });

  it("moves later pending positions up when an earlier delete expires", async () => {
    scheduleVoiceSampleDelete({ sample: sample("a"), index: 0 });
    await vi.advanceTimersByTimeAsync(1_000);
    scheduleVoiceSampleDelete({ sample: sample("b"), index: 1 });

    await vi.advanceTimersByTimeAsync(VOICE_SAMPLE_UNDO_MS - 1_000);

    expect(getAppState().pendingVoiceSampleDeletes.a).toBeUndefined();
    expect(getAppState().pendingVoiceSampleDeletes.b).toMatchObject({
      index: 0,
    });
    expect(deleteSample).toHaveBeenCalledWith("a");
    expect(deleteSample).not.toHaveBeenCalledWith("b");
  });

  it("flushes every pending file on pagehide", () => {
    scheduleVoiceSampleDelete({ sample: sample("a"), index: 0 });
    scheduleVoiceSampleDelete({ sample: sample("b"), index: 1 });

    window.dispatchEvent(new Event("pagehide"));

    expect(deleteSample).toHaveBeenCalledTimes(2);
    expect(getAppState().pendingVoiceSampleDeletes).toEqual({});
  });
});
