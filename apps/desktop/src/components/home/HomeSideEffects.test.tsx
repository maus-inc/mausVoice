// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import {
  DAILY_ACTIVITY_CHANGED_EVENT,
  notifyDailyActivityChanged,
} from "../../utils/daily-activity.events";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn<() => Promise<void>>(),
  listActivity: vi.fn(),
  listTranscriptions: vi.fn(),
  warning: vi.fn(),
  isTauri: false,
  listen: vi.fn(),
  clearRequested: false,
  clearGeneration: 0,
}));

vi.mock("../../actions/user.actions", () => ({
  refreshCurrentUser: mocks.refresh,
}));
vi.mock("../../repos", () => ({
  getDailyActivityRepo: () => ({ listDailyActivity: mocks.listActivity }),
  getTranscriptionRepo: () => ({
    listTranscriptions: mocks.listTranscriptions,
  }),
}));
vi.mock("../../utils/log.utils", () => ({
  getLogger: () => ({ warning: mocks.warning }),
}));
vi.mock("../../utils/env.utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/env.utils")>();
  return {
    ...actual,
    isTauriRuntime: () => mocks.isTauri,
  };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));
vi.mock("../../utils/local-data-write-gate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../utils/local-data-write-gate")>();
  return {
    ...actual,
    isLocalDataClearRequested: () => mocks.clearRequested,
    getLocalDataClearGeneration: () => mocks.clearGeneration,
  };
});

import { HomeSideEffects } from "./HomeSideEffects";
import { sampleTranscription } from "../../test/helpers/transcription-fixture";
import { getActivityDateRange } from "../../utils/activity-grid.utils";
import {
  DESKTOP_RESUME_EVENT,
  EXTENDED_INACTIVITY_RESUME_MS,
  SUSPEND_GAP_THRESHOLD_MS,
  SUSPEND_HEARTBEAT_INTERVAL_MS,
  notifyDesktopResume,
} from "../../utils/desktop-lifecycle";

ensureUiHarness();

const flushPromises = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const setVisibilityState = (value: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value,
  });
};

