import { countWords } from "@maus-inc/utilities";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAppState, produceAppState } from "../store";
import { toLocalDateKey, toLocalMonthKey } from "../utils/date.utils";
import { getMyUser } from "../utils/user.utils";
import {
  applyPreviewScenario,
  getActivePreviewScenario,
  invokePreviewCommand,
  PREVIEW_IN_FLIGHT_SAVE_MS,
  PREVIEW_RETENTION_WINDOW,
  PreviewOperationError,
  simulateDictation,
  simulateInFlightSave,
} from "./runtime";
import { createPreviewScenario } from "./scenarios";

const createSparseWarningArray = (): string[] => {
  const warnings: string[] = [];
  warnings.length = 1;
  return warnings;
};

// The seeded profile carries the month the preview module loaded on, so a run
// months later would start above January and hide the late save this file
// measures. Pin it to the month under test instead of the wall clock.
const pinProfileMonth = (month: string) => {
  const profileId = requireMyProfile().id;
  produceAppState((draft) => {
    draft.userById[profileId].wordsThisMonthMonth = month;
  });
};

const requireMyProfile = () => {
  const profile = getMyUser(getAppState());
  if (!profile) {
    throw new Error("the populated scenario seeds a profile");
  }
  return profile;
};

describe("browser preview transport", () => {
  beforeEach(() => {
    applyPreviewScenario("populated");
  });

  it("completes the clear-data command sequence", async () => {
    await expect(
      invokePreviewCommand("clear_local_data"),
    ).resolves.toBeUndefined();
    await expect(
      invokePreviewCommand("complete_local_data_clear"),
    ).resolves.toBeUndefined();
  });

  it("answers loopback model catalogs and refuses every other endpoint", async () => {
    const decode = (value: unknown): unknown => {
      const body = (value as { bodyBase64: string }).bodyBase64;
      return JSON.parse(atob(body));
    };
    const request = (url: string) => ({
      request: {
        requestId: "preview-loopback",
        url,
        method: "GET",
        headers: {},
        bodyBase64: null,
      },
    });

    const tags = await invokePreviewCommand<Record<string, unknown>>(
      "private_http_request",
      request("http://127.0.0.1:11434/api/tags"),
    );
    expect(decode(tags)).toEqual({
      models: [
        { name: "llama3.2:3b" },
        { name: "qwen2.5:7b" },
        { name: "mistral-small:latest" },
      ],
    });

    const models = await invokePreviewCommand<Record<string, unknown>>(
      "openai_compatible_http_request",
      request("http://localhost:8080/v1/models"),
    );
    expect(decode(models)).toEqual({
      data: [
        { id: "llama3.2:3b" },
        { id: "qwen2.5:7b" },
        { id: "mistral-small:latest" },
      ],
    });

    const azure = await invokePreviewCommand<Record<string, unknown>>(
      "private_http_request",
      request("http://127.0.0.1:8080/openai/models?api-version=2024-10-21"),
    );
    expect(decode(azure)).toEqual({
      data: [{ id: "gpt-4o-mini" }, { id: "gpt-4.1-mini" }, { id: "o4-mini" }],
    });

    await expect(
      invokePreviewCommand(
        "private_http_request",
        request("https://api.openai.com/v1/models"),
      ),
    ).rejects.toBeInstanceOf(PreviewOperationError);
    await expect(
      invokePreviewCommand(
        "private_http_request",
        request("http://127.0.0.1:11434/api/unknown"),
      ),
    ).rejects.toBeInstanceOf(PreviewOperationError);
  });

  it("retains the selected scenario when a route omits its query parameter", () => {
    applyPreviewScenario("empty");

    expect(getActivePreviewScenario()).toBe("empty");
  });

  it("adds a dictation in place without clearing the metric snapshot", () => {
    applyPreviewScenario("populated");
    produceAppState((draft) => {
      draft.home.metricSnapshot = {
        streak: 12,
        wordsThisMonth: 12_840,
        wordsTotal: 84_120,
        dictationSpeedWpm: null,
        dictationSpeedSampleCount: null,
      };
    });
    const before = getMyUser(getAppState());
    const beforeIds = getAppState().transcriptions.transcriptionIds.length;
    const today = toLocalDateKey(new Date());

    simulateDictation();

    const after = getMyUser(getAppState());
    expect(after?.wordsTotal).toBeGreaterThan(before?.wordsTotal ?? 0);
    expect(after?.wordsThisMonth).toBeGreaterThan(before?.wordsThisMonth ?? 0);
    expect(getAppState().home.metricSnapshot?.wordsTotal).toBe(84_120);
    expect(getAppState().transcriptions.transcriptionIds.length).toBe(
      beforeIds + 1,
    );
    expect(
      getAppState().home.dailyActivity.find(
        (entry) => entry.localDate === today,
      )?.wordCount ?? 0,
    ).toBeGreaterThan(0);
  });

  it("shows the pending row at once and lands it after the hold", () => {
    vi.useFakeTimers();
    try {
      const beforeIds = getAppState().transcriptions.transcriptionIds.length;

      simulateInFlightSave();

      const pending = getAppState().transcriptions.pendingHistoryEntries;
      expect(pending).toHaveLength(1);
      expect(getAppState().transcriptions.transcriptionIds).toHaveLength(
        beforeIds,
      );
      expect(getAppState().transcriptionById[pending[0].id]).toBeUndefined();

      vi.advanceTimersByTime(PREVIEW_IN_FLIGHT_SAVE_MS);

      const after = getAppState().transcriptions;
      expect(after.pendingHistoryEntries).toHaveLength(0);
      expect(after.transcriptionIds).toHaveLength(beforeIds + 1);
      expect(after.transcriptionIds[0]).toBe(pending[0].id);
      expect(getAppState().transcriptionById[pending[0].id]).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds two overlapping saves as separate rows", () => {
    vi.useFakeTimers();
    try {
      const beforeIds = getAppState().transcriptions.transcriptionIds.length;

      simulateInFlightSave();
      // A second click lands on a later millisecond, so the fixture ids differ
      // the way two real dictations do.
      vi.advanceTimersByTime(1);
      simulateInFlightSave();

      expect(getAppState().transcriptions.pendingHistoryEntries).toHaveLength(
        2,
      );

      vi.advanceTimersByTime(PREVIEW_IN_FLIGHT_SAVE_MS);

      const after = getAppState().transcriptions;
      expect(after.pendingHistoryEntries).toHaveLength(0);
      expect(after.transcriptionIds).toHaveLength(beforeIds + 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the newer month when an older month's save completes late", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 58));
      simulateInFlightSave();
      pinProfileMonth("2026-12");

      vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 1));
      simulateDictation();
      const january = requireMyProfile();
      const januaryWords = january.wordsThisMonth;
      const januaryTotal = january.wordsTotal;

      vi.advanceTimersByTime(PREVIEW_IN_FLIGHT_SAVE_MS);

      const after = requireMyProfile();
      expect(after.wordsThisMonthMonth).toBe("2027-01");
      expect(after.wordsThisMonth).toBe(januaryWords);
      expect(after.wordsTotal).toBeGreaterThan(januaryTotal);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops an in-flight save when the scenario resets", () => {
    vi.useFakeTimers();
    try {
      simulateInFlightSave();
      const [pending] = getAppState().transcriptions.pendingHistoryEntries;
      expect(pending).toBeDefined();

      applyPreviewScenario("empty");
      vi.advanceTimersByTime(PREVIEW_IN_FLIGHT_SAVE_MS * 2);

      const after = getAppState().transcriptions;
      expect(after.pendingHistoryEntries).toHaveLength(0);
      expect(after.transcriptionIds).not.toContain(pending.id);
      expect(getAppState().transcriptionById[pending.id]).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves usage totals when a stale preview profile is saved", async () => {
    const today = new Date();
    const todayKey = toLocalDateKey(today);
    const currentMonth = toLocalMonthKey(today);
    const previousMonth = new Date(
      today.getFullYear(),
      today.getMonth(),
      0,
      12,
    );
    const previousMonthKey = toLocalMonthKey(previousMonth);
    const stale =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");

    await invokePreviewCommand("user_record_usage", {
      eventId: "preview-stale-profile-save",
      localDate: todayKey,
      wordCount: 5,
    });
    const current =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");
    const saved = await invokePreviewCommand<Record<string, unknown>>(
      "user_set_one",
      { user: { ...stale, wordsThisMonthMonth: currentMonth } },
    );

    expect(saved.wordsTotal).toBe(current.wordsTotal);
    expect(saved.wordsThisMonth).toBe(current.wordsThisMonth);
    expect(saved.wordsThisMonthMonth).toBe(currentMonth);

    const olderSave = await invokePreviewCommand<Record<string, unknown>>(
      "user_set_one",
      {
        user: {
          ...stale,
          wordsThisMonth: 1,
          wordsThisMonthMonth: previousMonthKey,
        },
      },
    );

    expect(olderSave.wordsTotal).toBe(current.wordsTotal);
    expect(olderSave.wordsThisMonth).toBe(current.wordsThisMonth);
    expect(olderSave.wordsThisMonthMonth).toBe(currentMonth);
  });

  it("compares flag snapshots and preserves flags across stale full-row saves", async () => {
    const old = await invokePreviewCommand<Record<string, unknown>>(
      "user_preferences_get",
    );
    const first = '{"localApiEnabled":true}';
    const saved = await invokePreviewCommand<Record<string, unknown>>(
      "user_preferences_compare_set_expansion_flags",
      { args: { expected: old.expansionFlags ?? "{}", flags: first } },
    );
    expect(saved.expansionFlags).toBe(first);
    await expect(
      invokePreviewCommand("user_preferences_compare_set_expansion_flags", {
        args: {
          expected: old.expansionFlags ?? "{}",
          flags: '{"meetingNotesEnabled":true}',
        },
      }),
    ).resolves.toBeNull();
    const updated = await invokePreviewCommand<Record<string, unknown>>(
      "user_preferences_set",
      {
        preferences: { ...old, ignoreUpdateDialog: true },
      },
    );
    expect(updated.expansionFlags).toBe(first);
    expect(updated.ignoreUpdateDialog).toBe(true);
    await expect(
      invokePreviewCommand("user_preferences_set_expansion_flags", {
        args: { flags: "{}" },
      }),
    ).resolves.toMatchObject({ expansionFlags: "{}" });
  });

  it("returns independent local records for repository-backed pages", async () => {
    const first = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    first[0].transcript = "Changed outside the mock database";

    const second = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );

    expect(second).toHaveLength(5);
    expect(second[0].transcript).not.toBe("Changed outside the mock database");
    expect(getAppState().transcriptions.transcriptionIds).toHaveLength(5);
  });

  it("preserves captured duration through preview seeding, update and reload without audio", async () => {
    const rows = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    const row = rows.find((item) => item.id === "transcription-brief")!;
    expect(row.recordingDurationMs).toBe(12_500);
    await invokePreviewCommand("transcription_update", {
      transcription: { ...row, audio: undefined, transcript: "edited preview" },
    });
    const reloaded = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    expect(reloaded.find((item) => item.id === row.id)).toMatchObject({
      recordingDurationMs: 12_500,
      transcript: "edited preview",
    });
    expect(reloaded.find((item) => item.id === row.id)?.audio).toBeUndefined();
  });

  it("appends warnings without replacing the current preview transcription", async () => {
    const before = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    const row = before[0];
    expect(row).toBeDefined();

    const expectedWarnings = [
      ...((row?.warnings as string[] | null) ?? []),
      "delivery failed",
    ];
    const warnings = await invokePreviewCommand<string[]>(
      "transcription_append_warnings",
      {
        id: row?.id,
        warnings: ["delivery failed"],
      },
    );
    expect(warnings).toEqual(expectedWarnings);

    const after = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    const updated = after.find((transcription) => transcription.id === row?.id);
    expect(updated).toMatchObject({
      transcript: row?.transcript,
      remoteStatus: row?.remoteStatus,
      remoteDeviceId: row?.remoteDeviceId,
      warnings: expectedWarnings,
    });
  });

  it("keeps empty appends as no-ops and rejects invalid or sparse payloads", async () => {
    const before = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    const row = before[0];
    expect(row).toBeDefined();

    await expect(
      invokePreviewCommand("transcription_append_warnings", {
        id: "missing-row",
        warnings: [],
      }),
    ).resolves.toEqual([]);
    await expect(
      invokePreviewCommand("transcription_append_warnings", {
        id: "missing-row",
        warnings: ["valid", 1],
      }),
    ).rejects.toThrow(TypeError);

    const sparseWarnings = createSparseWarningArray();
    await expect(
      invokePreviewCommand("transcription_append_warnings", {
        id: row?.id,
        warnings: sparseWarnings,
      }),
    ).rejects.toThrow(TypeError);

    const after = await invokePreviewCommand<Record<string, unknown>[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    expect(
      after.find((transcription) => transcription.id === row?.id),
    ).toMatchObject({
      warnings: row?.warnings,
    });
  });

  it("replaces malformed stored warning data instead of copying holes", async () => {
    const transcriptions = await invokePreviewCommand<
      Record<string, unknown>[]
    >("transcription_list", { limit: 20, offset: 0 });
    const row = transcriptions[0];
    expect(row).toBeDefined();

    const sparseWarnings = createSparseWarningArray();
    await invokePreviewCommand("transcription_update", {
      transcription: { ...row, warnings: sparseWarnings },
    });

    await expect(
      invokePreviewCommand<string[]>("transcription_append_warnings", {
        id: row?.id,
        warnings: ["recovered"],
      }),
    ).resolves.toEqual(["recovered"]);
  });

  it("does not backfill seeded history twice in the populated scenario", async () => {
    const seededActivity =
      createPreviewScenario("populated").data.dailyActivity;
    const dates = seededActivity.map(({ localDate }) => localDate).sort();
    const activity = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", {
      startDate: dates[0],
      endDate: dates.at(-1),
    });

    expect(activity).toEqual(
      [...seededActivity].sort((left, right) =>
        left.localDate.localeCompare(right.localDate),
      ),
    );
  });

  it("rejects non-string preview date arguments instead of coercing them", async () => {
    const today = toLocalDateKey(new Date());

    await expect(
      invokePreviewCommand("daily_activity_list", {
        startDate: { toString: () => today },
        endDate: today,
      }),
    ).rejects.toThrow(TypeError);
  });

  it("meters a saved local transcription with the preview history insert", async () => {
    applyPreviewScenario("empty");
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const localDate = toLocalDateKey(today);
    const before =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");
    const activityBefore = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: localDate, endDate: localDate });

    const transcription = {
      id: "preview-live-transcription",
      transcript: "one two",
      timestamp: today.valueOf(),
      remoteStatus: null,
    };
    await invokePreviewCommand("transcription_create", { transcription });

    const after =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");
    const activityAfter = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: localDate, endDate: localDate });

    expect(Number(after.wordsTotal)).toBe(Number(before.wordsTotal) + 2);
    expect(Number(after.wordsThisMonth)).toBe(
      Number(before.wordsThisMonth) + 2,
    );
    expect(activityAfter[0]?.wordCount).toBe(
      (activityBefore[0]?.wordCount ?? 0) + 2,
    );
    await expect(
      invokePreviewCommand("transcription_create", { transcription }),
    ).rejects.toThrow("Transcription already exists");
    await expect(
      invokePreviewCommand<Record<string, unknown>>("user_get_one"),
    ).resolves.toMatchObject(after);
  });

  it("evicts the row SQLite would evict when two timestamps tie", async () => {
    applyPreviewScenario("empty");
    const tied = Date.UTC(2026, 0, 1, 12, 0, 0);

    // Binary collation puts "A2" (0x41) before "a1" (0x61), while a locale-aware
    // order puts "a1" first and would evict the other row. The row being saved
    // is protected, so the pass that has to choose is triggered by a newer row.
    for (const id of ["a1", "A2"]) {
      await invokePreviewCommand("transcription_create", {
        transcription: {
          id,
          transcript: "one",
          timestamp: tied,
          remoteStatus: null,
        },
      });
    }
    for (let i = 0; i < PREVIEW_RETENTION_WINDOW - 1; i += 1) {
      await invokePreviewCommand("transcription_create", {
        transcription: {
          id: `filler-${String(i).padStart(2, "0")}`,
          transcript: "one",
          timestamp: tied + 1_000 + i,
          remoteStatus: null,
        },
      });
    }

    const listed = await invokePreviewCommand<{ id: string }[]>(
      "transcription_list",
      { limit: PREVIEW_RETENTION_WINDOW * 2, offset: 0 },
    );
    const ids = listed.map((row) => row.id);
    expect(ids).toContain("a1");
    expect(ids).not.toContain("A2");
    expect(ids).toHaveLength(PREVIEW_RETENTION_WINDOW);
  });

  it("lists tied timestamps in the order SQLite returns them", async () => {
    applyPreviewScenario("empty");
    const tied = Date.UTC(2026, 0, 1, 12, 0, 0);
    for (const id of ["A2", "a1"]) {
      await invokePreviewCommand("transcription_create", {
        transcription: {
          id,
          transcript: "one",
          timestamp: tied,
          remoteStatus: null,
        },
      });
    }

    // Native order is `timestamp DESC, id DESC` under binary collation, so "a1"
    // (0x61) comes before "A2" (0x41).
    const listed = await invokePreviewCommand<{ id: string }[]>(
      "transcription_list",
      { limit: 20, offset: 0 },
    );
    expect(listed.map((row) => row.id)).toEqual(["a1", "A2"]);
  });

  it("does not count malformed preview transcripts through object stringification", async () => {
    applyPreviewScenario("empty");
    const today = new Date();
    const todayKey = toLocalDateKey(today);

    await invokePreviewCommand("transcription_create", {
      transcription: {
        id: "preview-malformed-transcript",
        transcript: { text: "one word" },
        timestamp: today.setHours(12, 0, 0, 0),
        remoteStatus: null,
      },
    });
    const activity = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: todayKey, endDate: todayKey });

    expect(activity).toEqual([]);
  });

  it("reconciles a live meter against its seeded transcription aggregate", async () => {
    const seededTranscription =
      createPreviewScenario("populated").data.transcriptions[0]!;
    const localDate = toLocalDateKey(new Date(seededTranscription.createdAt));
    const estimatedWords = countWords(seededTranscription.transcript);
    const liveWords = estimatedWords + 5;
    const activityBefore = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: localDate, endDate: localDate });
    const priorTotal = activityBefore[0]?.wordCount ?? 0;
    const userBefore =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");

    const userAfter = await invokePreviewCommand<Record<string, unknown>>(
      "user_record_usage",
      {
        eventId: seededTranscription.id,
        localDate,
        wordCount: liveWords,
      },
    );
    const activityAfter = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: localDate, endDate: localDate });

    expect(Number(userAfter.wordsTotal)).toBe(
      Number(userBefore.wordsTotal) + liveWords,
    );
    expect(activityAfter[0]?.wordCount).toBe(priorTotal + 5);
  });

  it("lists daily usage and meters an event idempotently", async () => {
    const today = toLocalDateKey(new Date());
    const before =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");
    const activityBefore = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: today, endDate: today });

    const first = await invokePreviewCommand<Record<string, unknown>>(
      "user_record_usage",
      { eventId: "preview-new-dictation", localDate: today, wordCount: 12 },
    );
    const duplicate = await invokePreviewCommand<Record<string, unknown>>(
      "user_record_usage",
      { eventId: "preview-new-dictation", localDate: today, wordCount: 12 },
    );
    const activityAfter = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: today, endDate: today });

    expect(Number(first.wordsTotal)).toBe(Number(before.wordsTotal) + 12);
    expect(duplicate.wordsTotal).toBe(first.wordsTotal);
    expect(activityAfter[0]?.wordCount).toBe(
      (activityBefore[0]?.wordCount ?? 0) + 12,
    );
  });

  it("reconciles a pending live count after backfill sees an edited transcript", async () => {
    const today = toLocalDateKey(new Date());
    const activityBefore = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: today, endDate: today });
    const priorTotal =
      activityBefore.find((entry) => entry.localDate === today)?.wordCount ?? 0;
    const before =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");

    await invokePreviewCommand("transcription_update", {
      transcription: {
        id: "preview-edited-before-meter",
        transcript: "corrected transcript has many more words now",
        timestamp: new Date(`${today}T12:00:00`).valueOf(),
        remoteStatus: null,
      },
    });
    const estimated = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: today, endDate: today });
    expect(
      estimated.find((entry) => entry.localDate === today)?.wordCount,
    ).toBe(priorTotal + 7);

    const profile = await invokePreviewCommand<Record<string, unknown>>(
      "user_record_usage",
      {
        eventId: "preview-edited-before-meter",
        localDate: today,
        wordCount: 2,
      },
    );
    const reconciled = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", { startDate: today, endDate: today });

    expect(Number(profile.wordsTotal)).toBe(Number(before.wordsTotal) + 2);
    expect(
      reconciled.find((entry) => entry.localDate === today)?.wordCount,
    ).toBe(priorTotal + 2);
  });

  it("moves a backfilled preview event to the live event's authoritative date", async () => {
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const todayKey = toLocalDateKey(today);
    const previousDay = new Date(today);
    previousDay.setDate(previousDay.getDate() - 1);
    const previousDayKey = toLocalDateKey(previousDay);
    const range = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", {
      startDate: previousDayKey,
      endDate: todayKey,
    });
    const previousDayTotal =
      range.find((entry) => entry.localDate === previousDayKey)?.wordCount ?? 0;
    const todayTotal =
      range.find((entry) => entry.localDate === todayKey)?.wordCount ?? 0;
    const userBefore =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");

    await invokePreviewCommand("transcription_update", {
      transcription: {
        id: "preview-moved-before-meter",
        transcript: "one two",
        timestamp: previousDay.valueOf(),
        remoteStatus: null,
      },
    });
    await invokePreviewCommand("daily_activity_list", {
      startDate: previousDayKey,
      endDate: previousDayKey,
    });

    const userAfter = await invokePreviewCommand<Record<string, unknown>>(
      "user_record_usage",
      {
        eventId: "preview-moved-before-meter",
        localDate: todayKey,
        wordCount: 3,
      },
    );
    const activityAfter = await invokePreviewCommand<
      { localDate: string; wordCount: number }[]
    >("daily_activity_list", {
      startDate: previousDayKey,
      endDate: todayKey,
    });

    expect(Number(userAfter.wordsTotal)).toBe(
      Number(userBefore.wordsTotal) + 3,
    );
    expect(
      activityAfter.find((entry) => entry.localDate === previousDayKey)
        ?.wordCount ?? 0,
    ).toBe(previousDayTotal);
    expect(
      activityAfter.find((entry) => entry.localDate === todayKey)?.wordCount ??
        0,
    ).toBe(todayTotal + 3);
  });

  it("keeps a late prior-month event from replacing this month's profile total", async () => {
    const today = new Date();
    const priorMonthDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      0,
      12,
    );
    const previousMonthDay = toLocalDateKey(priorMonthDate);
    const currentMonth = toLocalMonthKey(today);
    const before =
      await invokePreviewCommand<Record<string, unknown>>("user_get_one");

    const after = await invokePreviewCommand<Record<string, unknown>>(
      "user_record_usage",
      {
        eventId: "preview-late-prior-month-dictation",
        localDate: previousMonthDay,
        wordCount: 4,
      },
    );

    expect(after.wordsTotal).toBe(Number(before.wordsTotal) + 4);
    expect(after.wordsThisMonth).toBe(before.wordsThisMonth);
    expect(after.wordsThisMonthMonth).toBe(currentMonth);
  });

  it("creates a term batch atomically and rejects conflicting IDs", async () => {
    const generation = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    const makeTerm = (id: string) => ({
      id,
      createdAt: 123,
      createdByUserId: "",
      sourceValue: id,
      destinationValue: "",
      isReplacement: false,
      isDeleted: false,
    });
    const first = makeTerm("batch-first");
    const second = makeTerm("batch-second");
    await expect(
      invokePreviewCommand("term_create_batch", {
        terms: [first, second],
        generation,
      }),
    ).resolves.toEqual([first, second]);
    const before = await invokePreviewCommand("term_list");
    await expect(
      invokePreviewCommand("term_create_batch", {
        terms: [makeTerm("batch-not-saved"), first],
        generation,
      }),
    ).rejects.toThrow();
    expect(await invokePreviewCommand("term_list")).toEqual(before);
    await expect(
      invokePreviewCommand("term_create_batch", {
        terms: [makeTerm("batch-duplicate"), makeTerm("batch-duplicate")],
        generation,
      }),
    ).rejects.toThrow();
    expect(await invokePreviewCommand("term_list")).toEqual(before);
    await expect(
      invokePreviewCommand("term_create_batch", {
        terms: [makeTerm("batch-valid"), { id: "invalid" }],
        generation,
      }),
    ).rejects.toThrow();
    expect(await invokePreviewCommand("term_list")).toEqual(before);
    await invokePreviewCommand("term_delete", { id: first.id, generation });
    const afterDelete = await invokePreviewCommand("term_list");
    await expect(
      invokePreviewCommand("term_create_batch", {
        terms: [makeTerm("batch-unsaved"), first],
        generation,
      }),
    ).rejects.toThrow();
    expect(await invokePreviewCommand("term_list")).toEqual(afterDelete);
    await expect(
      invokePreviewCommand("term_create_batch", { terms: [], generation }),
    ).resolves.toEqual([]);
  });

  it("rejects dictionary writes carrying a pre-clear generation", async () => {
    const generation = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    const term = {
      id: "delayed",
      createdAt: 1,
      createdByUserId: "",
      sourceValue: "delayed",
      destinationValue: "",
      isReplacement: false,
      isDeleted: false,
    };
    await invokePreviewCommand("clear_local_data");
    await invokePreviewCommand("complete_local_data_clear");
    await expect(
      invokePreviewCommand("term_create_batch", { terms: [term], generation }),
    ).rejects.toThrow();
    await expect(
      invokePreviewCommand("term_create", { term, generation }),
    ).rejects.toThrow();
    expect(await invokePreviewCommand("term_list")).toEqual([]);
    const fresh = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    expect(fresh).not.toBe(generation);
    await invokePreviewCommand("term_create_batch", {
      terms: [term],
      generation: fresh,
    });
    expect(await invokePreviewCommand("term_list")).toEqual([term]);
    await expect(
      invokePreviewCommand("term_update", {
        term: { ...term, sourceValue: "stale" },
        generation,
      }),
    ).rejects.toThrow();
    await expect(
      invokePreviewCommand("term_delete", { id: term.id, generation }),
    ).rejects.toThrow();
    expect(await invokePreviewCommand("term_list")).toEqual([term]);
    const updated = { ...term, sourceValue: "updated" };
    await expect(
      invokePreviewCommand("term_update", { term: updated, generation: fresh }),
    ).resolves.toEqual(updated);
    await invokePreviewCommand("term_delete", {
      id: term.id,
      generation: fresh,
    });
    await expect(
      invokePreviewCommand("term_update", { term: updated, generation: fresh }),
    ).rejects.toThrow();
    expect(await invokePreviewCommand("term_list")).toEqual([]);
  });

  it("invalidates pre-restore dictionary generations in the preview", async () => {
    const stale = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    const term = {
      id: "restore-stale-term",
      createdAt: 1,
      createdByUserId: "",
      sourceValue: "synthetic",
      destinationValue: "",
      isReplacement: false,
      isDeleted: false,
    };
    const restoring = invokePreviewCommand("backup_restore");
    await Promise.resolve();
    await expect(
      invokePreviewCommand("get_local_data_write_generation"),
    ).rejects.toThrow();
    await expect(invokePreviewCommand("clear_local_data")).rejects.toThrow();
    await expect(
      invokePreviewCommand("backup_complete_restore"),
    ).rejects.toThrow();
    await expect(
      invokePreviewCommand("backup_abort_restore"),
    ).rejects.toThrow();
    await expect(
      invokePreviewCommand("term_create", { term, generation: stale }),
    ).rejects.toThrow();
    await restoring;
    await expect(
      invokePreviewCommand("get_local_data_write_generation"),
    ).rejects.toThrow();
    await invokePreviewCommand("backup_complete_restore");
    const fresh = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    expect(fresh).not.toBe(stale);
    await expect(
      invokePreviewCommand("term_create", { term, generation: stale }),
    ).rejects.toThrow();
    await expect(
      invokePreviewCommand("term_create", { term, generation: fresh }),
    ).resolves.toEqual(term);
  });

  it("reopens preview writes after a cancelled restore without reviving the old generation", async () => {
    const stale = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    const restoring = invokePreviewCommand("backup_restore");
    await Promise.resolve();
    await invokePreviewCommand("backup_cancel");
    await expect(restoring).rejects.toThrow("cancelled");
    const fresh = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    expect(fresh).not.toBe(stale);
    const term = {
      id: "restore-cancelled",
      createdAt: 1,
      createdByUserId: "",
      sourceValue: "synthetic",
      destinationValue: "",
      isReplacement: false,
      isDeleted: false,
    };
    await expect(
      invokePreviewCommand("term_create", { term, generation: stale }),
    ).rejects.toThrow();
    await expect(
      invokePreviewCommand("term_create", { term, generation: fresh }),
    ).resolves.toEqual(term);
  });

  it("does not let a restore from a reset scenario reopen or seize a later restore gate", async () => {
    const old = invokePreviewCommand("backup_restore").then(
      () => null,
      (error: unknown) => error,
    );
    await Promise.resolve();
    applyPreviewScenario("empty");
    const next = invokePreviewCommand("backup_restore");
    await Promise.resolve();
    expect(await old).toBeInstanceOf(Error);
    await expect(
      invokePreviewCommand("get_local_data_write_generation"),
    ).rejects.toThrow();
    await next;
    await expect(
      invokePreviewCommand("get_local_data_write_generation"),
    ).rejects.toThrow();
    await invokePreviewCommand("backup_complete_restore");
    await expect(
      invokePreviewCommand("get_local_data_write_generation"),
    ).resolves.toBeTypeOf("number");
  });

  it("persists supported dictionary mutations until the scenario is reset", async () => {
    const generation = await invokePreviewCommand<number>(
      "get_local_data_write_generation",
    );
    await invokePreviewCommand("term_create", {
      generation,
      term: {
        id: "term-preview-new",
        createdAt: Date.now(),
        createdByUserId: "local-user-id",
        sourceValue: "MVP",
        destinationValue: "minimum viable product",
        isReplacement: true,
        isDeleted: false,
      },
    });

    expect(
      await invokePreviewCommand<Record<string, unknown>[]>("term_list"),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "term-preview-new" }),
      ]),
    );

    applyPreviewScenario("populated");
    expect(
      await invokePreviewCommand<Record<string, unknown>[]>("term_list"),
    ).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "term-preview-new" }),
      ]),
    );
  });

  // The composer's browser fallback claims the recorder's one slot before it
  // starts the webview's own speech recognition. The preview has no native
  // recorder, so both halves of that claim have to answer instead of throwing.
  it("answers the browser-recording claim the composer makes", async () => {
    await expect(
      invokePreviewCommand("recording_generation", {
        ownerId: "preview-owner",
      }),
    ).resolves.toBe(1);
    await expect(
      invokePreviewCommand("claim_browser_recording", {
        ownerId: "preview-owner",
        generation: 1,
      }),
    ).resolves.toBeUndefined();
    await expect(
      invokePreviewCommand("release_browser_recording", {
        ownerId: "preview-owner",
        generation: 1,
      }),
    ).resolves.toBeUndefined();
  });

  // The settings page drives stop_key_listener, stop_recording and
  // clear_local_data, then reloads. Without a handler the wipe rejected and the
  // dialog reported an error, so "Clear local data" could not be exercised in
  // the preview at all.
  it("empties the mock database when local data is cleared", async () => {
    await invokePreviewCommand("clear_local_data");

    expect(await invokePreviewCommand("term_list")).toEqual([]);
    expect(await invokePreviewCommand("user_get_one")).toBeNull();
    expect(
      await invokePreviewCommand<Record<string, unknown>[]>(
        "transcription_list",
        { limit: 20, offset: 0 },
      ),
    ).toEqual([]);
  });

  it("stores the transcription model in the same create operation", async () => {
    const created = await invokePreviewCommand<Record<string, unknown>>(
      "api_key_create",
      {
        apiKey: {
          id: "model-key",
          name: "Model key",
          provider: "assemblyai",
          key: "fixture",
          transcriptionModel: "custom-model",
        },
      },
    );
    expect(created.transcriptionModel).toBe("custom-model");
    const keys =
      await invokePreviewCommand<Record<string, unknown>[]>("api_key_list");
    expect(keys.find((key) => key.id === "model-key")?.transcriptionModel).toBe(
      "custom-model",
    );
  });

  it("never retains a key pasted into the mock API-key form", async () => {
    await invokePreviewCommand("api_key_create", {
      apiKey: {
        id: "preview-user-key",
        name: "Temporary key",
        provider: "openai",
        key: `${"sk"}-this-value-must-not-be-retained`,
      },
    });

    const keys =
      await invokePreviewCommand<Record<string, unknown>[]>("api_key_list");
    const saved = keys.find((key) => key.id === "preview-user-key");

    expect(saved?.keyFull).toBeNull();
    expect(saved?.keySuffix).toBe("…preview");
    expect(JSON.stringify(saved)).not.toContain(
      `${"sk"}-this-value-must-not-be-retained`,
    );
  });

  it("keeps a stored openRouterConfig when an update omits it, as the desktop NULL guard does", async () => {
    await invokePreviewCommand("api_key_create", {
      apiKey: {
        id: "preview-openrouter-key",
        name: "OpenRouter",
        provider: "openrouter",
        key: `${"sk"}-preview`,
      },
    });
    const stored = JSON.stringify({
      favoriteModels: ["anthropic/claude-sonnet-4"],
    });
    await invokePreviewCommand("api_key_update", {
      request: { id: "preview-openrouter-key", openRouterConfig: stored },
    });

    // The desktop writes `openrouter_config = CASE WHEN ?9 IS NOT NULL THEN
    // ?9 ELSE openrouter_config END`, so an update that does not carry the
    // config has to leave it alone instead of clearing it. The repo always
    // sends the key, with an undefined value when the caller omitted it, so
    // that is the shape that has to survive.
    await invokePreviewCommand("api_key_update", {
      request: {
        id: "preview-openrouter-key",
        name: "Renamed",
        openRouterConfig: undefined,
      },
    });

    const keys =
      await invokePreviewCommand<Record<string, unknown>[]>("api_key_list");
    const saved = keys.find((key) => key.id === "preview-openrouter-key");
    expect(saved?.name).toBe("Renamed");
    expect(saved?.openRouterConfig).toBe(stored);
  });

  it("applies an explicit openRouterConfig on update", async () => {
    await invokePreviewCommand("api_key_create", {
      apiKey: {
        id: "preview-openrouter-key",
        name: "OpenRouter",
        provider: "openrouter",
        key: `${"sk"}-preview`,
      },
    });
    const first = JSON.stringify({
      favoriteModels: ["anthropic/claude-sonnet-4"],
    });
    await invokePreviewCommand("api_key_update", {
      request: { id: "preview-openrouter-key", openRouterConfig: first },
    });
    const second = JSON.stringify({ providerRouting: { order: ["together"] } });

    const updated = await invokePreviewCommand<Record<string, unknown>>(
      "api_key_update",
      { request: { id: "preview-openrouter-key", openRouterConfig: second } },
    );

    expect(updated.openRouterConfig).toBe(second);
    const keys =
      await invokePreviewCommand<Record<string, unknown>[]>("api_key_list");
    expect(
      keys.find((key) => key.id === "preview-openrouter-key")?.openRouterConfig,
    ).toBe(second);
  });

  it("mirrors the desktop transcription_path trim, clear and omit clauses", async () => {
    const seed = async (id: string, transcriptionPath: string) => {
      await invokePreviewCommand("api_key_create", {
        apiKey: {
          id,
          name: "Whisper",
          provider: "openai",
          key: `${"sk"}-preview`,
          transcriptionPath,
        },
      });
    };
    const update = (id: string, request: Record<string, unknown>) =>
      invokePreviewCommand<Record<string, unknown>>("api_key_update", {
        request: { id, ...request },
      });

    // A field the user emptied still sends whitespace, and `update_api_key`
    // trims before it decides: an empty result clears the column.
    await seed("preview-trim", "/stored/v1");
    expect(
      (await update("preview-trim", { transcriptionPath: " \t\n " }))
        .transcriptionPath,
    ).toBeNull();

    // A path with padding is stored trimmed, not as typed.
    await seed("preview-padded", "/stored/v1");
    const padded = await update("preview-padded", {
      transcriptionPath: "  /whisper/v1/audio/transcriptions  ",
    });
    expect(padded.transcriptionPath).toBe("/whisper/v1/audio/transcriptions");

    // An explicit clear wins over a path sent in the same request.
    await seed("preview-clear", "/stored/v1");
    expect(
      (
        await update("preview-clear", {
          transcriptionPath: "/ignored/v1",
          clearTranscriptionPath: true,
        })
      ).transcriptionPath,
    ).toBeNull();

    // A request that never mentions the column leaves it alone, and so does a
    // null with no clear flag: the desktop deserialises both to None, and only
    // `clear_transcription_path` reaching the statement clears the column.
    await seed("preview-omitted", "/stored/v1");
    const omitted = await update("preview-omitted", { name: "Renamed" });
    expect(omitted.name).toBe("Renamed");
    expect(omitted.transcriptionPath).toBe("/stored/v1");
    expect(
      (await update("preview-omitted", { transcriptionPath: null }))
        .transcriptionPath,
    ).toBe("/stored/v1");
  });

  it.each([
    { prefix: {}, hotkeys: [] },
    { prefix: "", hotkeys: [] },
    { prefix: "style-", hotkeys: {} },
    { prefix: "style-", hotkeys: [null] },
    { prefix: "style-", hotkeys: [{ id: "bad", callback: () => undefined }] },
  ])(
    "preserves saved shortcuts when replacement fails for %j",
    async (args) => {
      const before = await invokePreviewCommand("hotkey_list");
      await expect(
        invokePreviewCommand("hotkey_replace_style_hotkeys", args),
      ).rejects.toThrow();
      expect(await invokePreviewCommand("hotkey_list")).toEqual(before);
    },
  );

  it("replaces only matching hotkeys and returns independent records", async () => {
    const hotkey = {
      id: "style-note",
      actionName: "style-note",
      keys: ["Alt", "N"],
    };
    const result = await invokePreviewCommand<(typeof hotkey)[]>(
      "hotkey_replace_style_hotkeys",
      {
        prefix: "style-",
        hotkeys: [hotkey],
      },
    );
    result[0].keys.push("Control");
    const saved = await invokePreviewCommand<(typeof hotkey)[]>("hotkey_list");
    expect(saved.map(({ id }) => id)).toEqual([
      "dictate",
      "agent",
      "style-note",
    ]);
    expect(saved.find(({ id }) => id === "style-note")).toEqual(hotkey);
  });

  it("rejects a shortcut replacement computed from a stale group", async () => {
    type Row = { id: string; actionName: string; keys: string[] };
    const before = await invokePreviewCommand<Row[]>("hotkey_list");
    const styleGroup = before.filter(({ actionName }) =>
      actionName.startsWith("style-"),
    );
    await invokePreviewCommand("hotkey_save", {
      hotkey: { id: "style-late", actionName: "style-late", keys: ["L"] },
    });

    await expect(
      invokePreviewCommand("hotkey_replace_style_hotkeys", {
        prefix: "style-",
        hotkeys: [],
        expected: styleGroup,
      }),
    ).rejects.toThrow(/STYLE_HOTKEYS_CHANGED/);
    // The rejection left the shortcuts alone.
    expect(
      (await invokePreviewCommand<Row[]>("hotkey_list")).map(({ id }) => id),
    ).toContain("style-late");
  });

  it("replaces the dictation group and keeps a second dictation binding", async () => {
    type Row = { id: string; actionName: string; keys: string[] };
    await invokePreviewCommand("hotkey_save", {
      hotkey: { id: "dictate-2", actionName: "dictate", keys: ["Alt", "D"] },
    });
    const group = (await invokePreviewCommand<Row[]>("hotkey_list")).filter(
      ({ actionName }) =>
        actionName === "dictate" ||
        actionName.startsWith("additional-language:"),
    );
    const second = group.find(({ id }) => id === "dictate-2");

    await invokePreviewCommand("hotkey_replace_dictation_language_hotkeys", {
      primary: { id: "dictate", actionName: "dictate", keys: ["F9"] },
      additional: [
        {
          id: "lang-fr",
          actionName: "additional-language:fr",
          keys: ["Alt", "F"],
        },
        second,
      ],
      expected: group.map(({ keys, actionName, id }) => ({
        keys,
        actionName,
        id,
      })),
    });

    const saved = await invokePreviewCommand<Row[]>("hotkey_list");
    expect(saved.map(({ id }) => id).sort()).toEqual([
      "agent",
      "dictate",
      "dictate-2",
      "lang-fr",
      "style-email",
    ]);
    expect(saved.find(({ id }) => id === "dictate")).toEqual({
      id: "dictate",
      actionName: "dictate",
      keys: ["F9"],
    });

    // The group it just replaced is no longer the group it would be replacing.
    await expect(
      invokePreviewCommand("hotkey_replace_dictation_language_hotkeys", {
        primary: { id: "dictate", actionName: "dictate", keys: ["F8"] },
        additional: [],
        expected: group,
      }),
    ).rejects.toThrow(/DICTATION_HOTKEYS_CHANGED/);
  });

  it("routes remote commands independently of history and system commands", async () => {
    expect(await invokePreviewCommand("remote_receiver_start")).toMatchObject({
      enabled: true,
    });
    expect(await invokePreviewCommand("remote_receiver_status")).toMatchObject({
      enabled: true,
    });
    expect(await invokePreviewCommand("remote_receiver_stop")).toMatchObject({
      enabled: false,
    });
    expect(await invokePreviewCommand("get_version")).toBe("0.1.6-preview");
  });

  it("echoes back the pairing payload the real command receives", async () => {
    // `paired-remote-device.repo.ts` sends the device fields as the command's
    // `args` payload, and `paired_remote_device_upsert` binds that same name.
    // The preview read `args.device`, so it always produced undefined and the
    // pairing page in the browser preview could not show the device it had just
    // saved.
    const device = {
      id: "device-7",
      name: "Studio",
      platform: "darwin",
      role: "receiver",
      sharedSecret: "secret",
      pairedAt: "2026-01-01T00:00:00.000Z",
      lastSeenAt: null,
      lastKnownAddress: "192.168.1.25:43123",
      trusted: true,
    };

    const echoed = await invokePreviewCommand<
      Record<string, unknown> | undefined
    >("paired_remote_device_upsert", { args: device });

    expect(echoed).toMatchObject({ id: "device-7", name: "Studio" });
  });

  it("does not silently emulate unsupported privileged operations", async () => {
    await expect(invokePreviewCommand("simulate_type")).rejects.toMatchObject({
      name: "PreviewOperationError",
      command: "simulate_type",
    } satisfies Partial<PreviewOperationError>);
  });

  it("returns the preview hotkey generation for guarded native synchronization", async () => {
    await expect(
      invokePreviewCommand("get_hotkey_sync_generation"),
    ).resolves.toBe(0);
  });

  it("acknowledges every accepted no-op system command with undefined", async () => {
    // Listed by name rather than read off the module, because the point is to
    // pin the set: drop any one of these from SYSTEM_NO_OP_COMMANDS and its
    // `undefined` answer turns into a PreviewOperationError, which fails here.
    const accepted = [
      "notify_pill_style_info",
      "open_app_settings",
      "pause_recording",
      "quit_app",
      "remote_sender_disconnect",
      "reset_key_listener_state",
      "reset_native_setup",
      "restart_app",
      "restart_key_listener",
      "resume_recording",
      "retry_key_listener",
      "set_auto_launch",
      "set_dashboard_menu_labels",
      "set_interaction_chime_enabled",
      "set_interaction_feedback_volume",
      "set_menu_icon",
      "set_phase",
      "set_pill_placement",
      "set_pill_visibility",
      "set_pill_visibility_menu_state",
      "set_pill_window_size",
      "set_register_app_label",
      "set_reset_pill_position_enabled",
      "set_tray_language_menu",
      "set_tray_title",
      "set_tray_visible",
      "show_in_folder",
      "show_notification",
      "start_key_listener",
      "stop_key_listener",
      "sync_compositor_hotkeys",
      "sync_hotkey_combos",
    ];

    for (const command of accepted) {
      await expect(
        invokePreviewCommand(command),
        command,
      ).resolves.toBeUndefined();
    }
  });

  it("still refuses an unknown system command, so the no-op list is not a catch-all", async () => {
    // The guard in invokeSystem runs before the switch, so this is the assertion
    // that keeps it from swallowing every unrecognised command.
    for (const command of ["resize_pill_window", "quit", "set_phase_now"]) {
      await expect(
        invokePreviewCommand(command),
        command,
      ).rejects.toMatchObject({
        name: "PreviewOperationError",
        command,
      } satisfies Partial<PreviewOperationError>);
    }
  });

  it("handles voquill_migration_* commands and returns credentialStatus on api_key_create", async () => {
    const status = await invokePreviewCommand<{
      status: string;
      legacyDetected: boolean;
    }>("voquill_migration_status");
    expect(status.status).toBe("not_needed");
    expect(status.legacyDetected).toBe(false);

    const dismissed = await invokePreviewCommand<{ status: string }>(
      "voquill_migration_dismiss",
    );
    expect(dismissed.status).toBe("not_needed");

    const retried = await invokePreviewCommand<{ status: string }>(
      "voquill_migration_retry",
    );
    expect(retried.status).toBe("not_needed");

    await invokePreviewCommand("api_key_create", {
      apiKey: {
        id: "preview-groq-key",
        name: "Preview Groq",
        provider: "groq",
        key: `${"gsk"}_preview_1234`,
      },
    });
    const keys = await invokePreviewCommand<
      {
        id: string;
        credentialStatus: string;
        credentialIssue: string | null;
      }[]
    >("api_key_list");
    const created = keys.find((key) => key.id === "preview-groq-key");
    expect(created?.credentialStatus).toBe("usable");
    expect(created?.credentialIssue).toBeNull();
  });

  it("recomputes Voquill migration action items dynamically as keys are re-entered or dismissed", async () => {
    applyPreviewScenario("voquill-migration");

    const initial = await invokePreviewCommand<{
      status: string;
      dismissedAt: string | null;
      counts: { providersNeedingAttention: number };
      actionItems: { kind: string; count: number; providers: string[] }[];
    }>("voquill_migration_status");
    expect(initial.status).toBe("completed");
    expect(initial.counts.providersNeedingAttention).toBe(2);
    expect(initial.actionItems[0]).toMatchObject({
      kind: "reenter_api_keys",
      providers: ["groq", "openai"],
    });

    await invokePreviewCommand("api_key_update", {
      request: { id: "personal-groq", key: `${"gsk"}_reentered_1` },
    });
    await invokePreviewCommand("api_key_delete", { id: "voquill-openai-key" });

    const resolved = await invokePreviewCommand<{
      status: string;
      counts: { providersNeedingAttention: number };
      actionItems: { kind: string }[];
    }>("voquill_migration_status");
    expect(resolved.status).toBe("completed");
    expect(resolved.counts.providersNeedingAttention).toBe(0);
    expect(
      resolved.actionItems.some((item) => item.kind === "reenter_api_keys"),
    ).toBe(false);

    const dismissed = await invokePreviewCommand<{
      dismissedAt: string | null;
    }>("voquill_migration_dismiss");
    expect(dismissed.dismissedAt).not.toBeNull();
  });

  it("marks whitespace-only key updates as needs_reentry for required-key providers", async () => {
    applyPreviewScenario("voquill-migration");

    const updated = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_update", {
      request: { id: "personal-groq", key: "   " },
    });
    expect(updated.credentialStatus).toBe("needs_reentry");
    expect(updated.credentialIssue).toBe("missing_key");

    const status = await invokePreviewCommand<{
      counts: { providersNeedingAttention: number };
    }>("voquill_migration_status");
    expect(status.counts.providersNeedingAttention).toBe(2);
  });

  it("counts invalid_format credentials in Voquill migration attention totals and action items", async () => {
    applyPreviewScenario("voquill-migration");

    const updated = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_update", {
      request: { id: "personal-groq", key: ` ${"gsk"}_padded_1 ` },
    });
    expect(updated.credentialStatus).toBe("invalid_format");
    expect(updated.credentialIssue).toBe("invalid_key_format");

    const status = await invokePreviewCommand<{
      counts: { providersNeedingAttention: number };
      actionItems: { kind: string; count: number; providers: string[] }[];
    }>("voquill_migration_status");
    expect(status.counts.providersNeedingAttention).toBe(2);
    expect(status.actionItems[0]).toMatchObject({
      kind: "reenter_api_keys",
      count: 2,
      providers: ["groq", "openai"],
    });
  });

  it("rejects C1 control characters, validates Azure region on create/update, and flags missing required secrets", async () => {
    const withC1Control = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_create", {
      apiKey: {
        id: "preview-c1-control",
        name: "Bad C1 key",
        provider: "openai",
        key: `${"sk"}_bad\u0085key`,
      },
    });
    expect(withC1Control.credentialStatus).toBe("invalid_format");
    expect(withC1Control.credentialIssue).toBe("invalid_key_format");

    const missingRequiredSecret = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
      keySuffix: string | null;
    }>("api_key_create", {
      apiKey: {
        id: "preview-missing-secret",
        name: "Empty OpenAI",
        provider: "openai",
        key: "",
      },
    });
    expect(missingRequiredSecret.credentialStatus).toBe("needs_reentry");
    expect(missingRequiredSecret.credentialIssue).toBe("missing_key");
    expect(missingRequiredSecret.keySuffix).toBeNull();

    const createdAzure = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_create", {
      apiKey: {
        id: "preview-azure-no-region",
        name: "Azure Speech",
        provider: "azure",
        key: "azure-test-secret",
      },
    });
    expect(createdAzure.credentialStatus).toBe("invalid_format");
    expect(createdAzure.credentialIssue).toBe("missing_region");

    const reenteredStillMissingRegion = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_update", {
      request: { id: "preview-azure-no-region", key: "azure-updated-secret" },
    });
    expect(reenteredStillMissingRegion.credentialStatus).toBe("invalid_format");
    expect(reenteredStillMissingRegion.credentialIssue).toBe("missing_region");

    const fixedAzureRegion = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_update", {
      request: { id: "preview-azure-no-region", azureRegion: "eastus" },
    });
    expect(fixedAzureRegion.credentialStatus).toBe("usable");
    expect(fixedAzureRegion.credentialIssue).toBeNull();

    const blankCompatEndpoint = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_create", {
      apiKey: {
        id: "preview-compat-blank",
        name: "Blank compat",
        provider: "openai-compatible",
        key: "",
        baseUrl: "   ",
      },
    });
    expect(blankCompatEndpoint.credentialStatus).toBe("invalid_format");
    expect(blankCompatEndpoint.credentialIssue).toBe("missing_endpoint");

    const endpointWithUserinfo = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_create", {
      apiKey: {
        id: "preview-compat-userinfo",
        name: "Local compat",
        provider: "openai-compatible",
        key: "",
        baseUrl: "http://user:pass@localhost:8000/v1",
      },
    });
    expect(endpointWithUserinfo.credentialStatus).toBe("invalid_format");
    expect(endpointWithUserinfo.credentialIssue).toBe("missing_endpoint");

    const fixedEndpoint = await invokePreviewCommand<{
      credentialStatus: string;
      credentialIssue: string | null;
    }>("api_key_update", {
      request: {
        id: "preview-compat-userinfo",
        baseUrl: "http://localhost:8000/v1",
      },
    });
    expect(fixedEndpoint.credentialStatus).toBe("usable");
    expect(fixedEndpoint.credentialIssue).toBeNull();
  });

  it("reports the voice activation status and rejects an unknown command", async () => {
    const preferences = await invokePreviewCommand<Record<string, unknown>>(
      "user_preferences_get",
    );
    await invokePreviewCommand("user_preferences_set", {
      preferences: { ...preferences, voiceActivationEnabled: false },
    });
    await expect(invokePreviewCommand("voice_activation_status")).resolves.toBe(
      "Disabled",
    );

    await invokePreviewCommand("user_preferences_set", {
      preferences: { ...preferences, voiceActivationEnabled: true },
    });

    await expect(invokePreviewCommand("voice_activation_status")).resolves.toBe(
      "Armed",
    );

    await expect(
      invokePreviewCommand("voice_activation_bogus"),
    ).rejects.toBeInstanceOf(PreviewOperationError);
  });
});
