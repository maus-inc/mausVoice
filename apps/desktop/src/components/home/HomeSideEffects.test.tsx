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

import { HomeSideEffects } from "./HomeSideEffects";
import { getActivityDateRange } from "../../utils/activity-grid.utils";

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
});