describe("HomeSideEffects daily activity refresh", () => {
  let container: HTMLDivElement;
  let root: Root;

  const today = new Date(2026, 9, 8, 12);

  const mount = async (activityDate = today) => {
    act(() => {
      root.render(<HomeSideEffects today={activityDate} />);
    });
    await flushPromises();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isTauri = false;
    mocks.clearRequested = false;
    mocks.clearGeneration = 0;
    setVisibilityState("visible");
    mocks.refresh.mockResolvedValue();
    mocks.listTranscriptions.mockResolvedValue([]);
    mocks.listActivity.mockResolvedValue([
      { localDate: "2026-10-08", wordCount: 42 },
    ]);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => root.unmount());
    container.remove();
    setVisibilityState("visible");
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("reports initial refresh failures through the diagnostic logger", async () => {
    const failure = new Error("refresh failed");
    mocks.refresh.mockRejectedValueOnce(failure);
    await mount();
    expect(mocks.warning).toHaveBeenCalledWith(
      "Failed to refresh home data",
      failure,
    );
  });

  it("loads the visible local-date range and stores the returned totals", async () => {
    await mount();

    const range = getActivityDateRange(today);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledWith(
      range.startDate,
      range.endDate,
    );
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 42 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("does not reload activity or user state on window focus or visibility transitions", async () => {
    await mount();
    mocks.listActivity.mockClear();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();

    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      setVisibilityState("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      setVisibilityState("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.listActivity).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.listTranscriptions).not.toHaveBeenCalled();
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("refreshes activity when a usage update event commits", async () => {
    await mount();
    mocks.listActivity.mockClear();
    mocks.listActivity.mockResolvedValueOnce([
      { localDate: "2026-10-08", wordCount: 75 },
    ]);

    await act(async () => {
      notifyDailyActivityChanged();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 75 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("ignores same-day Date instance changes while reloading on a new local date range", async () => {
    await mount();
    mocks.listActivity.mockClear();

    // A new Date instance representing the same local calendar day keeps the
    // exact same requested [startDate, endDate] range and must not refetch.
    const sameDayLater = new Date(2026, 9, 8, 23, 55);
    await act(async () => {
      root.render(<HomeSideEffects today={sameDayLater} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.listActivity).not.toHaveBeenCalled();

    const nextDay = new Date(2026, 9, 9, 12);
    await act(async () => {
      root.render(<HomeSideEffects today={nextDay} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const range = getActivityDateRange(nextDay);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledWith(
      range.startDate,
      range.endDate,
    );
  });

  it("keeps a failed activity load visible without discarding the page or retrying on focus", async () => {
    mocks.listActivity.mockRejectedValueOnce(new Error("database unavailable"));

    await mount();

    expect(getAppState().home.dailyActivityStatus).toBe("error");
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining("Failed to load daily activity"),
    );

    mocks.listActivity.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(mocks.listActivity).not.toHaveBeenCalled();
    expect(getAppState().home.dailyActivityStatus).toBe("error");
  });

  it("keeps settled non-empty and empty activity visible across background refreshes and recovers from errors", async () => {
    let resolveInitial!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitial = resolve;
        }),
    );

    act(() => {
      root.render(<HomeSideEffects today={today} />);
    });
    expect(getAppState().home.dailyActivityStatus).toBe("loading");

    await act(async () => {
      resolveInitial([{ localDate: "2026-10-08", wordCount: 42 }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivityStatus).toBe("success");

    // Returning to Home (unmount + remount) keeps status at "success" while
    // refreshing in the background so the rendered heatmap does not flash.
    let resolveRefresh!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(<HomeSideEffects today={today} />);
    });
    expect(getAppState().home.dailyActivityStatus).toBe("success");

    await act(async () => {
      resolveRefresh([]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");

    // Empty activity also remains at "success" during background updates.
    let resolveEmptyRefresh!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEmptyRefresh = resolve;
        }),
    );
    act(() => {
      window.dispatchEvent(new Event(DAILY_ACTIVITY_CHANGED_EVENT));
    });
    expect(getAppState().home.dailyActivityStatus).toBe("success");

    await act(async () => {
      resolveEmptyRefresh([]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivityStatus).toBe("success");

    // After a failure, genuine retries (such as an activity event) recover via "loading".
    mocks.listActivity.mockRejectedValueOnce(new Error("temporary failure"));
    await act(async () => {
      notifyDailyActivityChanged();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivityStatus).toBe("error");

    let resolveRetry!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRetry = resolve;
        }),
    );
    act(() => {
      notifyDailyActivityChanged();
    });
    expect(getAppState().home.dailyActivityStatus).toBe("loading");

    await act(async () => {
      resolveRetry([{ localDate: "2026-10-08", wordCount: 99 }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivityStatus).toBe("success");
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 99 },
    ]);
  });

  it("ignores stale responses and late errors from superseded overlapping requests", async () => {
    await mount();

    let resolveFirst!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    let rejectSecond!: (reason?: unknown) => void;
    let resolveThird!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;

    mocks.listActivity
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            rejectSecond = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveThird = resolve;
          }),
      );

    act(() => {
      notifyDailyActivityChanged();
      notifyDailyActivityChanged();
      notifyDailyActivityChanged();
    });

    await act(async () => {
      resolveThird([{ localDate: "2026-10-08", wordCount: 150 }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 150 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");

    await act(async () => {
      resolveFirst([{ localDate: "2026-10-08", wordCount: 10 }]);
      rejectSecond(new Error("stale failure"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 150 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
    expect(mocks.warning).not.toHaveBeenCalled();
  });

  it("ignores in-flight responses after unmount and removes activity listeners", async () => {
    let resolvePending!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );

    act(() => {
      root.render(<HomeSideEffects today={today} />);
    });
    expect(getAppState().home.dailyActivityStatus).toBe("loading");

    act(() => root.unmount());
    root = createRoot(container);

    await act(async () => {
      resolvePending([{ localDate: "2026-10-08", wordCount: 77 }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getAppState().home.dailyActivity).toEqual([]);
    expect(getAppState().home.dailyActivityStatus).toBe("loading");

    mocks.listActivity.mockClear();
    await act(async () => {
      notifyDailyActivityChanged();
      await Promise.resolve();
    });
    expect(mocks.listActivity).not.toHaveBeenCalled();
  });

  it("refreshes user stats, recent transcriptions, and daily activity on native desktop_resume", async () => {
    mocks.isTauri = true;
    let nativeResumeHandler: (() => void) | null = null;
    const unlisten = vi.fn();
    mocks.listen.mockImplementationOnce(
      async (event: string, handler: () => void) => {
        if (event === DESKTOP_RESUME_EVENT) {
          nativeResumeHandler = handler;
        }
        return unlisten;
      },
    );

    await mount();
    expect(nativeResumeHandler).not.toBeNull();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();

    const resumedRow = {
      ...sampleTranscription("resumed-row"),
      transcript: "Persisted while away",
    };
    mocks.listTranscriptions.mockResolvedValueOnce([resumedRow]);
    mocks.listActivity.mockResolvedValueOnce([
      { localDate: "2026-10-08", wordCount: 84 },
    ]);

    await act(async () => {
      nativeResumeHandler!();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    expect(getAppState().transcriptions.transcriptionIds).toEqual([
      "resumed-row",
    ]);
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 84 },
    ]);

    act(() => root.unmount());
    root = createRoot(container);
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("refreshes on suspend-gap and extended inactivity while ignoring short visibility changes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 8, 12, 0, 0));
    await mount();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();

    // Short hidden -> visible transition must not trigger a refresh.
    setVisibilityState("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.setSystemTime(Date.now() + EXTENDED_INACTIVITY_RESUME_MS - 1_000);
    setVisibilityState("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flushPromises();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.listTranscriptions).not.toHaveBeenCalled();
    expect(mocks.listActivity).not.toHaveBeenCalled();

    // Extended hidden -> visible inactivity triggers one coordinated refresh.
    setVisibilityState("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    vi.setSystemTime(Date.now() + EXTENDED_INACTIVITY_RESUME_MS);
    setVisibilityState("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);

    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();

    // Suspend-gap timer wake triggers another coordinated refresh.
    vi.setSystemTime(
      Date.now() + SUSPEND_HEARTBEAT_INTERVAL_MS + SUSPEND_GAP_THRESHOLD_MS,
    );
    await act(async () => {
      vi.advanceTimersByTime(SUSPEND_HEARTBEAT_INTERVAL_MS);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
  });

  it("refreshes user stats and transcriptions alongside daily activity when local date rolls over", async () => {
    await mount();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();

    const nextDay = new Date(2026, 9, 9, 0, 5);
    await act(async () => {
      root.render(<HomeSideEffects today={nextDay} />);
      await Promise.resolve();
      await Promise.resolve();
    });

    const range = getActivityDateRange(nextDay);
    expect(mocks.listActivity).toHaveBeenCalledWith(
      range.startDate,
      range.endDate,
    );
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(1);
  });

  it("reuses an in-flight resume refresh when date range rolls over instead of launching a second forced fetch", async () => {
    await mount();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();

    let resolveResumeRefresh!: () => void;
    let resolveResumeTx!: (
      rows: ReturnType<typeof sampleTranscription>[],
    ) => void;
    let resolveOldRangeActivity!: (
      rows: { localDate: string; wordCount: number }[],
    ) => void;
    let resolveNewRangeActivity!: (
      rows: { localDate: string; wordCount: number }[],
    ) => void;

    mocks.refresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveResumeRefresh = resolve;
        }),
    );
    mocks.listTranscriptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveResumeTx = resolve;
        }),
    );
    mocks.listActivity
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOldRangeActivity = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNewRangeActivity = resolve;
          }),
      );

    act(() => {
      notifyDesktopResume("native");
    });

    const nextDay = new Date(2026, 9, 9, 0, 5);
    act(() => {
      root.render(<HomeSideEffects today={nextDay} />);
    });

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveOldRangeActivity([{ localDate: "2026-10-08", wordCount: 10 }]);
      resolveResumeRefresh();
      resolveResumeTx([sampleTranscription("overnight-row")]);
      resolveNewRangeActivity([{ localDate: "2026-10-09", wordCount: 42 }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getAppState().transcriptions.transcriptionIds).toEqual([
      "overnight-row",
    ]);
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-09", wordCount: 42 },
    ]);
  });

  it("coalesces overlapping resume signals while allowing subsequent resumes after completion", async () => {
    await mount();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();

    let resolveRefresh!: () => void;
    let resolveTranscriptions!: (
      rows: ReturnType<typeof sampleTranscription>[],
    ) => void;
    let resolveActivity!: (
      rows: { localDate: string; wordCount: number }[],
    ) => void;

    mocks.refresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    mocks.listTranscriptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTranscriptions = resolve;
        }),
    );
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveActivity = resolve;
        }),
    );

    act(() => {
      notifyDesktopResume("native");
      notifyDesktopResume("suspend-gap");
      notifyDesktopResume("inactivity");
    });

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRefresh();
      resolveTranscriptions([]);
      resolveActivity([{ localDate: "2026-10-08", wordCount: 55 }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      notifyDesktopResume("native");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(2);
    expect(mocks.listActivity).toHaveBeenCalledTimes(2);
  });

  it("discards in-flight resume refreshes when local data is cleared or Home unmounts", async () => {
    await mount();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();

    let resolvePreClearRefresh!: () => void;
    let resolveTranscriptions!: (
      rows: ReturnType<typeof sampleTranscription>[],
    ) => void;
    let resolveActivity!: (
      rows: { localDate: string; wordCount: number }[],
    ) => void;

    mocks.refresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreClearRefresh = resolve;
        }),
    );
    mocks.listTranscriptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveTranscriptions = resolve;
        }),
    );
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveActivity = resolve;
        }),
    );

    act(() => {
      notifyDesktopResume("native");
    });

    // Simulate local-data clear beginning while the resume refresh is in flight.
    mocks.clearRequested = true;
    mocks.clearGeneration += 1;
    setAppState(structuredClone(INITIAL_APP_STATE), true);

    await act(async () => {
      resolvePreClearRefresh();
      resolveTranscriptions([sampleTranscription("pre-clear-row")]);
      resolveActivity([{ localDate: "2026-10-08", wordCount: 999 }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getAppState().transcriptions.transcriptionIds).toEqual([]);
    expect(getAppState().home.dailyActivity).toEqual([]);

    // Subsequent resume signals while clear is active must remain blocked.
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();
    await act(async () => {
      notifyDesktopResume("native");
      await Promise.resolve();
    });
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.listTranscriptions).not.toHaveBeenCalled();
    expect(mocks.listActivity).not.toHaveBeenCalled();

    // After clear finishes, resume refreshes recover even if a pre-clear call
    // were still pending, and still respect unmount.
    mocks.clearRequested = false;
    let resolveAfterUnmountTx!: (
      rows: ReturnType<typeof sampleTranscription>[],
    ) => void;
    let resolveAfterUnmountActivity!: (
      rows: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listTranscriptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAfterUnmountTx = resolve;
        }),
    );
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAfterUnmountActivity = resolve;
        }),
    );

    act(() => {
      notifyDesktopResume("native");
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    root = createRoot(container);

    await act(async () => {
      resolveAfterUnmountTx([sampleTranscription("after-unmount-row")]);
      resolveAfterUnmountActivity([
        { localDate: "2026-10-08", wordCount: 123 },
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getAppState().transcriptions.transcriptionIds).toEqual([]);
    expect(getAppState().home.dailyActivity).toEqual([]);
  });

  it("triggers a fresh fetch on resume even when initial mount hydration is still pending", async () => {
    let resolveInitialUser!: () => void;
    let resolveInitialTx!: (
      rows: ReturnType<typeof sampleTranscription>[],
    ) => void;
    let resolveInitialActivity!: (
      rows: { localDate: string; wordCount: number }[],
    ) => void;
    let resolveResumeUser!: () => void;
    let resolveResumeTx!: (
      rows: ReturnType<typeof sampleTranscription>[],
    ) => void;
    let resolveResumeActivity!: (
      rows: { localDate: string; wordCount: number }[],
    ) => void;

    mocks.refresh
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitialUser = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveResumeUser = resolve;
          }),
      );
    mocks.listTranscriptions
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitialTx = resolve;
          }),
      )
      // Mount also runs resumeAllInterruptedPostProcessEditRetries(), which scans once.
      .mockResolvedValueOnce([])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveResumeTx = resolve;
          }),
      );
    mocks.listActivity
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitialActivity = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveResumeActivity = resolve;
          }),
      );

    await act(async () => {
      root.render(<HomeSideEffects today={new Date(2026, 9, 8)} />);
    });

    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(2);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);

    // Resume fires while the initial mount requests are still in flight.
    act(() => {
      notifyDesktopResume("native");
      notifyDesktopResume("inactivity");
    });

    expect(mocks.refresh).toHaveBeenCalledTimes(2);
    expect(mocks.listTranscriptions).toHaveBeenCalledTimes(3);
    expect(mocks.listActivity).toHaveBeenCalledTimes(2);

    // Resume completes first; stale initial responses arriving later must be ignored.
    await act(async () => {
      resolveResumeUser();
      resolveResumeTx([sampleTranscription("fresh-resume-row")]);
      resolveResumeActivity([{ localDate: "2026-10-08", wordCount: 300 }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      resolveInitialUser();
      resolveInitialTx([sampleTranscription("stale-initial-row")]);
      resolveInitialActivity([{ localDate: "2026-10-08", wordCount: 10 }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getAppState().transcriptions.transcriptionIds).toEqual([
      "fresh-resume-row",
    ]);
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 300 },
    ]);
  });
});
