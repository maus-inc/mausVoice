// @vitest-environment jsdom
import type { Transcription } from "@maus-inc/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";
import {
  getTranscriptionDeletionRevision,
  isTranscriptionPendingDelete,
  PENDING_DELETE_STORAGE_KEY,
  scheduleTranscriptionDelete,
  undoTranscriptionDelete,
} from "./pending-transcription-delete";
import { transcriptionAudioCache } from "./transcription-audio-cache";
import { applyTranscriptionRetention } from "./transcription-retention";

const row = (id: string, createdAt: string): Transcription => ({
  id,
  transcript: `words ${id}`,
  createdAt,
  createdByUserId: "user-1",
  isDeleted: false,
  audio: { filePath: `/audio/${id}.wav`, durationMs: 1_000 },
});

const seed = (rows: readonly Transcription[]): void => {
  produceAppState((draft) => {
    for (const record of rows) {
      draft.transcriptionById[record.id] = record;
    }
    draft.transcriptions.transcriptionIds = rows.map((record) => record.id);
    draft.transcriptions.status = "success";
  });
};

const audio = { samples: [0], sampleRate: 16_000 };

beforeEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  transcriptionAudioCache.invalidate();
  window.localStorage.removeItem(PENDING_DELETE_STORAGE_KEY);
});

afterEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  window.localStorage.removeItem(PENDING_DELETE_STORAGE_KEY);
});

describe("applyTranscriptionRetention", () => {
  it("drops an evicted record and its id from the live list", async () => {
    seed([
      row("newest", "2026-12-03T00:00:00.000Z"),
      row("middle", "2026-12-02T00:00:00.000Z"),
      row("oldest", "2026-12-01T00:00:00.000Z"),
    ]);
    let reads = 0;
    const read = (): Promise<typeof audio> => {
      reads += 1;
      return Promise.resolve(audio);
    };
    await transcriptionAudioCache.load("oldest", read);

    applyTranscriptionRetention(["oldest"]);

    const state = getAppState();
    expect(state.transcriptionById.oldest).toBeUndefined();
    expect(state.transcriptions.transcriptionIds).toEqual(["newest", "middle"]);
    await transcriptionAudioCache.load("oldest", read);
    expect(reads).toBe(2);
  });

  it("keeps a cleared-audio row and only removes its snapshot", () => {
    seed([row("kept", "2026-12-03T00:00:00.000Z")]);

    applyTranscriptionRetention([], ["kept"]);

    const state = getAppState();
    expect(state.transcriptionById.kept?.transcript).toBe("words kept");
    expect(state.transcriptionById.kept?.audio).toBeUndefined();
    expect(state.transcriptions.transcriptionIds).toEqual(["kept"]);
  });

  it("invalidates the cached clip of a cleared-audio row", async () => {
    seed([row("kept", "2026-12-03T00:00:00.000Z")]);
    let reads = 0;
    const read = (): Promise<typeof audio> => {
      reads += 1;
      return Promise.resolve(audio);
    };
    await transcriptionAudioCache.load("kept", read);

    applyTranscriptionRetention([], ["kept"]);
    await transcriptionAudioCache.load("kept", read);

    expect(reads).toBe(2);
  });

  it("bumps the deletion revision so an in-flight list load retries", () => {
    seed([row("kept", "2026-12-03T00:00:00.000Z")]);
    const before = getTranscriptionDeletionRevision();

    applyTranscriptionRetention(["kept"]);

    expect(getTranscriptionDeletionRevision()).toBeGreaterThan(before);
  });

  it("does not bump the revision for a sweep that only cleared audio", () => {
    seed([row("kept", "2026-12-03T00:00:00.000Z")]);
    const before = getTranscriptionDeletionRevision();

    applyTranscriptionRetention([], ["kept"]);

    expect(getTranscriptionDeletionRevision()).toBe(before);
  });

  it("cancels the undo of a row the pass evicted while its delete was pending", () => {
    const pending = row("pending", "2026-01-01T00:00:01.000Z");
    seed([row("newest", "2026-01-01T00:00:03.000Z"), pending]);
    scheduleTranscriptionDelete(pending, 60_000);
    expect(isTranscriptionPendingDelete(pending.id)).toBe(true);

    applyTranscriptionRetention([pending.id]);

    expect(
      isTranscriptionPendingDelete(pending.id),
      "a queued delete whose row is gone must not stay queued",
    ).toBe(false);
    expect(
      undoTranscriptionDelete(pending.id),
      "undo must not restore a snapshot the database no longer has",
    ).toBe(false);
    expect(getAppState().transcriptionById[pending.id]).toBeUndefined();
  });

  it("models undo succeeding before a delayed eviction report removes the restored row", () => {
    // Model the renderer-visible ordering: an insert has already captured an
    // empty protection list and its native result is delayed. The native
    // eviction itself is represented only by the later report below.
    const pending = row("late-report", "2026-01-01T00:00:01.000Z");
    seed([pending]);
    scheduleTranscriptionDelete(pending, 60_000);

    expect(undoTranscriptionDelete(pending.id)).toBe(true);
    expect(getAppState().transcriptionById[pending.id]).toEqual(pending);
    applyTranscriptionRetention([pending.id]);
    expect(getAppState().transcriptionById[pending.id]).toBeUndefined();
  });

  it("is a no-op when the pass reported nothing", () => {
    seed([row("kept", "2026-12-03T00:00:00.000Z")]);
    const before = getAppState();
    const revision = getTranscriptionDeletionRevision();

    applyTranscriptionRetention([], []);

    expect(getAppState()).toBe(before);
    expect(getTranscriptionDeletionRevision()).toBe(revision);
  });
});
