// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transcription } from "@maus-inc/types";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
  error: vi.fn(),
  state: {
    transcriptionById: {} as Record<string, Transcription>,
    transcriptions: {
      transcriptionIds: [] as string[],
      status: "idle" as "idle" | "loading" | "success" | "error",
    },
  },
}));
vi.mock("../repos", () => ({
  getTranscriptionRepo: () => ({
    listTranscriptions: mocks.list,
    deleteTranscription: mocks.remove,
  }),
}));
vi.mock("../store", async () => {
  const { Immer } = await import("immer");
  const immer = new Immer({ autoFreeze: false });
  return {
    getAppState: () => mocks.state,
    produceAppState: (fn: (state: typeof mocks.state) => void) => {
      Object.assign(mocks.state, immer.produce(mocks.state, fn));
    },
  };
});
vi.mock("../actions/app.actions", () => ({ showErrorSnackbar: mocks.error }));
vi.mock("./app.utils", () => ({
  registerTranscriptions: (
    state: typeof mocks.state,
    rows: Transcription[],
  ) => {
    for (const row of rows) state.transcriptionById[row.id] = row;
  },
}));
const row = (id: string): Transcription => ({
  id,
  createdAt: "2026-09-25T12:00:00.000Z",
  createdByUserId: "user",
  transcript: id,
  isDeleted: false,
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

describe("visible transcription loads", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    localStorage.clear();
    mocks.list.mockReset();
    mocks.remove.mockReset().mockResolvedValue(undefined);
    mocks.error.mockReset();
    mocks.state.transcriptionById = {};
    mocks.state.transcriptions.transcriptionIds = [];
    mocks.state.transcriptions.status = "idle";
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it("hides a pending deletion during reload and includes it again after undo", async () => {
    const pending = await import("./pending-transcription-delete");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const one = row("one"),
      two = row("two");
    mocks.list.mockResolvedValue([one, two]);
    await refreshVisibleTranscriptions(() => true);
    pending.scheduleTranscriptionDelete(one, 5000);
    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["two"]);
    expect(pending.undoTranscriptionDelete("one")).toBe(true);
    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["one", "two"]);
  });

  it("keeps a session-only memory row listed across a repository refresh", async () => {
    const sessionOnly = await import("./session-only-transcriptions");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const persisted = row("one");
    const memory: Transcription = {
      ...row("memory"),
      createdAt: "2026-09-25T13:00:00.000Z",
    };
    mocks.state.transcriptionById = { memory };
    mocks.state.transcriptions.transcriptionIds = ["memory"];
    sessionOnly.markTranscriptionSessionOnly("memory");
    mocks.list.mockResolvedValue([persisted]);

    await refreshVisibleTranscriptions(() => true);

    // The repository never sees the incognito memory row, so a plain
    // replacement would drop it from History mid-session. The newer memory
    // row keeps its place above the older persisted row.
    expect(mocks.state.transcriptions.transcriptionIds).toEqual([
      "memory",
      "one",
    ]);
    expect(mocks.state.transcriptionById.memory).toBeDefined();
  });

  it("orders an older session-only row below newer persisted rows", async () => {
    const sessionOnly = await import("./session-only-transcriptions");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const newer: Transcription = {
      ...row("newer"),
      createdAt: "2026-09-25T14:00:00.000Z",
    };
    const older = row("older");
    const memory: Transcription = {
      ...row("memory"),
      createdAt: "2026-09-25T13:00:00.000Z",
    };
    mocks.state.transcriptionById = { memory };
    sessionOnly.markTranscriptionSessionOnly("memory");
    mocks.list.mockResolvedValue([newer, older]);

    await refreshVisibleTranscriptions(() => true);

    expect(mocks.state.transcriptions.transcriptionIds).toEqual([
      "newer",
      "memory",
      "older",
    ]);
  });

  it("drops a session-only row once its record leaves the state", async () => {
    const sessionOnly = await import("./session-only-transcriptions");
    const pending = await import("./pending-transcription-delete");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const memory = row("memory");
    mocks.state.transcriptionById = { memory };
    sessionOnly.markTranscriptionSessionOnly("memory");
    mocks.list.mockResolvedValue([]);

    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["memory"]);

    // A delete removes the record from the state; the registry id alone must
    // not keep a deleted row listed.
    pending.scheduleTranscriptionDelete(memory, 5000);
    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual([]);
  });

  it("unmarks a session-only id when its pending delete commits", async () => {
    const sessionOnly = await import("./session-only-transcriptions");
    const pending = await import("./pending-transcription-delete");
    const memory = row("memory");
    mocks.state.transcriptionById = { memory };
    sessionOnly.markTranscriptionSessionOnly("memory");

    pending.scheduleTranscriptionDelete(memory, 5000);
    // Still inside the undo window the id must survive for a possible undo.
    expect(sessionOnly.getSessionOnlyTranscriptionIds()).toEqual(["memory"]);

    await vi.advanceTimersByTimeAsync(5000);

    // The commit ran the repository delete and removed the record, so the
    // registry lets the id go at the source: a History page that stays
    // mounted never runs a refresh to prune it.
    expect(mocks.remove).toHaveBeenCalledWith("memory", expect.any(Object));
    expect(sessionOnly.getSessionOnlyTranscriptionIds()).toEqual([]);
  });

  it("prunes a session-only id whose record left the state", async () => {
    const sessionOnly = await import("./session-only-transcriptions");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    sessionOnly.markTranscriptionSessionOnly("gone");
    mocks.list.mockResolvedValue([row("one")]);

    await refreshVisibleTranscriptions(() => true);

    // The record is not in the state and no delete is pending, so the stale
    // id is unmarked instead of being rescanned on every later refresh.
    expect(sessionOnly.getSessionOnlyTranscriptionIds()).toEqual([]);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["one"]);
  });

  it("keeps a session-only id while its delete is still undoable", async () => {
    const sessionOnly = await import("./session-only-transcriptions");
    const pending = await import("./pending-transcription-delete");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const memory = row("memory");
    mocks.state.transcriptionById = { memory };
    sessionOnly.markTranscriptionSessionOnly("memory");
    mocks.list.mockResolvedValue([]);

    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["memory"]);

    pending.scheduleTranscriptionDelete(memory, 5000);
    await refreshVisibleTranscriptions(() => true);
    // Pending delete: the registry keeps the id so the undo can restore the
    // row, while the list itself hides it like any pending deletion.
    expect(sessionOnly.getSessionOnlyTranscriptionIds()).toEqual(["memory"]);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual([]);

    expect(pending.undoTranscriptionDelete("memory")).toBe(true);
    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["memory"]);
  });

  it("preserves a newer recovery result when an older list returns", async () => {
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const pending = deferred<Transcription[]>();
    const old = row("one");
    mocks.state.transcriptionById = { one: old };
    mocks.list.mockReturnValueOnce(pending.promise);
    const refresh = refreshVisibleTranscriptions(() => true);
    mocks.state.transcriptionById = {
      one: { ...old, transcript: "recovered" },
    };
    pending.resolve([old]);
    await refresh;
    expect(mocks.state.transcriptionById.one.transcript).toBe("recovered");
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["one"]);
  });

  it("discards a list that returns after local data was cleared", async () => {
    const gate = await import("./local-data-write-gate");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const pending = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(pending.promise);
    const refresh = refreshVisibleTranscriptions(() => true);
    const release = await gate.beginLocalDataClear();
    localStorage.removeItem(gate.LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
    release();
    pending.resolve([row("before-clear")]);
    await refresh;
    expect(mocks.state.transcriptions.transcriptionIds).toEqual([]);
    expect(mocks.state.transcriptionById["before-clear"]).toBeUndefined();
  });

  it("retries a stale list captured before the delete committed", async () => {
    const pending = await import("./pending-transcription-delete");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const one = row("one"),
      two = row("two"),
      stale = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(stale.promise).mockResolvedValueOnce([two]);
    const refresh = refreshVisibleTranscriptions(() => true);
    pending.scheduleTranscriptionDelete(one, 5000);
    await vi.advanceTimersByTimeAsync(5000);
    stale.resolve([one, two]);
    await refresh;
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["two"]);
  });

  it("retries a stale list captured before retention evicted a row", async () => {
    const { applyTranscriptionRetention } =
      await import("./transcription-retention");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const one = row("one"),
      two = row("two"),
      stale = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(stale.promise).mockResolvedValueOnce([two]);
    const refresh = refreshVisibleTranscriptions(() => true);
    applyTranscriptionRetention(["one"]);
    stale.resolve([one, two]);
    await refresh;
    expect(mocks.list).toHaveBeenCalledTimes(2);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["two"]);
    expect(mocks.state.transcriptionById.one).toBeUndefined();
  });

  it("does not apply a load after its page unmounts", async () => {
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const delayed = deferred<Transcription[]>();
    mocks.list.mockReturnValue(delayed.promise);
    let active = true;
    const refresh = refreshVisibleTranscriptions(() => active);
    active = false;
    delayed.resolve([row("one")]);
    await refresh;
    expect(mocks.state.transcriptions.transcriptionIds).toEqual([]);
  });

  it("hides the persisted delete queue before startup resume runs", async () => {
    localStorage.setItem(
      "mausvoice.pending-transcription-deletes",
      JSON.stringify(["one"]),
    );
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    mocks.list.mockResolvedValue([row("one"), row("two")]);
    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["two"]);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("retries when undo happens while a stale list is loading", async () => {
    const pending = await import("./pending-transcription-delete");
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const one = row("one"),
      delayed = deferred<Transcription[]>();
    pending.scheduleTranscriptionDelete(one, 5000);
    mocks.list
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce([one]);
    const refresh = refreshVisibleTranscriptions(() => true);
    pending.undoTranscriptionDelete("one");
    delayed.resolve([]);
    await refresh;
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["one"]);
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("tracks loading -> success on initial hydration and preserves settled status during refresh", async () => {
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const first = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(first.promise);

    const initialLoad = refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.status).toBe("loading");

    first.resolve([row("one")]);
    await initialLoad;
    expect(mocks.state.transcriptions.status).toBe("success");

    // A background refresh when rows are already in memory must not flip
    // status back to "loading" and re-skeleton over settled data (#406 §4).
    const second = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(second.promise);
    const backgroundRefresh = refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.status).toBe("success");
    second.resolve([row("one"), row("two")]);
    await backgroundRefresh;
    expect(mocks.state.transcriptions.status).toBe("success");
  });

  it("keeps status as success across refreshes after settling with zero rows", async () => {
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    mocks.list.mockResolvedValueOnce([]);
    await refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.status).toBe("success");
    expect(mocks.state.transcriptions.transcriptionIds).toEqual([]);

    // Revisiting or refreshing an already-settled empty History view must not
    // revert status to "loading" and flash the initial skeleton over the
    // empty state.
    const next = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(next.promise);
    const revisit = refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.status).toBe("success");
    next.resolve([]);
    await revisit;
    expect(mocks.state.transcriptions.status).toBe("success");
  });

  it("marks status as error when the repository rejects and rethrows for the caller", async () => {
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    mocks.list.mockRejectedValueOnce(new Error("db locked"));

    await expect(refreshVisibleTranscriptions(() => true)).rejects.toThrow(
      "db locked",
    );
    expect(mocks.state.transcriptions.status).toBe("error");

    // Retrying from an error state must transition back through "loading" to
    // "success" once the repository recovers.
    const retry = deferred<Transcription[]>();
    mocks.list.mockReturnValueOnce(retry.promise);
    const retryPromise = refreshVisibleTranscriptions(() => true);
    expect(mocks.state.transcriptions.status).toBe("loading");
    retry.resolve([row("recovered")]);
    await retryPromise;
    expect(mocks.state.transcriptions.status).toBe("success");

    // A later background refresh that rejects must preserve the settled
    // "success" status so route exit cleanup retains the cached rows.
    mocks.list.mockRejectedValueOnce(new Error("transient busy"));
    await expect(refreshVisibleTranscriptions(() => true)).rejects.toThrow(
      "transient busy",
    );
    expect(mocks.state.transcriptions.status).toBe("success");
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["recovered"]);
  });

  it("preserves a transcription inserted while an older repository snapshot is in flight", async () => {
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const pending = deferred<Transcription[]>();
    const older = row("older");
    const insertedMidFlight: Transcription = {
      ...row("inserted-mid-flight"),
      createdAt: "2026-09-25T15:00:00.000Z",
    };
    mocks.list.mockReturnValueOnce(pending.promise);

    const refresh = refreshVisibleTranscriptions(() => true);
    mocks.state.transcriptionById = {
      "inserted-mid-flight": insertedMidFlight,
    };
    mocks.state.transcriptions.transcriptionIds = ["inserted-mid-flight"];

    pending.resolve([older]);
    await refresh;

    expect(mocks.state.transcriptions.transcriptionIds).toEqual([
      "inserted-mid-flight",
      "older",
    ]);
  });

  it("ignores stale responses and rejections from superseded refreshes", async () => {
    const { refreshVisibleTranscriptions } =
      await import("./visible-transcriptions");
    const staleSuccess = deferred<Transcription[]>();
    let rejectStaleFailure!: (reason: Error) => void;
    const staleFailure = new Promise<Transcription[]>((_, reject) => {
      rejectStaleFailure = reject;
    });
    const latestSuccess = deferred<Transcription[]>();

    mocks.list
      .mockReturnValueOnce(staleSuccess.promise)
      .mockReturnValueOnce(staleFailure)
      .mockReturnValueOnce(latestSuccess.promise);

    const first = refreshVisibleTranscriptions(() => true);
    const second = refreshVisibleTranscriptions(() => true);
    const third = refreshVisibleTranscriptions(() => true);

    latestSuccess.resolve([row("latest")]);
    await third;
    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["latest"]);
    expect(mocks.state.transcriptions.status).toBe("success");

    staleSuccess.resolve([row("stale")]);
    await first;
    rejectStaleFailure(new Error("stale failure"));
    await expect(second).resolves.toBeUndefined();

    expect(mocks.state.transcriptions.transcriptionIds).toEqual(["latest"]);
    expect(mocks.state.transcriptionById.stale).toBeUndefined();
    expect(mocks.state.transcriptions.status).toBe("success");
  });
});
