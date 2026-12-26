// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transcription, User } from "@maus-inc/types";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import {
  getAppState,
  produceAppState,
  setAppState,
  useAppStore,
} from "../../store";
import { odometer } from "../../styles/motion";
import { sampleTranscription } from "../../test/helpers/transcription-fixture";
import { getActivityDateRange } from "../../utils/activity-grid.utils";
import { DESKTOP_RESUME_EVENT } from "../../utils/desktop-lifecycle";
import { LOCAL_USER_ID } from "../../utils/user.utils";

const mocks = vi.hoisted(() => ({
  currentUser: null as User | null,
  refreshCurrentUser: vi.fn<() => Promise<void>>(),
  listTranscriptions: vi.fn<() => Promise<Transcription[]>>(),
  listActivity: vi.fn(),
  listen: vi.fn(),
  unlisten: vi.fn(),
  nativeResumeHandler: null as (() => void) | null,
}));

vi.mock("../../actions/user.actions", () => ({
  refreshCurrentUser: mocks.refreshCurrentUser,
}));
vi.mock("../../repos", () => ({
  getDailyActivityRepo: () => ({ listDailyActivity: mocks.listActivity }),
  getTranscriptionRepo: () => ({
    listTranscriptions: mocks.listTranscriptions,
  }),
}));
vi.mock("../../utils/env.utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/env.utils")>();
  return {
    ...actual,
    isTauriRuntime: () => true,
  };
});
vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));
vi.mock("./GettingStartedList", () => ({ GettingStartedList: () => null }));
vi.mock("../common/DictationInstruction", () => ({
  DictationInstruction: () => null,
}));
vi.mock("../migration/VoquillMigrationBanner", () => ({
  VoquillMigrationBanner: () => null,
}));
vi.mock("../transcriptions/TranscriptRow", () => ({
  TranscriptionRow: ({ id }: { id: string }) => {
    const transcript = useAppStore(
      (state) => state.transcriptionById[id]?.transcript ?? "",
    );
    return <div data-testid={`recent-row-${id}`}>{transcript}</div>;
  },
}));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import HomePage from "./HomePage";

ensureUiHarness();

const flushPromises = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const makeUser = (overrides: Partial<User> = {}): User => ({
  id: LOCAL_USER_ID,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-10-08T12:00:00.000Z",
  name: "Morgan Lee",
  bio: null,
  onboarded: true,
  playInteractionChime: true,
  hasFinishedTutorial: true,
  wordsThisMonth: 12_340,
  wordsThisMonthMonth: "2026-10",
  wordsTotal: 84_120,
  streak: 7,
  streakRecordedAt: "2026-10-08",
  ...overrides,
});

const makeTranscript = (
  id: string,
  transcript: string,
  createdAt: string,
  recordingDurationMs = 61_500,
): Transcription => ({
  ...sampleTranscription(id),
  transcript,
  createdByUserId: LOCAL_USER_ID,
  createdAt,
  recordingDurationMs,
});

