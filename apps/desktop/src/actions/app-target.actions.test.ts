import type { AppTarget } from "@maus-inc/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";
import { localProfileToneId } from "../utils/local-style/local-style.types";
import { LOCAL_USER_ID } from "../utils/user.utils";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
  type LocalDataWriteLease,
} from "../utils/local-data-write-gate";
import { createDefaultPreferences } from "./user-actions-core";
import {
  clearDeletedToneAssignments,
  loadManualStyleForCurrentApp,
  saveManualStyleForApp,
  loadAppTargets,
  setAppTargetTone,
  setAppTargetTypingSpeed,
  setAppTargetInsertionMethod,
} from "./app-target.actions";
import type { ManualStyleAtStop } from "./app-target.actions";
import { selectManualStyleNow } from "./user-style.actions";

const { upsertAppTargetMock, listAppTargetsMock, getLoggerMock, invokeMock } =
  vi.hoisted(() => ({
    listAppTargetsMock: vi.fn<() => Promise<AppTarget[]>>(),
    invokeMock: vi.fn<(command: string) => Promise<unknown>>(),
    upsertAppTargetMock: vi.fn(
      (
        params: {
          id: string;
          name: string;
          toneId: string | null;
          iconPath: string | null;
          pasteKeybind: string | null;
          insertionMethod: string | null;
          typingSpeedMs: number | null;
        },
        _lease?: LocalDataWriteLease,
      ): AppTarget | Promise<AppTarget> => {
        return {
          id: params.id,
          name: params.name,
          createdAt: "2026-01-01T00:00:00.000Z",
          toneId: params.toneId,
          iconPath: params.iconPath,
          pasteKeybind: params.pasteKeybind,
          insertionMethod: params.insertionMethod,
          typingSpeedMs: params.typingSpeedMs,
        } satisfies AppTarget;
      },
    ),
    getLoggerMock: {
      verbose: vi.fn(),
      info: vi.fn(),
      warning: vi.fn(),
      error: vi.fn(),
    },
  }));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});

vi.mock("../repos", () => ({
  getAppTargetRepo: () => ({
    upsertAppTarget: upsertAppTargetMock,
    listAppTargets: listAppTargetsMock,
  }),
  getUserRepo: () => ({
    setMyUser: vi.fn((user: unknown) => Promise.resolve(user)),
    getMyUser: vi.fn(() => Promise.resolve(null)),
  }),
  getStorageRepo: () => ({ getString: vi.fn(), setString: vi.fn() }),
}));

vi.mock("../utils/log.utils", () => ({ getLogger: () => getLoggerMock }));

const targetWithTone = (id: string, toneId: string | null): AppTarget => ({
  id,
  name: "TestApp",
  createdAt: "2026-01-01T00:00:00.000Z",
  toneId,
  iconPath: null,
  pasteKeybind: null,
  insertionMethod: null,
  typingSpeedMs: null,
});

const seedAppTarget = (target: AppTarget) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.appTargetById = { [target.id]: target };
  state.userById[LOCAL_USER_ID] = {
    id: LOCAL_USER_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    name: "Tester",
    onboarded: true,
    playInteractionChime: true,
    hasFinishedTutorial: true,
    wordsThisMonth: 0,
    wordsTotal: 0,
    stylingMode: "manual",
    selectedToneId: "default",
    activeToneIds: ["default", "email"],
  };
  state.toneById = {
    default: {
      id: "default",
      name: "Polished",
      promptTemplate: "",
      isSystem: true,
      createdAt: 0,
      sortOrder: 0,
    },
    email: {
      id: "email",
      name: "Email",
      promptTemplate: "",
      isSystem: true,
      createdAt: 0,
      sortOrder: 0,
    },
    formal: {
      id: "formal",
      name: "Formal",
      promptTemplate: "",
      isSystem: true,
      createdAt: 0,
      sortOrder: 0,
    },
  };
  setAppState(state, true);
};
beforeEach(() => {
  listAppTargetsMock.mockImplementation(() =>
    Promise.resolve(Object.values(getAppState().appTargetById)),
  );
});

