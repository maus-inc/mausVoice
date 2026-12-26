// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@maus-inc/types";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, setAppState } from "../../store";
import { LOCAL_USER_ID } from "../../utils/user.utils";
import { toLocalMonthKey } from "../../utils/date.utils";
import { odometer } from "../../styles/motion";
import { sampleTranscription } from "../../test/helpers/transcription-fixture";

vi.mock("./HomeSideEffects", () => ({ HomeSideEffects: () => null }));
vi.mock("./GettingStartedList", () => ({ GettingStartedList: () => null }));
vi.mock("../common/DictationInstruction", () => ({
  DictationInstruction: () => null,
}));
vi.mock("../transcriptions/TranscriptRow", () => ({
  TranscriptionRow: () => null,
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import HomePage from "./HomePage";

ensureUiHarness();

const previewUser: User = {
  id: LOCAL_USER_ID,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-10-08T00:00:00.000Z",
  name: "Morgan Lee",
  bio: null,
  onboarded: true,
  playInteractionChime: true,
  hasFinishedTutorial: true,
  wordsThisMonth: 12_340,
  wordsThisMonthMonth: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}`,
  wordsTotal: 84_120,
  streak: 7,
  streakRecordedAt: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}`,
};

describe("HomePage analytics", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.initialized = true;
    state.auth = {
      uid: LOCAL_USER_ID,
      email: "preview@mausvoice.local",
      displayName: previewUser.name,
      providers: ["preview"],
    };
    state.userById[LOCAL_USER_ID] = previewUser;
    state.home.dailyActivity = [{ localDate: "2026-10-08", wordCount: 324 }];
    state.home.dailyActivityStatus = "success";
    state.transcriptionById["recent-one"] = {
      ...sampleTranscription("recent-one"),
      transcript: "one two",
      createdAt: "2026-10-08T12:00:00.000Z",
      createdByUserId: LOCAL_USER_ID,
      audio: { filePath: "preview://recent-one", durationMs: 10_000 },
    };
    state.transcriptions.transcriptionIds = ["recent-one", "recent-two"];
    setAppState(state, true);

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("places the compact activity heatmap between the metric cards", () => {
    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });

    expect(container.textContent).toContain("Welcome back, Morgan");
    expect(container.querySelector("h1")?.textContent).toContain(
      "Welcome back, Morgan",
    );
    expect(container.textContent).toContain("Words this month");
    expect(container.textContent).toContain("12,340");
    expect(container.textContent).toContain("Words total");
    expect(container.textContent).toContain("84,120");
    expect(container.textContent).toContain("WPM");
    expect(container.textContent).toContain("Daily activity");
    expect(container.textContent).toContain(
      "Words dictated over the past year",
    );
    const monthLabel = container.querySelector<HTMLElement>(
      '[data-home-grid-area="month"] .MuiTypography-body2',
    );
    const speedDetail = container.querySelector<HTMLElement>(
      '[data-home-grid-area="speed"] .MuiTypography-caption',
    );
    expect(monthLabel).not.toBeNull();
    expect(speedDetail).not.toBeNull();
    expect(window.getComputedStyle(monthLabel!).whiteSpace).toBe("normal");
    expect(window.getComputedStyle(speedDetail!).whiteSpace).toBe("normal");
    expect(
      container.querySelector('[data-testid="home-activity-heatmap"]'),
    ).toBeTruthy();
    expect(
      Array.from(container.querySelectorAll("[data-home-grid-area]"), (item) =>
        item.getAttribute("data-home-grid-area"),
      ),
    ).toEqual(["streak", "month", "total", "speed", "activity"]);

    const analyticsGrid = container.querySelector<HTMLElement>(
      '[data-testid="home-analytics-grid"]',
    );
    const gridClassName = analyticsGrid?.className
      .split(" ")
      .find((className) => className.startsWith("css-"));
    const generatedStyles = Array.from(
      document.querySelectorAll("style[data-emotion]"),
      (style) => style.textContent ?? "",
    )
      .join("\n")
      .replace(/\s+/g, "");

    expect(gridClassName).toBeDefined();
    expect(generatedStyles).toContain("@containerhome-page(min-width:560px)");
    expect(generatedStyles).toContain(`.${gridClassName}{`);
    expect(generatedStyles).toContain(
      'grid-template-areas:"streaktotal""monthspeed""activityactivity"',
    );
    expect(generatedStyles).toContain(
      'grid-template-areas:"streakactivitytotal""monthactivityspeed"',
    );
    expect(
      container.querySelector(
        '[role="img"][aria-label*="Daily word activity"]',
      ),
    ).toBeTruthy();
    expect(
      container.querySelectorAll('[aria-label="Daily word counts"] li').length,
    ).toBeGreaterThan(300);
    expect(container.querySelector(".MuiContainer-maxWidthXl")).toBeTruthy();
    expect(container.textContent).not.toMatch(/on-screen key/i);
    expect(getAppState().home.dailyActivity).toEqual([
      { localDate: "2026-10-08", wordCount: 324 },
    ]);
  });

  it("separates the analytics section from recent transcriptions with a divider", () => {
    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });

    const divider = container.querySelector(
      '[data-testid="home-section-divider"]',
    );
    expect(divider).not.toBeNull();
    const analytics = container.querySelector(
      '[data-testid="home-analytics-grid"]',
    );
    const heading = container.querySelector(
      "#home-recent-transcriptions-heading",
    );
    expect(analytics).not.toBeNull();
    expect(heading).not.toBeNull();
    expect(
      analytics!.compareDocumentPosition(divider!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      divider!.compareDocumentPosition(heading!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([true, false])(
    "exposes the speed explanation on keyboard focus (available: %s)",
    (available) => {
      vi.useFakeTimers();
      try {
        if (!available) {
          const state = structuredClone(getAppState());
          state.transcriptions.transcriptionIds = [];
          setAppState(state, true);
        }
        act(() => {
          root.render(
            <IntlProvider locale="en" messages={en}>
              <MemoryRouter initialEntries={["/dashboard"]}>
                <HomePage />
              </MemoryRouter>
            </IntlProvider>,
          );
        });
        const target = container.querySelector<HTMLElement>(
          '[data-home-grid-area="speed"] [tabindex="0"]',
        );
        expect(target).not.toBeNull();
        act(() => {
          target!.focus();
          vi.advanceTimersByTime(200);
        });
        expect(document.activeElement).toBe(target);
        const tooltip = document.querySelector('[role="tooltip"]');
        expect(tooltip?.textContent).toContain(
          available
            ? "Average words per minute across your last 1 dictation"
            : "Dictation speed needs text and a valid recording duration.",
        );
        expect(target!.getAttribute("aria-describedby")).toBe(tooltip?.id);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps the total metric in the right compact column without speed data", () => {
    const state = structuredClone(getAppState());
    state.transcriptions.transcriptionIds = [];
    setAppState(state, true);

    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });

    const speed = container.querySelector('[data-home-grid-area="speed"]');
    expect(speed?.textContent).toContain("-- WPM");
    expect(speed?.textContent).toContain("Dictation speed unavailable");
    expect(speed?.textContent).not.toContain("faster than typing");
    expect(container.textContent).toContain("84,120");

    const generatedStyles = Array.from(
      document.querySelectorAll("style[data-emotion]"),
      (style) => style.textContent ?? "",
    )
      .join("\n")
      .replace(/\s+/g, "");

    expect(generatedStyles).toContain(
      'grid-template-areas:"streaktotal""monthspeed""activityactivity"',
    );
    expect(generatedStyles).toContain(
      'grid-template-areas:"streakactivitytotal""monthactivityspeed"',
    );
  });

  it("shows WPM without audio and keeps the same grid when eligibility changes", () => {
    vi.useFakeTimers();
    try {
      const state = structuredClone(getAppState());
      const row = state.transcriptionById["recent-one"]!;
      row.audio = undefined;
      row.recordingDurationMs = 10_000;
      setAppState(state, true);
      act(() => {
        root.render(
          <IntlProvider locale="en" messages={en}>
            <MemoryRouter>
              <HomePage />
            </MemoryRouter>
          </IntlProvider>,
        );
      });
      const grid = container.querySelector(
        '[data-testid="home-analytics-grid"]',
      );
      const gridClass = grid?.className;
      expect(
        container.querySelector('[data-home-grid-area="speed"]')?.textContent,
      ).toContain("14 WPM");
      expect(
        container
          .querySelector('[data-home-grid-area="speed"] [title]')
          ?.getAttribute("title"),
      ).toContain("last 1 dictation");
      const unavailable = structuredClone(getAppState());
      unavailable.transcriptionById["recent-one"]!.recordingDurationMs = null;
      act(() => {
        setAppState(unavailable, true);
      });
      expect(grid?.className).toBe(gridClass);
      expect(container.querySelectorAll("[data-home-grid-area]").length).toBe(
        5,
      );
      expect(
        container.querySelector('[data-home-grid-area="speed"]')?.textContent,
      ).toContain("14 WPM");

      act(() => {
        vi.advanceTimersByTime(odometer.settleMs);
      });

      expect(
        container.querySelector('[data-home-grid-area="speed"]')?.textContent,
      ).toContain("-- WPM");
    } finally {
      vi.useRealTimers();
    }
  });
  it("does not show a previous month's cached total as current usage", () => {
    const previousMonth = new Date();
    previousMonth.setDate(1);
    previousMonth.setMonth(previousMonth.getMonth() - 1);
    const state = structuredClone(getAppState());
    state.userById[LOCAL_USER_ID] = {
      ...previewUser,
      wordsThisMonth: 12_340,
      wordsThisMonthMonth: toLocalMonthKey(previousMonth),
    };
    setAppState(state, true);

    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });

    const cards = container.querySelectorAll(".MuiCard-root");
    expect(cards[1]?.textContent).toContain("0");
    expect(cards[1]?.textContent).not.toContain("12,340");
  });

  it("preserves the analytics grid layout across loading and loaded activity states", () => {
    const state = structuredClone(getAppState());
    state.home.dailyActivity = [];
    state.home.dailyActivityStatus = "loading";
    setAppState(state, true);

    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });

    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="activity-heatmap-labels"]'),
    ).not.toBeNull();
    expect(
      container.querySelector(
        '[data-testid="activity-heatmap-legend-skeleton"]',
      ),
    ).not.toBeNull();
    expect(
      Array.from(container.querySelectorAll("[data-home-grid-area]"), (item) =>
        item.getAttribute("data-home-grid-area"),
      ),
    ).toEqual(["streak", "month", "total", "speed", "activity"]);

    const loadingGridClass = container
      .querySelector<HTMLElement>('[data-testid="home-analytics-grid"]')
      ?.className.split(" ")
      .find((className) => className.startsWith("css-"));

    const loaded = structuredClone(getAppState());
    loaded.home.dailyActivity = [{ localDate: "2026-10-08", wordCount: 324 }];
    loaded.home.dailyActivityStatus = "success";

    act(() => {
      setAppState(loaded, true);
    });

    expect(
      container.querySelector('[data-testid="activity-heatmap-skeleton"]'),
    ).toBeNull();
    expect(
      container.querySelectorAll('[data-testid="activity-day"]').length,
    ).toBe(371);
    const loadedGridClass = container
      .querySelector<HTMLElement>('[data-testid="home-analytics-grid"]')
      ?.className.split(" ")
      .find((className) => className.startsWith("css-"));
    expect(loadedGridClass).toBe(loadingGridClass);
  });
});
