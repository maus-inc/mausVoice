// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleTranscription } from "../test/helpers/transcription-fixture";
import { LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY } from "./local-data-write-gate";

const deleteTranscription = vi.fn(
  async (..._args: unknown[]): Promise<void> => undefined,
);
const produceCalls: Array<(draft: { ids: string[] }) => void> = [];

vi.mock("../repos", () => ({
  getTranscriptionRepo: () => ({ deleteTranscription }),
}));

vi.mock("../store", () => ({
  produceAppState: (fn: (draft: { ids: string[] }) => void) => {
    produceCalls.push(fn);
  },
}));

vi.mock("../actions/app.actions", () => ({
  showErrorSnackbar: vi.fn(),
}));

const snapshot = sampleTranscription("t1");
const memory = new Map<string, string>();
let storageAvailable = true;

vi.mock("../utils/local-storage.utils", () => ({
  getLocalStorage: () =>
    storageAvailable
      ? {
          getItem: (key: string) => memory.get(key) ?? null,
          setItem: (key: string, value: string) => {
            memory.set(key, value);
          },
          removeItem: (key: string) => {
            memory.delete(key);
          },
          get length() {
            return memory.size;
          },
          key: (index: number) => [...memory.keys()][index] ?? null,
        }
      : null,
}));