const atStop = (
  toneId: string | null,
  overrides: Partial<ManualStyleAtStop> = {},
): ManualStyleAtStop => ({
  toneId,
  stylingMode: "manual",
  choiceVersion: getAppState().local.explicitManualStyleChoiceVersion,
  ...overrides,
});

const seededUser = () => {
  const user = getAppState().userById[LOCAL_USER_ID];
  if (!user) throw new Error("seedAppTarget must run first");
  return user;
};

describe("saveManualStyleForApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("persists the live selection (not the start snapshot) to the app target", async () => {
    // User picked A at recording start, then switched to B mid-dictation.
    // The app target's previous tone was A; finalize must write B so the
    // next recording in this app starts with B and the live selection stays
    // B (not silently reverted to A).
    const target = targetWithTone("app-1", "default");
    seedAppTarget(target);

    seededUser().selectedToneId = "email";

    const appTarget = { ...target, toneId: "default" };
    // The helper returns its persistence promise, so awaiting it is a
    // deterministic sync point (no zero-delay timer races).
    await saveManualStyleForApp(appTarget);

    expect(upsertAppTargetMock).toHaveBeenCalledTimes(1);
    expect(upsertAppTargetMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ id: "app-1", toneId: "email" }),
    );
    expect(upsertAppTargetMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({}),
    );
    expect(getAppState().userById[LOCAL_USER_ID]?.selectedToneId).toBe("email");
  });

  it("writes the selection captured at stop when the write is deferred", async () => {
    // A take finalizes after the next recording may have started, so the live
    // selection can already belong to that newer utterance. Passing the value
    // captured at stop keeps this app's default on the style it was dictated in.
    const target = targetWithTone("app-1", "default");
    seedAppTarget(target);
    seededUser().selectedToneId = "email";

    await saveManualStyleForApp(
      { ...target, toneId: "default" },
      atStop("formal"),
    );

    expect(upsertAppTargetMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ id: "app-1", toneId: "formal" }),
    );
  });
  it("keeps a repeat pick of the same style made while the stop save was queued", async () => {
    // Comparing style ids cannot tell a repeat pick from the choice the save was
    // started for, so the newer pick must keep its protection.
    const target = targetWithTone("app-1", "default");
    seedAppTarget(target);
    seededUser().selectedToneId = "email";
    selectManualStyleNow("email", "explicit");
    let release!: (target: AppTarget) => void;
    const pending = new Promise<AppTarget>((resolve) => {
      release = resolve;
    });
    upsertAppTargetMock.mockImplementationOnce(() => pending);
    const save = saveManualStyleForApp(
      { ...target, toneId: "default" },
      atStop("email"),
    );
    try {
      await vi.waitFor(() =>
        expect(upsertAppTargetMock).toHaveBeenCalledTimes(1),
      );
      selectManualStyleNow("email", "explicit");
      release({ ...target, toneId: "email" });
      await save;
      expect(getAppState().local.explicitManualStyleToneId).toBe("email");
      expect(getAppState().local.explicitManualStyleChoiceVersion).toBe(2);
    } finally {
      release({ ...target, toneId: "email" });
      await Promise.allSettled([save]);
    }
  });

  it("keeps a pick made between the stop and a deferred save", async () => {
    // The take stopped on "email", the person picked "formal" while it
    // finalized, and only then did the deferred save run. It still writes this
    // take's style, and it must not clear the newer pick.
    const target = targetWithTone("app-1", "default");
    seedAppTarget(target);
    seededUser().selectedToneId = "email";
    selectManualStyleNow("email", "explicit");
    const stop = atStop("email");
    selectManualStyleNow("formal", "explicit");

    await saveManualStyleForApp({ ...target, toneId: "default" }, stop);

    expect(upsertAppTargetMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ id: "app-1", toneId: "email" }),
    );
    expect(getAppState().local.explicitManualStyleToneId).toBe("formal");
  });

  it("does not rewrite the app target when the live selection already matches", async () => {
    const target = targetWithTone("app-1", "email");
    seedAppTarget(target);

    seededUser().selectedToneId = "email";

    await saveManualStyleForApp(target);

    expect(upsertAppTargetMock).not.toHaveBeenCalled();
  });

  it("compares against the row as it stands, not the snapshot taken at stop", async () => {
    // Two takes save the same app out of order. The earlier one has already
    // written "email"; this take stopped while the row still said "default" and
    // its user wants "default". Comparing the request with this take's
    // stop-time snapshot says "nothing to do" and leaves the app on the earlier
    // take's style, so the comparison has to read the row instead.
    const target = targetWithTone("app-1", "email");
    seedAppTarget(target);
    seededUser().selectedToneId = "default";

    await saveManualStyleForApp(
      { ...target, toneId: "default" },
      atStop("default"),
    );

    expect(upsertAppTargetMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ id: "app-1", toneId: "default" }),
    );
  });

  it("still skips the write when the row already holds the request", async () => {
    const target = targetWithTone("app-1", "email");
    seedAppTarget(target);
    seededUser().selectedToneId = "email";

    // The snapshot says "default", which is stale; the row says "email", which
    // is what the take wants, so there is nothing to write.
    await saveManualStyleForApp(
      { ...target, toneId: "default" },
      atStop("email"),
    );

    expect(upsertAppTargetMock).not.toHaveBeenCalled();
    expect(getAppState().appTargetById["app-1"]?.toneId).toBe("email");
  });

  it("drops a deferred write whose take was cancelled while it waited", async () => {
    // The take released its slot at cancel time, so the next recording can
    // already have saved its own style for this app. This take's captured
    // selection must not land on top of it.
    const target = targetWithTone("app-1", "default");
    seedAppTarget(target);
    seededUser().selectedToneId = "email";

    await saveManualStyleForApp(
      { ...target, toneId: "default" },
      atStop("default"),
      () => true,
    );

    expect(upsertAppTargetMock).not.toHaveBeenCalled();
    expect(getAppState().appTargetById["app-1"]?.toneId).toBe("default");
  });

  it("writes a deferred selection for a take that is still live", async () => {
    // The control for the case above: the same deferral, no cancel, the row is
    // written.
    const target = targetWithTone("app-1", "email");
    seedAppTarget(target);
    seededUser().selectedToneId = "default";

    await saveManualStyleForApp(
      { ...target, toneId: "email" },
      atStop("default"),
      () => false,
    );

    expect(upsertAppTargetMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ id: "app-1", toneId: "default" }),
    );
  });

  it("follows the mode the take stopped in, not the live one", async () => {
    // The user switched to automatic while this take was finalizing. That switch
    // belongs to the next recording; this take stopped in manual mode and its
    // style still belongs to this app.
    const target = targetWithTone("app-1", "default");
    seedAppTarget(target);
    seededUser().selectedToneId = "email";
    seededUser().stylingMode = "app";

    await saveManualStyleForApp(
      { ...target, toneId: "default" },
      atStop("email"),
    );

    expect(upsertAppTargetMock.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ id: "app-1", toneId: "email" }),
    );
  });

  it("is a no-op in automatic styling mode", async () => {
    const target = targetWithTone("app-1", null);
    seedAppTarget(target);
    seededUser().selectedToneId = "email";
    seededUser().stylingMode = "app";

    await saveManualStyleForApp(target);

    expect(upsertAppTargetMock).not.toHaveBeenCalled();
  });
});

