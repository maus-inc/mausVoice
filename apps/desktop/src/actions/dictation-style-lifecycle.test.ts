import type { AppTarget, User } from "@maus-inc/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedManualStyles } from "../../test/helpers/tone-test.utils";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";
import { normalizeAppTargetId } from "../utils/apptarget.utils";
import {
  createUtteranceToneSnapshots,
  getEffectiveToneAtFinalize,
  type WritingStyleSwitchRequest,
} from "../utils/dictation-style.utils";
import { getEffectiveStylingMode } from "../utils/feature.utils";
import { getManuallySelectedToneId, toneSnapshot } from "../utils/tone.utils";
import {
  captureDictationStyleAtStop,
  seedDictationStyleAtStart,
} from "../utils/dictation-style-runner";
import { LOCAL_USER_ID } from "../utils/user.utils";

const { invokeMock, appTargetRepo, userRepo } = vi.hoisted(() => ({
  invokeMock: vi.fn<(command: string) => Promise<unknown>>(),
  appTargetRepo: {
    listAppTargets: vi.fn<() => Promise<AppTarget[]>>(),
    upsertAppTarget: vi.fn(),
  },
  userRepo: {
    setMyUser: vi.fn<(user: User) => Promise<User>>(),
    getMyUser: vi.fn<() => Promise<User | null>>(),
  },
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});
vi.mock("../repos", () => ({
  getAppTargetRepo: () => appTargetRepo,
  getUserRepo: () => userRepo,
  getUserPreferencesRepo: () => ({
    getUserPreferences: vi.fn(),
    setUserPreferences: vi.fn(),
  }),
  getStorageRepo: () => ({ getString: vi.fn(), setString: vi.fn() }),
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    verbose: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    stopwatch: (_name: string, fn: () => unknown) => fn(),
  }),
}));

import {
  loadManualStyleForCurrentApp,
  readManualStyleAtStop,
  saveManualStyleForApp,
  setAppTargetTone,
} from "./app-target.actions";
import {
  applyInDictationStyleSwitch,
  applyWritingStyleSelection,
} from "./tone.actions";
import {
  markExplicitManualStyleSatisfiedForApp,
  selectManualStyleNow,
  setSelectedToneId,
} from "./user-style.actions";

const SLACK = "slack";
const GMAIL = "gmail";

let focusedAppId = SLACK;

const appTarget = (id: string, toneId: string | null): AppTarget => ({
  id,
  name: id,
  createdAt: "2026-01-01T00:00:00.000Z",
  toneId,
  iconPath: null,
  pasteKeybind: null,
  insertionMethod: null,
  typingSpeedMs: null,
});

const setAppTone = (id: string, toneId: string | null) => {
  produceAppState((draft) => {
    draft.appTargetById[id] = appTarget(id, toneId);
  });
};

const focusApp = (name: string) => {
  focusedAppId = normalizeAppTargetId(name);
  invokeMock.mockResolvedValue({ appName: name });
};

const selectedToneId = () =>
  getAppState().userById[LOCAL_USER_ID]?.selectedToneId ?? null;

const row = (id: string) => getAppState().appTargetById[id] ?? null;

/** The style the pill names at this instant. */
const displayedToneId = () => getManuallySelectedToneId(getAppState());

/**
 * The tone slice of the dictation lifecycle, in the order
 * `DictationSideEffects` runs it: load the focused app's remembered style, seed
 * the take's start snapshot, snapshot again at stop, resolve the tone the
 * pipeline receives, then save the take's selection back to that app.
 */
const startTake = async () => {
  await loadManualStyleForCurrentApp();
  const store = createUtteranceToneSnapshots();
  seedDictationStyleAtStart(store);
  return store;
};

/** The tone the pipeline receives, from the snapshots and the live state. */
const finalizeToneFor = (store: Awaited<ReturnType<typeof startTake>>) => {
  const { start, stop } = store.read();
  const state = getAppState();
  const live = toneSnapshot(state, getManuallySelectedToneId(state));
  return getEffectiveToneAtFinalize({
    stylingMode: getEffectiveStylingMode(state),
    toneAtStart: start,
    toneAtStop: stop,
    liveTone: live,
    liveSelectionTone: live,
    appTargetTone: toneSnapshot(state, row(focusedAppId)?.toneId ?? null),
  });
};

