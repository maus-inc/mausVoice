// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@maus-inc/types";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import { sampleTranscription } from "../../test/helpers/transcription-fixture";
import { getActivityDateRange } from "../../utils/activity-grid.utils";
import { notifyDailyActivityChanged } from "../../utils/daily-activity.events";
import { LOCAL_USER_ID } from "../../utils/user.utils";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn<() => Promise<void>>(),
  listActivity: vi.fn(),
  listTranscriptions: vi.fn(),
  warning: vi.fn(),
  showError: vi.fn(),
  platform: "windows",
  window: {
    minimize: vi.fn(() => Promise.resolve(undefined)),
    maximize: vi.fn(() => Promise.resolve(undefined)),
    unmaximize: vi.fn(() => Promise.resolve(undefined)),
    close: vi.fn(() => Promise.resolve(undefined)),
    startDragging: vi.fn(() => Promise.resolve(undefined)),
    isMaximized: vi.fn(() => Promise.resolve(false)),
    innerSize: vi.fn(() => Promise.resolve({ width: 1200, height: 800 })),
    innerPosition: vi.fn(() => Promise.resolve({ x: 0, y: 0 })),
    cursorPosition: vi.fn(() => Promise.resolve({ x: 400, y: 20 })),
    currentMonitor: vi.fn(() =>
      Promise.resolve({ workArea: { position: { x: 0, y: 0 } } }),
    ),
    availableMonitors: vi.fn(() => Promise.resolve([])),
    setPosition: vi.fn(() => Promise.resolve(undefined)),
    onResized: vi.fn((handler: () => void) => {
      handler();
      return Promise.resolve(() => undefined);
    }),
    scaleFactor: vi.fn(() => Promise.resolve(1)),
  },
}));

vi.mock("../../actions/user.actions", () => ({
  refreshCurrentUser: mocks.refresh,
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.showError,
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
vi.mock("../../utils/platform.utils", () => ({
  getPlatform: () => mocks.platform,
}));
vi.mock("../../utils/env.utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/env.utils")>();
  return {
    ...actual,
    isTauriRuntime: () => true,
  };
});
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => mocks.window,
  cursorPosition: () => mocks.window.cursorPosition(),
  currentMonitor: () => mocks.window.currentMonitor(),
  availableMonitors: () => mocks.window.availableMonitors(),
}));
vi.mock("./GettingStartedList", () => ({ GettingStartedList: () => null }));
vi.mock("../common/DictationInstruction", () => ({
  DictationInstruction: () => null,
}));
vi.mock("../migration/VoquillMigrationBanner", () => ({
  VoquillMigrationBanner: () => null,
}));
vi.mock("../transcriptions/TranscriptRow", () => ({
  TranscriptionRow: () => null,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { useWindowDrag } from "../root/useWindowDrag";
import HomePage from "./HomePage";

ensureUiHarness();

const setVisibilityState = (value: DocumentVisibilityState) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value,
  });
};

const DragAndHomeShell = ({ maximized }: { maximized: boolean }) => {
  const maximizedRef = useRef<boolean | undefined>(maximized);
  maximizedRef.current = maximized;
  const dragHandlers = useWindowDrag(
    maximizedRef,
    () => undefined,
    () => undefined,
  );

  return (
    <div>
      <div data-testid="drag-handle" {...dragHandlers} />
      <HomePage />
    </div>
  );
};

const previewUser: User = {
  id: LOCAL_USER_ID,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-10-08T00:00:00.000Z",
  name: "Morgan Lee",
  bio: null,
  onboarded: true,
  playInteractionChime: true,
  hasFinishedTutorial: true,
  wordsThisMonth: 120,
  wordsThisMonthMonth: "2026-10",
  wordsTotal: 500,
  streak: 3,
  streakRecordedAt: "2026-10-08",
};

