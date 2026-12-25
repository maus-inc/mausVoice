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

const month = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}`;
const today = `${month}-${String(new Date().getDate()).padStart(2, "0")}`;

const baseUser: User = {
  id: LOCAL_USER_ID,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-10-08T00:00:00.000Z",
  name: "Morgan Lee",
  bio: null,
  onboarded: true,
  playInteractionChime: true,
  hasFinishedTutorial: true,
  wordsThisMonth: 12_340,
  wordsThisMonthMonth: month,
  wordsTotal: 84_120,
  streak: 7,
  streakRecordedAt: today,
};

describe("Home metric odometer lifecycle", () => {
  let container: HTMLDivElement;
  let root: Root;

  const mount = () => {
    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });
  };

  const setUser = (overrides: Partial<User>) => {
    const state = structuredClone(getAppState());
    state.userById[LOCAL_USER_ID] = { ...baseUser, ...overrides };
    act(() => {
      setAppState(state, true);
    });
  };

  const shownTotal = () =>
    container.querySelector('[data-home-grid-area="total"]')?.textContent ?? "";

  // Settled digits render in stationary windows, so "not rolling" means no
  // digit is in an animated state, not that no digit element exists.
  const animatedDigits = () =>
    container.querySelectorAll(
      '[data-odometer-digit="rolling"], [data-odometer-digit="entering"], [data-odometer-digit="leaving"]',
    ).length;
  const expectNoRoll = () => expect(animatedDigits()).toBe(0);
  const accessibleTotal = () =>
    container
      .querySelector('[data-home-grid-area="total"]')
      ?.querySelector('[data-testid="rolling-number-accessible"]')?.textContent;

  beforeEach(() => {
    vi.useFakeTimers();
    const state = structuredClone(INITIAL_APP_STATE);
    state.initialized = true;
    state.auth = {
      uid: LOCAL_USER_ID,
      email: "preview@mausvoice.local",
      displayName: baseUser.name,
      providers: ["preview"],
    };
    state.userById[LOCAL_USER_ID] = baseUser;
    state.home.dailyActivity = [{ localDate: "2026-10-08", wordCount: 324 }];
    state.home.dailyActivityStatus = "success";
    setAppState(state, true);

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    vi.useRealTimers();
  });

  it("renders the dictation speed help as a named focusable group", () => {
    mount();

    const speed = container.querySelector(
      '[data-home-grid-area="speed"] > div[tabindex="0"]',
    );
    expect(speed?.getAttribute("role")).toBe("group");
    expect(speed?.getAttribute("aria-label")).toBe("Dictation speed");
  });

  it("renders the first visit without an entrance roll and seeds the snapshot", () => {
    mount();

    expect(shownTotal()).toContain("84,120");
    expectNoRoll();
    expect(getAppState().home.metricSnapshot?.wordsTotal).toBe(84_120);
  });

  it("keeps the previous value until the settle delay, then rolls", () => {
    mount();
    setUser({ wordsTotal: 85_000 });

    expect(shownTotal()).toContain("84,120");
    expectNoRoll();

    act(() => {
      vi.advanceTimersByTime(odometer.settleMs - 1);
    });
    expect(shownTotal()).toContain("84,120");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(animatedDigits()).toBeGreaterThan(0);
    expect(accessibleTotal()).toBe("85,000");
  });

  it("coalesces updates during the settle window into one roll to the latest value", () => {
    mount();
    setUser({ wordsTotal: 85_000 });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    setUser({ wordsTotal: 86_000 });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    setUser({ wordsTotal: 87_000 });

    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });

    const values = Array.from(
      container.querySelectorAll('[data-testid="rolling-number-accessible"]'),
      (node) => node.textContent,
    );
    expect(values).toContain("87,000");
    expect(values).not.toContain("85,000");
    expect(values).not.toContain("86,000");
  });

  it("does not replay the roll when returning with unchanged data", () => {
    mount();
    setUser({ wordsTotal: 85_000 });
    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(getAppState().home.metricSnapshot?.wordsTotal).toBe(85_000);

    act(() => root.unmount());
    root = createRoot(container);
    mount();

    expect(shownTotal()).toContain("85,000");
    expectNoRoll();
  });

  it("shows the last snapshot on return and then detects changes made while unmounted", () => {
    mount();
    setUser({ wordsTotal: 85_000 });
    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });

    act(() => root.unmount());
    const state = structuredClone(getAppState());
    state.userById[LOCAL_USER_ID] = { ...baseUser, wordsTotal: 90_000 };
    setAppState(state, true);

    root = createRoot(container);
    mount();

    expect(shownTotal()).toContain("85,000");
    expectNoRoll();

    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });

    expect(accessibleTotal()).toBe("90,000");
  });

  it("does not commit an interrupted roll to the snapshot", () => {
    mount();
    setUser({ wordsTotal: 85_000 });
    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });
    expect(animatedDigits()).toBeGreaterThan(0);

    act(() => root.unmount());

    expect(getAppState().home.metricSnapshot?.wordsTotal).toBe(84_120);
  });

  it("does not roll while the user record is still loading", () => {
    const state = structuredClone(getAppState());
    state.userById = {};
    setAppState(state, true);
    mount();

    expect(shownTotal()).toContain("0");
    expectNoRoll();

    setUser({});

    expect(shownTotal()).toContain("84,120");
    expectNoRoll();
  });

  it("does not roll when an unavailable metric becomes available", () => {
    const state = structuredClone(getAppState());
    state.transcriptionById["speed-one"] = {
      ...sampleTranscription("speed-one"),
      transcript: "one two",
      createdAt: "2026-10-08T12:00:00.000Z",
      createdByUserId: LOCAL_USER_ID,
      audio: { filePath: "preview://speed-one", durationMs: 10_000 },
    };
    setAppState(state, true);
    mount();

    const shownSpeed = () =>
      container.querySelector('[data-home-grid-area="speed"]')?.textContent ??
      "";
    expect(shownSpeed()).toContain("-- WPM");

    const next = structuredClone(getAppState());
    next.transcriptions.transcriptionIds = ["speed-one"];
    act(() => {
      setAppState(next, true);
    });
    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });

    expect(shownSpeed()).toContain("14 WPM");
    expectNoRoll();
  });

  it("keeps speed help visible when the pointer leaves its focused card", async () => {
    mount();
    const card = container.querySelector<HTMLElement>(
      '[data-home-grid-area="speed"] [tabindex="0"]',
    )!;
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
      card.focus();
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain("Dictation speed needs text");
    expect(card.getAttribute("aria-describedby")).toBe(tooltip?.id);
    act(() => {
      card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      card.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      );
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(card.getAttribute("aria-describedby")).toBe(tooltip?.id);
    act(() => card.blur());
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(card.getAttribute("aria-describedby")).toBeNull();
    act(() =>
      card.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(card.getAttribute("aria-describedby")).not.toBeNull();
    act(() =>
      card.dispatchEvent(
        new MouseEvent("mouseout", {
          bubbles: true,
          relatedTarget: document.body,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(card.getAttribute("aria-describedby")).toBeNull();
  });

  it("updates the speed tooltip when only the sample count changes", () => {
    const state = structuredClone(getAppState());
    const row = {
      ...sampleTranscription("speed-one"),
      transcript: "one two",
      createdAt: "2026-10-08T12:00:00.000Z",
      createdByUserId: LOCAL_USER_ID,
      audio: { filePath: "preview://speed-one", durationMs: 10_000 },
    };
    state.transcriptionById["speed-one"] = row;
    state.transcriptionById["speed-two"] = {
      ...row,
      id: "speed-two",
      audio: { filePath: "preview://speed-two", durationMs: 10_000 },
    };
    state.transcriptions.transcriptionIds = ["speed-one"];
    setAppState(state, true);
    mount();

    const speedTitle = () =>
      container
        .querySelector('[data-home-grid-area="speed"] [title]')
        ?.getAttribute("title") ?? "";
    expect(speedTitle()).toContain("last 1 dictation");

    const next = structuredClone(getAppState());
    next.transcriptions.transcriptionIds = ["speed-one", "speed-two"];
    act(() => {
      setAppState(next, true);
    });
    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });

    expect(speedTitle()).toContain("last 2 dictations");
  });
});
