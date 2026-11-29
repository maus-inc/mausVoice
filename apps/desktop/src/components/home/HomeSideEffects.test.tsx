// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import { DAILY_ACTIVITY_CHANGED_EVENT } from "../../utils/daily-activity.events";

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

describe("HomeSideEffects daily activity refresh", () => {
  let container: HTMLDivElement;
  let root: Root;

  const today = new Date(2026, 9, 8, 12);

  const mount = async (activityDate = today) => {
    act(() => {
      root.render(<HomeSideEffects today={activityDate} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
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
    expect(mocks.listActivity).toHaveBeenCalledWith(
      range.startDate,
      range.endDate,
    );
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 42 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("does not refetch activity on incidental focus or visibility changes", async () => {
    await mount();
    mocks.listActivity.mockClear();
    mocks.refresh.mockClear();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(mocks.listActivity).not.toHaveBeenCalled();
    // The profile resync on focus is unrelated behavior and must survive.
    expect(mocks.refresh).toHaveBeenCalledTimes(1);

    const setVisibility = (value: DocumentVisibilityState) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => value,
      });
    };
    try {
      setVisibility("hidden");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await Promise.resolve();
      });
      expect(mocks.refresh).toHaveBeenCalledTimes(1);

      setVisibility("visible");
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await Promise.resolve();
      });
      expect(mocks.listActivity).not.toHaveBeenCalled();
      expect(mocks.refresh).toHaveBeenCalledTimes(2);
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("refreshes activity when a usage event commits and keeps settled content visible", async () => {
    await mount();
    mocks.listActivity.mockClear();

    let resolveRefresh!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    act(() => {
      window.dispatchEvent(new Event(DAILY_ACTIVITY_CHANGED_EVENT));
    });
    const range = getActivityDateRange(today);
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledWith(
      range.startDate,
      range.endDate,
    );
    // A background refresh must not regress status or discard loaded data.
    expect(getAppState().home.dailyActivityStatus).toBe("success");
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 42 },
    ]);

    await act(async () => {
      resolveRefresh([{ localDate: "2026-10-08", wordCount: 84 }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 84 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("loads the new local date range when midnight advances the date", async () => {
    await mount();
    mocks.listActivity.mockClear();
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

  it("keeps an empty activity result stable during a background refresh", async () => {
    mocks.listActivity.mockResolvedValue([]);
    await mount();
    expect(getAppState().home.dailyActivity).toEqual([]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
    mocks.listActivity.mockClear();

    let resolveRefresh!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    act(() => {
      window.dispatchEvent(new Event(DAILY_ACTIVITY_CHANGED_EVENT));
    });
    // An empty-but-settled heatmap must not fall back to the skeleton while
    // the first usage of the day is being fetched.
    expect(getAppState().home.dailyActivityStatus).toBe("success");
    expect(getAppState().home.dailyActivity).toEqual([]);

    await act(async () => {
      resolveRefresh([{ localDate: "2026-10-08", wordCount: 5 }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 5 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("ignores a stale activity response once a newer range request starts", async () => {
    let resolveStale!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    act(() => {
      root.render(<HomeSideEffects today={today} />);
    });

    const nextDay = new Date(2026, 9, 9, 12);
    mocks.listActivity.mockResolvedValueOnce([
      { localDate: "2026-10-09", wordCount: 7 },
    ]);
    await act(async () => {
      root.render(<HomeSideEffects today={nextDay} />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-09", wordCount: 7 },
    ]);

    await act(async () => {
      resolveStale([{ localDate: "2026-10-08", wordCount: 999 }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-09", wordCount: 7 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
  });

  it("keeps a failed activity load visible without discarding the page", async () => {
    mocks.listActivity.mockRejectedValueOnce(new Error("database unavailable"));

    await mount();

    expect(getAppState().home.dailyActivityStatus).toBe("error");
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining("Failed to load daily activity"),
    );
  });

  it("marks initial load as loading, avoids regressing status on subsequent refreshes, and retries from error", async () => {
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

    // Returning to Home (unmount + remount) must keep status at "success"
    // while refreshing so the rendered heatmap does not flash back to a
    // skeleton.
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
      resolveRefresh([{ localDate: "2026-10-08", wordCount: 84 }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 84 },
    ]);
    expect(getAppState().home.dailyActivityStatus).toBe("success");

    // After a failure, the next usage event retries through "loading".
    mocks.listActivity.mockRejectedValueOnce(new Error("temporary failure"));
    await act(async () => {
      window.dispatchEvent(new Event(DAILY_ACTIVITY_CHANGED_EVENT));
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
      window.dispatchEvent(new Event(DAILY_ACTIVITY_CHANGED_EVENT));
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
});