describe("HomePage activity heatmap stability across window drag and focus", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 8, 12, 0, 0));
    vi.clearAllMocks();
    setVisibilityState("visible");
    mocks.platform = "windows";
    mocks.refresh.mockResolvedValue();
    mocks.listTranscriptions.mockResolvedValue([]);
    mocks.listActivity.mockResolvedValue([
      { localDate: "2026-10-08", wordCount: 42 },
    ]);
    mocks.window.onResized.mockImplementation((handler: () => void) => {
      handler();
      return Promise.resolve(() => undefined);
    });
    mocks.window.unmaximize.mockImplementation(() =>
      Promise.resolve(undefined),
    );
    mocks.window.startDragging.mockImplementation(() => {
      // Simulate OS/WebView focus churn emitted around a native drag gesture.
      window.dispatchEvent(new Event("blur"));
      setVisibilityState("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      setVisibilityState("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      return Promise.resolve(undefined);
    });

    const state = structuredClone(INITIAL_APP_STATE);
    state.initialized = true;
    state.auth = {
      uid: LOCAL_USER_ID,
      email: "preview@mausvoice.local",
      displayName: previewUser.name,
      providers: ["preview"],
    };
    state.userById[LOCAL_USER_ID] = previewUser;
    state.transcriptionById["recent-one"] = {
      ...sampleTranscription("recent-one"),
      createdByUserId: LOCAL_USER_ID,
      createdAt: "2026-10-08T12:00:00.000Z",
    };
    state.transcriptions.transcriptionIds = ["recent-one"];
    setAppState(state, true);

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    setVisibilityState("visible");
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  const renderShell = (maximized = false) => {
    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <DragAndHomeShell maximized={maximized} />
          </MemoryRouter>
        </IntlProvider>,
      );
    });
  };

  it("keeps the heatmap rendered without reloading during title-bar drags and focus changes, while updating on genuine activity and midnight rollover", async () => {
    let resolveInitial!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveInitial = resolve;
        }),
    );

    renderShell(true);
    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).not.toBeNull();
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveInitial([{ localDate: "2026-10-08", wordCount: 42 }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(
      container.querySelectorAll('[data-testid="activity-day"]'),
    ).toHaveLength(371);
    expect(container.textContent).toContain("1 active day");

    // Dragging the maximized title bar triggers restore + startDragging +
    // focus/visibility events; Home must neither refetch nor flash skeleton.
    const handle = container.querySelector<HTMLElement>(
      '[data-testid="drag-handle"]',
    )!;
    mocks.listActivity.mockClear();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();

    await act(async () => {
      handle.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          buttons: 1,
          detail: 1,
          clientX: 200,
          clientY: 16,
        }),
      );
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          buttons: 1,
          clientX: 220,
          clientY: 40,
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mocks.window.unmaximize).toHaveBeenCalledTimes(1);
    expect(mocks.window.startDragging).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.listTranscriptions).not.toHaveBeenCalled();
    expect(getAppState().home.dailyActivityStatus).toBe("success");
    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(
      container.querySelectorAll('[data-testid="activity-day"]'),
    ).toHaveLength(371);

    // Genuine dictation updates refresh seamlessly in the background without a skeleton.
    let resolveUpdate!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );

    act(() => {
      notifyDailyActivityChanged();
    });
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    expect(getAppState().home.dailyActivityStatus).toBe("success");
    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(
      container.querySelectorAll('[data-testid="activity-day"]'),
    ).toHaveLength(371);

    await act(async () => {
      resolveUpdate([
        { localDate: "2026-10-08", wordCount: 42 },
        { localDate: "2026-10-07", wordCount: 15 },
      ]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("2 active days");

    // Focusing later on the same local calendar day keeps the same range and does not refetch.
    mocks.listActivity.mockClear();
    vi.setSystemTime(new Date(2026, 9, 8, 23, 55, 0));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.listActivity).not.toHaveBeenCalled();

    // Once midnight advances, useLocalToday rolls forward on focus and fetches the new range.
    mocks.listActivity.mockResolvedValueOnce([
      { localDate: "2026-10-09", wordCount: 10 },
      { localDate: "2026-10-08", wordCount: 42 },
      { localDate: "2026-10-07", wordCount: 15 },
    ]);
    vi.setSystemTime(new Date(2026, 9, 9, 0, 5, 0));

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });

    const nextRange = getActivityDateRange(new Date(2026, 9, 9, 12));
    expect(mocks.listActivity).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).toHaveBeenCalledWith(
      nextRange.startDate,
      nextRange.endDate,
    );
    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain("3 active days");
  });

  it("keeps empty activity rendered across window drags, focus churn, and background refreshes", async () => {
    mocks.listActivity.mockResolvedValue([]);
    renderShell(false);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain(
      "Your dictation activity will appear here.",
    );

    const handle = container.querySelector<HTMLElement>(
      '[data-testid="drag-handle"]',
    )!;
    mocks.listActivity.mockClear();
    mocks.refresh.mockClear();
    mocks.listTranscriptions.mockClear();

    await act(async () => {
      handle.dispatchEvent(
        new MouseEvent("mousedown", {
          bubbles: true,
          button: 0,
          buttons: 1,
          detail: 1,
          clientX: 100,
          clientY: 16,
        }),
      );
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          buttons: 1,
          clientX: 112,
          clientY: 16,
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(mocks.window.startDragging).toHaveBeenCalledTimes(1);
    expect(mocks.listActivity).not.toHaveBeenCalled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(mocks.listTranscriptions).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain(
      "Your dictation activity will appear here.",
    );

    let resolveEmptyUpdate!: (
      value: { localDate: string; wordCount: number }[],
    ) => void;
    mocks.listActivity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEmptyUpdate = resolve;
        }),
    );

    act(() => {
      notifyDailyActivityChanged();
    });
    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(container.textContent).toContain(
      "Your dictation activity will appear here.",
    );

    await act(async () => {
      resolveEmptyUpdate([]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
  });
});