describe("pending transcription delete", () => {
  beforeEach(() => {
    window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    vi.resetModules();
    deleteTranscription.mockReset().mockResolvedValue(undefined);
    memory.clear();
    storageAvailable = true;
  });

  afterEach(() => {
    window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    produceCalls.length = 0;
    deleteTranscription.mockClear();
    vi.useRealTimers();
  });

  it("retries hydration after browser storage becomes available", async () => {
    memory.set(
      "mausvoice.pending-transcription-deletes",
      JSON.stringify(["t1"]),
    );
    storageAvailable = false;
    const { isTranscriptionPendingDelete } =
      await import("./pending-transcription-delete");
    expect(isTranscriptionPendingDelete("t1")).toBe(false);
    storageAvailable = true;
    expect(isTranscriptionPendingDelete("t1")).toBe(true);
  });

  it("does not call native delete until the undo window elapses", async () => {
    vi.useFakeTimers();
    const { scheduleTranscriptionDelete, undoTranscriptionDelete } =
      await import("./pending-transcription-delete");

    scheduleTranscriptionDelete(snapshot, 5000);
    expect(deleteTranscription).not.toHaveBeenCalled();

    const undone = undoTranscriptionDelete("t1");
    expect(undone).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(deleteTranscription).not.toHaveBeenCalled();
  });

  it("commits delete after the window", async () => {
    vi.useFakeTimers();
    const { scheduleTranscriptionDelete } =
      await import("./pending-transcription-delete");

    scheduleTranscriptionDelete(snapshot, 5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(deleteTranscription).toHaveBeenCalledWith("t1", expect.any(Object));
  });

  it.each(["clear", "restore"] as const)(
    "rejects scheduling during %s instead of reporting a delete",
    async (operation) => {
      vi.useFakeTimers();
      const { beginLocalDataClear, beginLocalDataRestore } =
        await import("./local-data-write-gate");
      const { scheduleTranscriptionDelete, isTranscriptionPendingDelete } =
        await import("./pending-transcription-delete");
      const release = await (operation === "clear"
        ? beginLocalDataClear()
        : beginLocalDataRestore());
      try {
        expect(() => scheduleTranscriptionDelete(snapshot, 5000)).toThrow();
        expect(isTranscriptionPendingDelete(snapshot.id)).toBe(false);
        expect(deleteTranscription).not.toHaveBeenCalled();
        expect(produceCalls).toHaveLength(0);
      } finally {
        window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
        release();
      }
    },
  );

  it("fires the second schedule when a rescheduled undo window elapses", async () => {
    vi.useFakeTimers();
    const { scheduleTranscriptionDelete, undoTranscriptionDelete } =
      await import("./pending-transcription-delete");

    scheduleTranscriptionDelete(snapshot, 5000);
    expect(undoTranscriptionDelete("t1")).toBe(true);
    scheduleTranscriptionDelete(snapshot, 2000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(deleteTranscription).toHaveBeenCalledTimes(1);
    expect(deleteTranscription).toHaveBeenCalledWith("t1", expect.any(Object));
  });

  it("schedules one delete when the same row is scheduled twice", async () => {
    vi.useFakeTimers();
    const { scheduleTranscriptionDelete } =
      await import("./pending-transcription-delete");

    scheduleTranscriptionDelete(snapshot, 5000);
    scheduleTranscriptionDelete(snapshot, 5000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(deleteTranscription).toHaveBeenCalledTimes(1);
  });

  it("refuses an undo after the delete committed", async () => {
    vi.useFakeTimers();
    const { scheduleTranscriptionDelete, undoTranscriptionDelete } =
      await import("./pending-transcription-delete");

    scheduleTranscriptionDelete(snapshot, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(deleteTranscription).toHaveBeenCalledTimes(1);

    expect(undoTranscriptionDelete("t1")).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(deleteTranscription).toHaveBeenCalledTimes(1);
  });

  it("does not restore a pending snapshot into memory after clear starts", async () => {
    vi.useFakeTimers();
    const { beginLocalDataClear } = await import("./local-data-write-gate");
    const { scheduleTranscriptionDelete } =
      await import("./pending-transcription-delete");

    scheduleTranscriptionDelete(snapshot, 5000);
    const storeUpdatesBeforeClear = produceCalls.length;
    const releaseClear = await beginLocalDataClear();

    try {
      await vi.advanceTimersByTimeAsync(5000);

      expect(deleteTranscription).not.toHaveBeenCalled();
      expect(produceCalls).toHaveLength(storeUpdatesBeforeClear);
    } finally {
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  });

  it("persists queued ids so resume can finish a dropped flush", async () => {
    const { PENDING_DELETE_STORAGE_KEY, resumePendingTranscriptionDeletes } =
      await import("./pending-transcription-delete");

    memory.set(PENDING_DELETE_STORAGE_KEY, JSON.stringify(["t1"]));
    await resumePendingTranscriptionDeletes();
    expect(deleteTranscription).toHaveBeenCalledWith("t1", expect.any(Object));
  });

  it("holds the pagehide lease until queued delete follow-up writes settle", async () => {
    vi.useFakeTimers();
    const { beginLocalDataClear } = await import("./local-data-write-gate");
    const {
      flushPendingTranscriptionDeletes,
      resumePendingTranscriptionDeletes,
      scheduleTranscriptionDelete,
    } = await import("./pending-transcription-delete");

    let finishDelete: (() => void) | undefined;
    deleteTranscription.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishDelete = resolve;
        }),
    );

    scheduleTranscriptionDelete(snapshot, 5000);
    resumePendingTranscriptionDeletes();
    flushPendingTranscriptionDeletes();
    expect(deleteTranscription).toHaveBeenCalledWith("t1", expect.any(Object));

    let clearReady = false;
    let releaseClear: (() => void) | undefined;
    const clearing = beginLocalDataClear().then((release) => {
      releaseClear = release;
      clearReady = true;
      return release;
    });

    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(clearReady).toBe(false);
      finishDelete?.();
      await clearing;
      expect(clearReady).toBe(true);
    } finally {
      finishDelete?.();
      if (!releaseClear) releaseClear = await clearing;
      window.localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  });

  it("retains a failed resumed delete and retries it on the next launch", async () => {
    deleteTranscription.mockRejectedValueOnce(
      new Error("native deletion failed"),
    );
    const first = await import("./pending-transcription-delete");
    memory.set(first.PENDING_DELETE_STORAGE_KEY, JSON.stringify(["t1"]));
    await first.resumePendingTranscriptionDeletes();
    expect(
      JSON.parse(memory.get(first.PENDING_DELETE_STORAGE_KEY) ?? "[]"),
    ).toEqual(["t1"]);
    vi.resetModules();
    const next = await import("./pending-transcription-delete");
    await next.resumePendingTranscriptionDeletes();
    expect(deleteTranscription).toHaveBeenCalledTimes(2);
    expect(memory.has(first.PENDING_DELETE_STORAGE_KEY)).toBe(false);
  });

  it("restores an undone middle item in chronological order", async () => {
    vi.useFakeTimers();
    const { scheduleTranscriptionDelete, undoTranscriptionDelete } =
      await import("./pending-transcription-delete");
    const middle = {
      ...snapshot,
      id: "middle",
      createdAt: "2026-02-01T00:00:00.000Z",
    };
    const state = {
      transcriptionById: {
        newest: {
          ...snapshot,
          id: "newest",
          createdAt: "2026-03-01T00:00:00.000Z",
        },
        middle,
        oldest: {
          ...snapshot,
          id: "oldest",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
      transcriptions: { transcriptionIds: ["newest", "middle", "oldest"] },
    };
    scheduleTranscriptionDelete(middle as never, 5000);
    (produceCalls.shift() as unknown as (value: typeof state) => void)(state);
    expect(state.transcriptions.transcriptionIds).toEqual(["newest", "oldest"]);
    expect(undoTranscriptionDelete("middle")).toBe(true);
    (produceCalls.shift() as unknown as (value: typeof state) => void)(state);
    expect(state.transcriptions.transcriptionIds).toEqual([
      "newest",
      "middle",
      "oldest",
    ]);
    vi.useRealTimers();
  });

  it("reports the ids a retention pass must not delete", async () => {
    memory.set(
      "mausvoice.pending-transcription-deletes",
      JSON.stringify(["t1"]),
    );
    const { getPendingTranscriptionDeleteIds, scheduleTranscriptionDelete } =
      await import("./pending-transcription-delete");

    expect(getPendingTranscriptionDeleteIds()).toEqual(["t1"]);

    scheduleTranscriptionDelete({ ...snapshot, id: "t2" } as never, 5000);
    expect(getPendingTranscriptionDeleteIds().sort()).toEqual(["t1", "t2"]);
    vi.useRealTimers();
  });

  it("bumps the deletion revision when retention removes rows", async () => {
    const { getTranscriptionDeletionRevision, noteRetentionDeletions } =
      await import("./pending-transcription-delete");
    const before = getTranscriptionDeletionRevision();

    noteRetentionDeletions();

    expect(getTranscriptionDeletionRevision()).toBe(before + 1);
  });
});