const stopTake = async (store: Awaited<ReturnType<typeof startTake>>) => {
  captureDictationStyleAtStop(store);
  const finalizeTone = finalizeToneFor(store);
  const target = row(focusedAppId);
  if (target) {
    await saveManualStyleForApp(target, readManualStyleAtStop(getAppState()));
  }
  return finalizeTone.id;
};

const runTake = async () => {
  const store = await startTake();
  return stopTake(store);
};

beforeEach(() => {
  vi.clearAllMocks();
  focusedAppId = SLACK;
  seedManualStyles("default");
  appTargetRepo.listAppTargets.mockImplementation(async () =>
    Object.values(getAppState().appTargetById),
  );
  appTargetRepo.upsertAppTarget.mockImplementation(
    async (params: Omit<AppTarget, "createdAt">) => ({
      ...params,
      createdAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  userRepo.setMyUser.mockImplementation(async (user) => user);
  userRepo.getMyUser.mockResolvedValue(null);
  focusApp("Slack");
  setAppTone(SLACK, "default");
});

afterEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

describe("a style selected while idle", () => {
  it("reaches the pipeline when the app has no remembered style", async () => {
    setAppTone(SLACK, null);
    await applyWritingStyleSelection("email");

    expect(await runTake()).toBe("email");
    expect(displayedToneId()).toBe("email");
  });

  it("is not replaced by a stale app preference at recording start", async () => {
    await applyWritingStyleSelection("email");

    const store = await startTake();

    expect(displayedToneId()).toBe("email");
    expect(store.read().start.id).toBe("email");
    expect(await stopTake(store)).toBe("email");
  });

  it("survives a start where the app style lookup is still in flight", async () => {
    let releaseLookup!: (value: unknown) => void;
    invokeMock.mockReturnValue(
      new Promise((resolve) => {
        releaseLookup = resolve;
      }),
    );

    const starting = loadManualStyleForCurrentApp();
    await applyWritingStyleSelection("email");
    releaseLookup({ appName: "Slack" });
    await starting;

    expect(displayedToneId()).toBe("email");
  });

  it.each<WritingStyleSwitchRequest>([
    { channel: "pill", direction: 1 },
    { channel: "arrows", direction: 1 },
    { channel: "cycle-hotkey", direction: 1 },
    { channel: "hotkey", toneId: "email" },
  ])("wins over the app preference for a $channel switch", async (request) => {
    await applyInDictationStyleSwitch(request);

    expect(displayedToneId()).toBe("email");
    expect(await runTake()).toBe("email");
  });
});

describe("a style switched while recording", () => {
  it("styles the whole utterance when the recording stops", async () => {
    const store = await startTake();
    expect(store.read().start.id).toBe("default");

    await applyInDictationStyleSwitch({ channel: "arrows", direction: 1 });

    expect(await stopTake(store)).toBe("email");
  });

  it("does not restyle an utterance that already stopped", async () => {
    const store = await startTake();
    captureDictationStyleAtStop(store);

    await applyWritingStyleSelection("email");

    expect(finalizeToneFor(store).id).toBe("default");

    // The next recording carries the newer choice.
    expect(await runTake()).toBe("email");
  });
});

describe("a style save that fails", () => {
  it("does not block the recording it was loading for", async () => {
    setAppTone(SLACK, "chat");
    const stored = getAppState().userById[LOCAL_USER_ID] ?? null;
    userRepo.setMyUser.mockRejectedValueOnce(new Error("database is locked"));
    // The failed write re-reads the row and gets what was last stored, which is
    // the selection from before this adoption.
    userRepo.getMyUser.mockResolvedValueOnce(stored);

    // Without the catch this rejects, and the caller fails the start.
    await expect(loadManualStyleForCurrentApp()).resolves.toBeUndefined();
    expect(userRepo.setMyUser).toHaveBeenCalled();

    const store = await startTake();
    expect(store.read().start.id).toBe(displayedToneId());
  });

  it("keeps a saved choice protected when restoring it cannot be written", async () => {
    await applyWritingStyleSelection("email");
    // An app's own style took the live selection while the choice stands.
    selectManualStyleNow("chat", "adopted");
    const stored = structuredClone(getAppState().userById[LOCAL_USER_ID]!);
    userRepo.setMyUser.mockRejectedValueOnce(new Error("database is locked"));
    // The failed write re-reads the row, which still holds the app's style.
    userRepo.getMyUser.mockResolvedValueOnce(stored);

    // The start restores "email", the write fails, and the stored "chat" comes
    // back. The choice is still the newest decision, so the next start has to
    // try the restore again instead of reading the marker as stale and
    // dropping it.
    await loadManualStyleForCurrentApp();
    expect(displayedToneId()).toBe("chat");
    expect(getAppState().local.explicitManualStyleToneId).toBe("email");

    const store = await startTake();
    expect(store.read().start.id).toBe("email");
  });

  it("replaces the provenance of an adoption that could not be saved", async () => {
    await applyWritingStyleSelection("email");
    // An app's own style took the live selection while the choice stands.
    selectManualStyleNow("chat", "adopted");
    // App News already answers the choice, so its start adopts its own style
    // over the live selection.
    setAppTone("news", "default");
    markExplicitManualStyleSatisfiedForApp("news");
    focusApp("News");
    const stored = structuredClone(getAppState().userById[LOCAL_USER_ID]!);
    userRepo.setMyUser.mockRejectedValueOnce(new Error("database is locked"));
    userRepo.getMyUser.mockResolvedValueOnce(stored);

    // The adoption fails and "chat" comes back, so the provenance has to name
    // "chat" rather than the "default" that was never stored. Left naming
    // "default", the next start would read the marker as stale and clear it.
    await loadManualStyleForCurrentApp();
    expect(displayedToneId()).toBe("chat");
    expect(getAppState().local.adoptedManualStyleToneId).toBe("chat");

    focusApp("Slack");
    const store = await startTake();
    expect(store.read().start.id).toBe("email");
  });

  it("keeps the choice retriable after the take saves the failed restore's tone", async () => {
    await applyWritingStyleSelection("email");
    // The app's own style took the live selection while the choice stands.
    selectManualStyleNow("chat", "adopted");
    const stored = structuredClone(getAppState().userById[LOCAL_USER_ID]!);
    // Every user write fails for the length of this take, so the start cannot
    // restore the choice and the live selection stays on the app's tone.
    userRepo.setMyUser.mockRejectedValue(new Error("database is locked"));
    userRepo.getMyUser.mockResolvedValue(stored);

    const store = await startTake();
    expect(displayedToneId()).toBe("chat");
    expect(store.read().start.id).toBe("chat");

    // The take finishes and saves "chat" to the app. That save is not the choice
    // reaching this app, so it must not release the choice.
    expect(await stopTake(store)).toBe("chat");
    expect(row(SLACK)?.toneId).toBe("chat");

    // With the store writable again, the next start restores "email" instead of
    // keeping the fallback the failed restore left behind.
    userRepo.setMyUser.mockImplementation(async (user) => user);
    userRepo.getMyUser.mockResolvedValue(null);
    expect(await runTake()).toBe("email");
    expect(displayedToneId()).toBe("email");
  });
});

describe("an older selection save", () => {
  it("does not rewind a pick made while the save was in flight", async () => {
    // The save for "chat" is in flight. The person picks "email", which writes
    // the row without waiting for that save. Applying the older reply wholesale
    // would put "chat" back, and the start would then see a marker that no
    // longer matches the row and adopt the app's remembered style over it.
    let releaseSave!: (user: User) => void;
    let savedPayload: User | null = null;
    const callsBefore = userRepo.setMyUser.mock.calls.length;
    userRepo.setMyUser.mockImplementationOnce(
      (user) =>
        new Promise<User>((resolve) => {
          savedPayload = user;
          releaseSave = resolve;
        }),
    );

    const savingChat = setSelectedToneId("chat");
    await vi.waitFor(() =>
      expect(userRepo.setMyUser.mock.calls.length).toBe(callsBefore + 1),
    );
    selectManualStyleNow("email", "explicit");
    releaseSave(savedPayload!);
    await savingChat;

    expect(displayedToneId()).toBe("email");
    expect(getAppState().local.explicitManualStyleToneId).toBe("email");
    const store = await startTake();
    expect(store.read().start.id).toBe("email");
  });
});

describe("a choice whose save left nothing stored", () => {
  it("stays protected while the resolver still shows it", async () => {
    // The first active style is the one the person picks, so the resolver's
    // fallback and the choice name the same style.
    produceAppState((draft) => {
      const user = draft.userById[LOCAL_USER_ID];
      if (user) user.activeToneIds = ["email", "default", "chat"];
    });
    await applyWritingStyleSelection("email");
    // The save failed and the reloaded row holds no selection, while the pill
    // still reads the fallback, which is the style the person chose.
    produceAppState((draft) => {
      const user = draft.userById[LOCAL_USER_ID];
      if (user) user.selectedToneId = null;
    });
    expect(displayedToneId()).toBe("email");

    selectManualStyleNow("chat", "adopted");

    expect(getAppState().local.explicitManualStyleToneId).toBe("email");
  });
});

describe("application changes", () => {
  it("loads the new app's style when no explicit choice protects the selection", async () => {
    setAppTone(GMAIL, "chat");
    focusApp("Gmail");

    expect(await runTake()).toBe("chat");
    expect(displayedToneId()).toBe("chat");
  });

  it("keeps the explicit choice, and the pill, on one style for the whole take", async () => {
    await applyWritingStyleSelection("email");
    setAppTone(GMAIL, "chat");
    focusApp("Gmail");

    const store = await startTake();

    expect(displayedToneId()).toBe("email");
    expect(await stopTake(store)).toBe("email");
  });

  it("follows an assignment made after the choice", async () => {
    await applyWritingStyleSelection("email");
    setAppTone(GMAIL, "chat");
    expect(await setAppTargetTone(GMAIL, "chat")).toBe(true);
    focusApp("Gmail");

    expect(await runTake()).toBe("chat");
    expect(displayedToneId()).toBe("chat");
  });
});

describe("persistence across recordings", () => {
  it("keeps the chosen style after a take saved it to the app", async () => {
    await applyWritingStyleSelection("email");

    expect(await runTake()).toBe("email");
    expect(row(SLACK)?.toneId).toBe("email");

    expect(await runTake()).toBe("email");
    expect(displayedToneId()).toBe("email");
  });

  it("still follows the app once the choice became that app's style", async () => {
    await applyWritingStyleSelection("email");
    expect(await runTake()).toBe("email");

    // The take wrote the choice into Slack's row, so Slack answers for itself
    // now. Another app the choice never reached keeps it.
    setAppTone(SLACK, "chat");
    focusApp("Slack");

    expect(await runTake()).toBe("chat");
  });

  it("keeps a rapid burst's last selection", async () => {
    await Promise.all([
      applyWritingStyleSelection("email"),
      applyWritingStyleSelection("chat"),
      applyWritingStyleSelection("email"),
    ]);

    expect(selectedToneId()).toBe("email");
    expect(await runTake()).toBe("email");
  });
});

describe("a choice the live selection has superseded", () => {
  it("is dropped before an app style is adopted, so it cannot come back", async () => {
    await applyWritingStyleSelection("email");
    // A newer pick arrived by a route that does not own the marker, which is
    // the state the resolver already classifies as stale.
    produceAppState((draft) => {
      const user = draft.userById[LOCAL_USER_ID];
      if (user) user.selectedToneId = "default";
    });

    selectManualStyleNow("news", "adopted");

    expect(getAppState().local.explicitManualStyleToneId).toBeNull();
    expect(getAppState().local.adoptedManualStyleToneId).toBe("news");
  });

  it("survives an adoption while it still names the live selection", async () => {
    await applyWritingStyleSelection("email");

    selectManualStyleNow("news", "adopted");

    expect(getAppState().local.explicitManualStyleToneId).toBe("email");
    expect(getAppState().local.adoptedManualStyleToneId).toBe("news");
  });
});

describe("automatic styling", () => {
  it("uses the app's style and leaves the manual selection alone", async () => {
    produceAppState((draft) => {
      const user = draft.userById[LOCAL_USER_ID];
      if (user) user.stylingMode = "app";
    });
    setAppTone(SLACK, "chat");

    const store = await startTake();

    expect(selectedToneId()).toBe("default");
    expect(await stopTake(store)).toBe("chat");
  });
});