describe("HomePage resume lifecycle integration", () => {
  let container: HTMLDivElement;
  let root: Root;

  const mountHome = async () => {
    act(() => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <MemoryRouter initialEntries={["/dashboard"]}>
            <HomePage />
          </MemoryRouter>
        </IntlProvider>,
      );
    });
    await flushPromises();
  };

  const areaText = (area: string) =>
    container.querySelector(`[data-home-grid-area="${area}"]`)?.textContent ??
    "";

  // Settled digits render in stationary windows, so "no roll" means no digit
  // is in an animated state.
  const animatedDigits = () =>
    container.querySelectorAll(
      '[data-odometer-digit="rolling"], [data-odometer-digit="entering"], [data-odometer-digit="leaving"]',
    ).length;
  const expectNoRoll = () => expect(animatedDigits()).toBe(0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 8, 12, 0, 0));
    vi.clearAllMocks();
    mocks.nativeResumeHandler = null;
    mocks.listen.mockImplementation(
      async (event: string, handler: () => void) => {
        if (event === DESKTOP_RESUME_EVENT) {
          mocks.nativeResumeHandler = handler;
        }
        return mocks.unlisten;
      },
    );

    const initialUser = makeUser();
    mocks.currentUser = initialUser;
    mocks.refreshCurrentUser.mockImplementation(async () => {
      const next = mocks.currentUser;
      if (!next) return;
      produceAppState((draft) => {
        draft.userById[LOCAL_USER_ID] = next;
      });
    });

    const olderRow = makeTranscript(
      "t-old",
      "one two three four five six seven eight nine ten",
      "2026-10-08T08:00:00.000Z",
      61_500, // 10 words / 1 min (after 1500ms silence padding) = 10 WPM
    );
    mocks.listTranscriptions.mockResolvedValue([olderRow]);
    mocks.listActivity.mockResolvedValue([
      { localDate: "2026-10-08", wordCount: 400 },
    ]);

    const state = structuredClone(INITIAL_APP_STATE);
    state.initialized = true;
    state.auth = {
      uid: LOCAL_USER_ID,
      email: "preview@mausvoice.local",
      displayName: initialUser.name,
      providers: ["preview"],
    };
    state.userById[LOCAL_USER_ID] = initialUser;
    state.transcriptionById[olderRow.id] = olderRow;
    state.transcriptions.transcriptionIds = [olderRow.id];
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

  it("refreshes recent transcriptions, user stats, activity, and odometer from settled snapshot on resume", async () => {
    await mountHome();

    expect(mocks.nativeResumeHandler).not.toBeNull();
    expect(areaText("total")).toContain("84,120");
    expect(areaText("month")).toContain("12,340");
    expect(areaText("streak")).toContain("7");
    expect(areaText("speed")).toContain("10");
    expect(container.textContent).toContain(
      "one two three four five six seven eight nine ten",
    );
    expect(container.textContent).toContain("1 active day");
    expectNoRoll();

    // Ordinary focus changes do not trigger refreshes or odometer rolls.
    mocks.refreshCurrentUser.mockClear();
    mocks.listTranscriptions.mockClear();
    mocks.listActivity.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.refreshCurrentUser).not.toHaveBeenCalled();
    expect(mocks.listTranscriptions).not.toHaveBeenCalled();
    expect(mocks.listActivity).not.toHaveBeenCalled();

    // Persist new dictation data while Home stays mounted, then emit desktop_resume.
    const newlyPersistedRow = makeTranscript(
      "t-new",
      "Shipped the desktop resume refresh fix today and verified thirty words total across two clean runs for twenty words per minute average speed without any navigation away from home",
      "2026-10-08T15:30:00.000Z",
      61_500, // 30 words / 1 min -> (10 + 30) / 2 = 20 WPM
    );
    mocks.currentUser = makeUser({
      wordsTotal: 85_000,
      wordsThisMonth: 13_220,
      streak: 8,
    });
    mocks.listTranscriptions.mockResolvedValue([
      newlyPersistedRow,
      makeTranscript(
        "t-old",
        "one two three four five six seven eight nine ten",
        "2026-10-08T08:00:00.000Z",
        61_500,
      ),
    ]);
    mocks.listActivity.mockResolvedValue([
      { localDate: "2026-10-08", wordCount: 880 },
      { localDate: "2026-10-07", wordCount: 210 },
    ]);

    await act(async () => {
      mocks.nativeResumeHandler!();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Newly persisted transcription & heatmap activity appear without navigation.
    expect(container.textContent).toContain(
      "Shipped the desktop resume refresh fix today",
    );
    expect(container.textContent).toContain("2 active days");

    // Metrics hold their previous settled snapshot until odometer.settleMs,
    // then roll smoothly to the refreshed values.
    expect(areaText("total")).toContain("84,120");
    expectNoRoll();

    await act(async () => {
      vi.advanceTimersByTime(odometer.settleMs);
    });

    expect(animatedDigits()).toBeGreaterThan(0);
    expect(areaText("total")).toContain("85,000");
    expect(areaText("month")).toContain("13,220");
    expect(areaText("streak")).toContain("8");
    expect(areaText("speed")).toContain("20");

    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expectNoRoll();
    expect(getAppState().home.metricSnapshot?.wordsTotal).toBe(85_000);

    // Unchanged metrics on a subsequent resume do not replay the odometer.
    await act(async () => {
      mocks.nativeResumeHandler!();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });

    expectNoRoll();
    expect(areaText("total")).toContain("85,000");
  });

  it("rolls local today, activity range, and monthly stats forward on overnight resume", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 22, 0, 0));
    mocks.currentUser = makeUser({
      wordsThisMonth: 4_500,
      wordsThisMonthMonth: "2026-10",
      wordsTotal: 20_000,
      streak: 5,
      streakRecordedAt: "2026-10-31",
    });
    const state = structuredClone(getAppState());
    state.userById[LOCAL_USER_ID] = mocks.currentUser;
    setAppState(state, true);

    await mountHome();
    expect(areaText("month")).toContain("4,500");

    // Advance across midnight and month boundary while asleep, then emit resume.
    vi.setSystemTime(new Date(2026, 10, 1, 9, 15, 0));
    mocks.listActivity.mockClear();
    mocks.currentUser = makeUser({
      wordsThisMonth: 180,
      wordsThisMonthMonth: "2026-11",
      wordsTotal: 20_180,
      streak: 6,
      streakRecordedAt: "2026-11-01",
    });
    mocks.listActivity.mockResolvedValue([
      { localDate: "2026-11-01", wordCount: 180 },
      { localDate: "2026-10-31", wordCount: 500 },
    ]);

    await act(async () => {
      mocks.nativeResumeHandler!();
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(odometer.settleMs);
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });

    const novemberRange = getActivityDateRange(new Date(2026, 10, 1, 12));
    expect(mocks.listActivity).toHaveBeenLastCalledWith(
      novemberRange.startDate,
      novemberRange.endDate,
    );
    expect(areaText("month")).toContain("180");
    expect(areaText("total")).toContain("20,180");
    expect(areaText("streak")).toContain("6");
    expect(container.textContent).toContain("2 active days");
  });
});