describe("setAppTargetTone result", () => {
  it("reports successful activation", async () => {
    seedAppTarget(targetWithTone("app", "default"));
    expect(await setAppTargetTone("app", "email")).toBe(true);
    expect(getAppState().appTargetById.app.toneId).toBe("email");
  });
  it("reports a missing target", async () => {
    seedAppTarget(targetWithTone("app", "default"));
    expect(await setAppTargetTone("missing", "email")).toBe(false);
  });
  it("refuses a style that no longer exists", async () => {
    seedAppTarget(targetWithTone("app", "default"));
    upsertAppTargetMock.mockClear();
    expect(await setAppTargetTone("app", "deleted-style")).toBe(false);
    expect(getAppState().appTargetById.app.toneId).toBe("default");
    expect(upsertAppTargetMock).not.toHaveBeenCalled();
  });
  it("reports failed persistence and preserves the existing assignment", async () => {
    seedAppTarget(targetWithTone("app", "default"));
    upsertAppTargetMock.mockImplementationOnce(() => {
      throw new Error("storage failed");
    });
    expect(await setAppTargetTone("app", "email")).toBe(false);
    expect(getAppState().appTargetById.app.toneId).toBe("default");
  });
});

describe("concurrent app target changes", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("serializes rapid slider commits and preserves changes to other fields", async () => {
    const target = targetWithTone("app", "default");
    seedAppTarget(target);
    let release!: (target: AppTarget) => void;
    const firstWrite = new Promise<AppTarget>((resolve) => {
      release = resolve;
    });
    upsertAppTargetMock.mockImplementationOnce(() => firstWrite);
    const first = setAppTargetTypingSpeed("app", 10);
    const second = setAppTargetInsertionMethod("app", "type");
    const third = setAppTargetTypingSpeed("app", 30);
    try {
      await vi.waitFor(() =>
        expect(upsertAppTargetMock).toHaveBeenCalledTimes(1),
      );
      release({ ...target, typingSpeedMs: 10 });
      await Promise.all([first, second, third]);
      expect(upsertAppTargetMock).toHaveBeenCalledTimes(3);
      expect(upsertAppTargetMock.mock.calls[1]?.[0]).toEqual(
        expect.objectContaining({ typingSpeedMs: 10, insertionMethod: "type" }),
      );
      expect(upsertAppTargetMock.mock.calls[2]?.[0]).toEqual(
        expect.objectContaining({ typingSpeedMs: 30, insertionMethod: "type" }),
      );
      expect(getAppState().appTargetById.app).toEqual(
        expect.objectContaining({ typingSpeedMs: 30, insertionMethod: "type" }),
      );
    } finally {
      release({ ...target, typingSpeedMs: 10 });
      await Promise.allSettled([first, second, third]);
    }
  });

  it("refuses a style deleted while its write waited", async () => {
    const target = targetWithTone("app", "default");
    seedAppTarget(target);
    let release!: (target: AppTarget) => void;
    const pending = new Promise<AppTarget>((resolve) => {
      release = resolve;
    });
    upsertAppTargetMock.mockImplementationOnce(() => pending);
    const first = setAppTargetTypingSpeed("app", 10);
    const second = setAppTargetTone("app", "email");
    try {
      await vi.waitFor(() =>
        expect(upsertAppTargetMock).toHaveBeenCalledTimes(1),
      );
      // The style is gone by the time the queued write runs, so the write must
      // not put its id back on the target.
      produceAppState((draft) => {
        delete draft.toneById.email;
      });
      release({ ...target, typingSpeedMs: 10 });
      expect(await second).toBe(false);
      await first;
      expect(upsertAppTargetMock).toHaveBeenCalledTimes(1);
      expect(getAppState().appTargetById.app.toneId).toBe("default");
    } finally {
      release({ ...target, typingSpeedMs: 10 });
      await Promise.allSettled([first, second]);
    }
  });

  it("keeps a style chosen while the assignment was queued", async () => {
    // The assignment was made before the pick, so the pick is the newer
    // decision and the next recording must keep it.
    const target = targetWithTone("app", "default");
    seedAppTarget(target);
    let release!: (target: AppTarget) => void;
    const pending = new Promise<AppTarget>((resolve) => {
      release = resolve;
    });
    upsertAppTargetMock.mockImplementationOnce(() => pending);
    const assignment = setAppTargetTone("app", "email");
    try {
      await vi.waitFor(() =>
        expect(upsertAppTargetMock).toHaveBeenCalledTimes(1),
      );
      selectManualStyleNow("formal", "explicit");
      release({ ...target, toneId: "email" });
      expect(await assignment).toBe(true);
      expect(getAppState().local.explicitManualStyleToneId).toBe("formal");
    } finally {
      release({ ...target, toneId: "email" });
      await Promise.allSettled([assignment]);
    }
  });

  it("retains queued writes until a local-data clear can safely proceed", async () => {
    const target = targetWithTone("app", "default");
    seedAppTarget(target);
    let releaseWrite!: (target: AppTarget) => void;
    const pending = new Promise<AppTarget>((resolve) => {
      releaseWrite = resolve;
    });
    let releaseSecond!: (target: AppTarget) => void;
    const pendingSecond = new Promise<AppTarget>((resolve) => {
      releaseSecond = resolve;
    });
    upsertAppTargetMock
      .mockImplementationOnce(() => pending)
      .mockImplementationOnce(() => pendingSecond);
    const first = setAppTargetTypingSpeed("app", 10);
    const second = setAppTargetTypingSpeed("app", 20);
    let clearFinished = false;
    const clear = beginLocalDataClear().then((release) => {
      clearFinished = true;
      return release;
    });
    try {
      await vi.waitFor(() =>
        expect(upsertAppTargetMock).toHaveBeenCalledTimes(1),
      );
      expect(clearFinished).toBe(false);
      releaseWrite({ ...target, typingSpeedMs: 10 });
      await vi.waitFor(() =>
        expect(upsertAppTargetMock).toHaveBeenCalledTimes(2),
      );
      expect(clearFinished).toBe(false);
      releaseSecond({ ...target, typingSpeedMs: 20 });
      await Promise.all([first, second]);
      const releaseClear = await clear;
      expect(upsertAppTargetMock).toHaveBeenCalledTimes(2);
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    } finally {
      releaseWrite({ ...target, typingSpeedMs: 10 });
      releaseSecond({ ...target, typingSpeedMs: 20 });
      const releaseClear = await clear;
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
      await Promise.allSettled([first, second]);
    }
  });

  it("discards a refresh that completes after local data is cleared", async () => {
    const target = targetWithTone("app", "default");
    seedAppTarget(target);
    let releaseRead!: (targets: AppTarget[]) => void;
    const read = new Promise<AppTarget[]>((resolve) => {
      releaseRead = resolve;
    });
    listAppTargetsMock.mockReturnValueOnce(read);
    const refresh = loadAppTargets();
    let releaseClear: (() => void) | undefined;
    try {
      await vi.waitFor(() =>
        expect(listAppTargetsMock).toHaveBeenCalledTimes(1),
      );
      releaseClear = await beginLocalDataClear();
      setAppState(structuredClone(INITIAL_APP_STATE), true);
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
      releaseRead([target]);
      await refresh;
      expect(getAppState().appTargetById.app).toBeUndefined();
    } finally {
      releaseRead([target]);
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear?.();
      await Promise.allSettled([refresh]);
    }
  });

  it("waits for an in-flight refresh before deriving a mutation", async () => {
    const target = targetWithTone("app", "default");
    seedAppTarget(target);
    let release!: (targets: AppTarget[]) => void;
    const read = new Promise<AppTarget[]>((resolve) => {
      release = resolve;
    });
    listAppTargetsMock.mockReturnValueOnce(read);
    const refresh = loadAppTargets();
    const save = setAppTargetTypingSpeed("app", 20);
    try {
      await vi.waitFor(() =>
        expect(listAppTargetsMock).toHaveBeenCalledTimes(1),
      );
      expect(upsertAppTargetMock).not.toHaveBeenCalled();
      release([{ ...target, insertionMethod: "type" }]);
      await Promise.all([refresh, save]);
      expect(upsertAppTargetMock.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ typingSpeedMs: 20, insertionMethod: "type" }),
      );
    } finally {
      release([target]);
      await Promise.allSettled([refresh, save]);
    }
  });

  it("reconciles an uncertain commit before applying the next field change", async () => {
    const target = targetWithTone("app", "default");
    seedAppTarget(target);
    upsertAppTargetMock.mockImplementationOnce(() =>
      Promise.reject(new Error("response lost")),
    );
    listAppTargetsMock.mockResolvedValueOnce([
      { ...target, typingSpeedMs: 10 },
    ]);
    await setAppTargetTypingSpeed("app", 10);
    await setAppTargetInsertionMethod("app", "type");
    expect(upsertAppTargetMock.mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ typingSpeedMs: 10, insertionMethod: "type" }),
    );
  });

  it("does not write over an uncertain target if the recovery read fails", async () => {
    seedAppTarget(targetWithTone("app", "default"));
    upsertAppTargetMock.mockImplementationOnce(() =>
      Promise.reject(new Error("response lost")),
    );
    listAppTargetsMock
      .mockRejectedValueOnce(new Error("read failed"))
      .mockRejectedValueOnce(new Error("read failed again"));
    await setAppTargetTypingSpeed("app", 10);
    await setAppTargetTypingSpeed("app", 20);
    expect(upsertAppTargetMock).toHaveBeenCalledTimes(1);
    await setAppTargetTypingSpeed("app", 30);
    expect(upsertAppTargetMock).toHaveBeenCalledTimes(2);
    expect(getAppState().appTargetById.app.typingSpeedMs).toBe(30);
  });

  it("continues later writes after a failed save", async () => {
    seedAppTarget(targetWithTone("app", "default"));
    upsertAppTargetMock.mockImplementationOnce(() =>
      Promise.reject(new Error("save failed")),
    );
    const first = setAppTargetTypingSpeed("app", 10);
    const second = setAppTargetTypingSpeed("app", 30);
    await expect(Promise.all([first, second])).resolves.toEqual([false, true]);
    expect(upsertAppTargetMock).toHaveBeenCalledTimes(2);
    expect(getAppState().appTargetById.app.typingSpeedMs).toBe(30);
  });

  it("clears an assignment that points at a deleted style", async () => {
    seedAppTarget(targetWithTone("app", "email"));
    upsertAppTargetMock.mockClear();

    await clearDeletedToneAssignments(new Set(["email"]));

    expect(getAppState().appTargetById.app.toneId).toBeNull();
    expect(upsertAppTargetMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "app", toneId: null }),
      expect.anything(),
    );
  });

  it("keeps an assignment the person changed while the clear waited", async () => {
    seedAppTarget(targetWithTone("app", "email"));
    produceAppState((draft) => {
      draft.appTargetById.other = targetWithTone("other", "email");
    });
    let releaseFirstWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    upsertAppTargetMock.mockImplementationOnce(async (params) => {
      await firstWrite;
      return {
        ...targetWithTone(params.id, params.toneId),
        name: params.name,
      };
    });

    const clearing = clearDeletedToneAssignments(new Set(["email"]));
    const reassign = setAppTargetTone("other", "default");
    releaseFirstWrite();
    await Promise.all([clearing, reassign]);

    expect(getAppState().appTargetById.app.toneId).toBeNull();
    expect(getAppState().appTargetById.other.toneId).toBe("default");
  });

  it("clears an assignment a write commits while the clear waits", async () => {
    seedAppTarget(targetWithTone("app", "default"));
    upsertAppTargetMock.mockClear();
    let releaseAssign!: () => void;
    const assignGate = new Promise<void>((resolve) => {
      releaseAssign = resolve;
    });
    upsertAppTargetMock.mockImplementationOnce(async (params) => {
      await assignGate;
      return { ...targetWithTone(params.id, params.toneId), name: params.name };
    });

    // The person points the app at the style, then deletes it before that save
    // lands. The clear has to see the row the save is about to commit.
    const assigning = setAppTargetTone("app", "email");
    const clearing = clearDeletedToneAssignments(new Set(["email"]));
    releaseAssign();
    await Promise.all([assigning, clearing]);

    expect(getAppState().appTargetById.app.toneId).toBeNull();
  });

  it("rechecks ownership before every row it clears", async () => {
    seedAppTarget(targetWithTone("app", "email"));
    produceAppState((draft) => {
      draft.appTargetById.other = targetWithTone("other", "email");
    });
    upsertAppTargetMock.mockClear();
    // A tone read lands while the first clear is in flight and registers a
    // surviving cloud style under this id, so the second row is no longer
    // stale. The test is read again for that row, after the first write.
    let gone = true;
    upsertAppTargetMock.mockImplementationOnce(async (params) => {
      gone = false;
      return { ...targetWithTone(params.id, params.toneId), name: params.name };
    });

    await clearDeletedToneAssignments(new Set(["email"]), () => gone);

    expect(getAppState().appTargetById.app.toneId).toBeNull();
    expect(getAppState().appTargetById.other.toneId).toBe("email");
  });

  it("keeps an assignment whose style came back before the clear ran", async () => {
    seedAppTarget(targetWithTone("app", "email"));
    upsertAppTargetMock.mockClear();

    await clearDeletedToneAssignments(new Set(["email"]), () => false);

    expect(getAppState().appTargetById.app.toneId).toBe("email");
    expect(upsertAppTargetMock).not.toHaveBeenCalled();
  });

  it("leaves an assignment that points at a style that still exists", async () => {
    seedAppTarget(targetWithTone("app", "email"));
    upsertAppTargetMock.mockClear();

    await clearDeletedToneAssignments(new Set(["default"]));

    expect(getAppState().appTargetById.app.toneId).toBe("email");
    expect(upsertAppTargetMock).not.toHaveBeenCalled();
  });
});

