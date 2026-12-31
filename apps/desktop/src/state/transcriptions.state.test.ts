import { describe, expect, it } from "vitest";
import {
  beginPendingHistoryEntry,
  beginRetranscribe,
  clearPendingHistoryEntries,
  clearRetranscribeSuccess,
  didRetranscribeSucceed,
  finishPendingHistoryEntry,
  finishRetranscribe,
  INITIAL_TRANSCRIPTIONS_STATE,
  insertTranscriptionIdByCreatedAt,
  isRetranscribingId,
  type TranscriptionsState,
} from "./transcriptions.state";

const fresh = (): TranscriptionsState =>
  structuredClone(INITIAL_TRANSCRIPTIONS_STATE);

describe("insertTranscriptionIdByCreatedAt", () => {
  const createdAtOf =
    (rows: Record<string, string>) =>
    (id: string): string =>
      rows[id] ?? "";

  it("keeps a newer save at the front and drops the duplicate", () => {
    const state = fresh();
    state.transcriptionIds = ["older"];
    const rows = {
      older: "2026-12-30T09:00:00.000Z",
      newer: "2026-12-30T10:00:00.000Z",
    };
    insertTranscriptionIdByCreatedAt(
      state,
      "newer",
      "2026-12-30T10:00:00.000Z",
      createdAtOf(rows),
    );
    insertTranscriptionIdByCreatedAt(
      state,
      "older",
      "2026-12-30T09:00:00.000Z",
      createdAtOf(rows),
    );
    expect(state.transcriptionIds).toEqual(["newer", "older"]);
  });

  it("places an older save below a row that already landed", () => {
    const state = fresh();
    state.transcriptionIds = ["newer", "oldest"];
    const rows = {
      newer: "2026-12-30T10:00:00.000Z",
      older: "2026-12-30T09:00:00.000Z",
      oldest: "2026-12-29T09:00:00.000Z",
    };
    insertTranscriptionIdByCreatedAt(
      state,
      "older",
      "2026-12-30T09:00:00.000Z",
      createdAtOf(rows),
    );
    expect(state.transcriptionIds).toEqual(["newer", "older", "oldest"]);
  });
});

describe("retranscribe state helpers", () => {
  it("moves a row in-flight -> success -> cleared", () => {
    const state = fresh();

    beginRetranscribe(state, "a");
    expect(isRetranscribingId(state, "a")).toBe(true);
    expect(didRetranscribeSucceed(state, "a")).toBe(false);

    finishRetranscribe(state, "a", true);
    expect(isRetranscribingId(state, "a")).toBe(false);
    expect(didRetranscribeSucceed(state, "a")).toBe(true);

    clearRetranscribeSuccess(state, "a");
    expect(isRetranscribingId(state, "a")).toBe(false);
    expect(didRetranscribeSucceed(state, "a")).toBe(false);
  });

  it("clears a prior success when the same row starts again", () => {
    const state = fresh();
    beginRetranscribe(state, "a");
    finishRetranscribe(state, "a", true);
    expect(didRetranscribeSucceed(state, "a")).toBe(true);

    beginRetranscribe(state, "a");
    expect(isRetranscribingId(state, "a")).toBe(true);
    expect(didRetranscribeSucceed(state, "a")).toBe(false);
  });

  it("keeps the row enabled after an error (no success flash)", () => {
    const state = fresh();
    beginRetranscribe(state, "a");
    finishRetranscribe(state, "a", false);

    expect(isRetranscribingId(state, "a")).toBe(false);
    expect(didRetranscribeSucceed(state, "a")).toBe(false);
  });

  it("does not let one row clear another row's in-flight or success", () => {
    const state = fresh();
    beginRetranscribe(state, "a");
    beginRetranscribe(state, "b");
    finishRetranscribe(state, "a", true);
    clearRetranscribeSuccess(state, "a");

    expect(isRetranscribingId(state, "a")).toBe(false);
    expect(didRetranscribeSucceed(state, "a")).toBe(false);
    expect(isRetranscribingId(state, "b")).toBe(true);
    expect(didRetranscribeSucceed(state, "b")).toBe(false);
  });

  it("is idempotent when beginning or succeeding the same id twice", () => {
    const state = fresh();
    beginRetranscribe(state, "a");
    beginRetranscribe(state, "a");
    expect(state.retranscribingIds).toEqual(["a"]);

    finishRetranscribe(state, "a", true);
    finishRetranscribe(state, "a", true);
    expect(state.retranscriptionSuccessIds).toEqual(["a"]);
    expect(state.retranscribingIds).toEqual([]);
  });
});

describe("pending History entries", () => {
  it("keeps entries newest first no matter which write registers first", () => {
    const state = fresh();

    beginPendingHistoryEntry(state, {
      id: "older",
      createdAt: "2026-12-30T09:00:00.000Z",
    });
    beginPendingHistoryEntry(state, {
      id: "newest",
      createdAt: "2026-12-30T09:00:02.000Z",
    });
    beginPendingHistoryEntry(state, {
      id: "middle",
      createdAt: "2026-12-30T09:00:01.000Z",
    });

    expect(state.pendingHistoryEntries.map((entry) => entry.id)).toEqual([
      "newest",
      "middle",
      "older",
    ]);
  });

  it("ignores a repeated id so one write cannot show two placeholders", () => {
    const state = fresh();
    const entry = { id: "same", createdAt: "2026-12-30T09:00:00.000Z" };

    beginPendingHistoryEntry(state, entry);
    beginPendingHistoryEntry(state, entry);

    expect(state.pendingHistoryEntries).toEqual([entry]);
  });

  it("drops only the entry the settled write owns", () => {
    const state = fresh();
    beginPendingHistoryEntry(state, {
      id: "first",
      createdAt: "2026-12-30T09:00:00.000Z",
    });
    beginPendingHistoryEntry(state, {
      id: "second",
      createdAt: "2026-12-30T09:00:01.000Z",
    });

    finishPendingHistoryEntry(state, "first");

    expect(state.pendingHistoryEntries.map((entry) => entry.id)).toEqual([
      "second",
    ]);
  });

  it("leaves the array untouched when the entry already settled", () => {
    const state = fresh();
    beginPendingHistoryEntry(state, {
      id: "kept",
      createdAt: "2026-12-30T09:00:00.000Z",
    });
    const entries = state.pendingHistoryEntries;

    finishPendingHistoryEntry(state, "unknown");

    expect(state.pendingHistoryEntries).toBe(entries);
  });

  it("clears every entry on a local-data clear", () => {
    const state = fresh();
    beginPendingHistoryEntry(state, {
      id: "one",
      createdAt: "2026-12-30T09:00:00.000Z",
    });

    clearPendingHistoryEntries(state);

    expect(state.pendingHistoryEntries).toEqual([]);
  });
});