describe("loadAppTargets dangling local style", () => {
  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("clears a target whose local style the registry does not hold", async () => {
    // The tone read can finish before the targets load, so its sweep sees an
    // empty map and this read is the first one that can clear the assignment.
    seedAppTarget(targetWithTone("target-1", localProfileToneId("deleted")));
    produceAppState((draft) => {
      draft.tones.status = "success";
      draft.userPrefs = createDefaultPreferences();
    });

    await loadAppTargets();

    expect(getAppState().appTargetById["target-1"]?.toneId).toBeNull();
  });

  it("leaves a target whose local style the registry holds", async () => {
    const id = localProfileToneId("kept");
    seedAppTarget(targetWithTone("target-1", id));
    produceAppState((draft) => {
      draft.tones.status = "success";
      draft.userPrefs = createDefaultPreferences();
      draft.toneById[id] = {
        id,
        name: "Kept",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 0,
        localProfileId: "kept",
      };
    });

    await loadAppTargets();

    expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
  });
});

describe("loadManualStyleForCurrentApp", () => {
  const seedTestApp = (toneId: string | null) =>
    seedAppTarget(targetWithTone("testapp", toneId));

  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockResolvedValue({ appName: "TestApp" });
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it("adopts the app's style when no newer choice protects the selection", async () => {
    seedTestApp("email");

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("email");
    expect(getAppState().local.explicitManualStyleToneId).toBeNull();
  });

  it("keeps a newer choice instead of restoring the app's older style", async () => {
    seedTestApp("default");
    selectManualStyleNow("email", "explicit");

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("email");
    expect(getAppState().local.explicitManualStyleToneId).toBe("email");
  });

  it("ignores a protection left by a previous account", async () => {
    seedTestApp("default");
    seededUser().selectedToneId = "email";
    produceAppState((draft) => {
      draft.local.explicitManualStyleToneId = "email";
      draft.local.explicitManualStyleUserId = "previous-account";
    });

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("default");
    expect(getAppState().local.explicitManualStyleToneId).toBeNull();
  });

  it("stops protecting a choice the app already holds", async () => {
    seedTestApp("email");
    selectManualStyleNow("email", "explicit");

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("email");
    // Protection is per app: this app is released, the choice itself stays.
    expect(
      getAppState().local.explicitManualStyleSatisfiedAppTargetIds,
    ).toEqual(["testapp"]);
    expect(getAppState().local.explicitManualStyleToneId).toBe("email");
  });

  it("keeps the choice for an app whose style is older than an assignment elsewhere", async () => {
    seedTestApp("default");
    produceAppState((draft) => {
      draft.appTargetById.other = targetWithTone("other", "formal");
    });
    selectManualStyleNow("email", "explicit");

    await setAppTargetTone("other", "formal");
    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("email");
    expect(
      getAppState().local.explicitManualStyleSatisfiedAppTargetIds,
    ).toEqual(["other"]);
  });

  it("follows the app whose style was assigned while another app keeps the choice", async () => {
    seedTestApp("default");
    produceAppState((draft) => {
      draft.appTargetById.other = targetWithTone("other", "default");
    });
    selectManualStyleNow("email", "explicit");
    await setAppTargetTone("other", "default");
    invokeMock.mockResolvedValue({ appName: "Other" });

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("default");
  });

  it("keeps the choice for a later app after a satisfied app adopts its style", async () => {
    seedTestApp("default");
    produceAppState((draft) => {
      draft.appTargetById.other = targetWithTone("other", "default");
    });
    selectManualStyleNow("email", "explicit");
    await setAppTargetTone("other", "default");
    invokeMock.mockResolvedValue({ appName: "Other" });

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("default");
    expect(getAppState().local.explicitManualStyleToneId).toBe("email");

    invokeMock.mockResolvedValue({ appName: "TestApp" });
    await loadManualStyleForCurrentApp();

    // The person's pick is still the newest decision for an app whose own
    // style never answered it, so it comes back instead of being lost.
    expect(seededUser().selectedToneId).toBe("email");
    expect(getAppState().local.explicitManualStyleToneId).toBe("email");
  });

  it("drops a protection this account left on a style it no longer holds", async () => {
    seedTestApp("email");
    seededUser().selectedToneId = "email";
    produceAppState((draft) => {
      draft.local.explicitManualStyleToneId = "chat";
      draft.local.explicitManualStyleUserId = LOCAL_USER_ID;
      draft.local.adoptedManualStyleToneId = "polished";
    });

    await loadManualStyleForCurrentApp();

    // The selection names neither the choice nor a tone an app adopted over it,
    // so the choice is stale and goes, along with the adoption that outlived it.
    expect(getAppState().local.explicitManualStyleToneId).toBeNull();
    expect(getAppState().local.explicitManualStyleUserId).toBeNull();
    expect(getAppState().local.adoptedManualStyleToneId).toBeNull();
  });

  it("drops a protection whose style is no longer the selection", async () => {
    seedTestApp("email");
    produceAppState((draft) => {
      draft.local.explicitManualStyleToneId = "chat";
    });

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("email");
    expect(getAppState().local.explicitManualStyleToneId).toBeNull();
  });

  it("keeps the selection when the app's style is not one of the active styles", async () => {
    seedTestApp("formal");

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("default");
  });

  it("keeps the selection when the app has no style", async () => {
    seedTestApp(null);

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("default");
  });

  it("does nothing in automatic styling mode", async () => {
    seedTestApp("email");
    seededUser().stylingMode = "app";

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("default");
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("keeps the selection when the focused app cannot be read", async () => {
    seedTestApp("email");
    invokeMock.mockRejectedValue(new Error("no foreground app"));

    await loadManualStyleForCurrentApp();

    expect(seededUser().selectedToneId).toBe("default");
  });
});
