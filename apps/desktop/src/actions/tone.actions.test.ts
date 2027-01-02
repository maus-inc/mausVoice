import { latestSnackbarMessage } from "../../test/helpers/snackbar";
import type { Tone } from "@maus-inc/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAppState, produceAppState, setAppState } from "../store";
import { INITIAL_APP_STATE } from "../state/app.state";
import { LOCAL_USER_ID } from "../utils/user.utils";
import {
  beginLocalDataClear,
  type LocalDataWriteLease,
} from "../utils/local-data-write-gate";
import {
  applyInDictationStyleSwitch,
  applyWritingStyleSelection,
  deleteTone,
  loadTones,
  upsertTone,
  selectToneByHotkey,
  switchWritingStyleBackward,
  switchWritingStyleForward,
} from "./tone.actions";
import { seedManualStyles } from "../../test/helpers/tone-test.utils";
import { createDefaultPreferences } from "./user-actions-core";

const { userTonesCompleteMock } = vi.hoisted(() => ({
  userTonesCompleteMock: { value: true },
}));

const {
  listTonesMock,
  listAppTargetsMock,
  setSelectedToneIdMock,
  setPreferencesMock,
} = vi.hoisted(() => ({
  listTonesMock: vi.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
  // The stored rows are what the store was loaded from, so the fake repo reads
  // the store the same way the real one backs it.
  listAppTargetsMock: vi.fn<() => Promise<unknown[]>>(() =>
    Promise.resolve([]),
  ),
  setPreferencesMock: vi.fn((prefs: unknown) => Promise.resolve(prefs)),
  setSelectedToneIdMock: vi.fn(
    (toneId: string, lease?: LocalDataWriteLease) => {
      produceAppState((draft) => {
        const user = draft.userById[LOCAL_USER_ID];
        if (user) {
          user.selectedToneId = toneId;
        }
      }, lease);
      return Promise.resolve();
    },
  ),
}));

vi.mock("../repos", () => ({
  getAppTargetRepo: () => ({
    listAppTargets: listAppTargetsMock,
    upsertAppTarget: vi.fn((target: unknown) => Promise.resolve(target)),
  }),
  getToneRepo: () => ({
    listTones: listTonesMock,
    listTonesWithStatus: async () => ({
      tones: (await listTonesMock()) as Tone[],
      userTonesComplete: userTonesCompleteMock.value,
    }),
    upsertTone: vi.fn((tone: unknown) => Promise.resolve(tone)),
    deleteTone: vi.fn(),
  }),
  getUserPreferencesRepo: () => ({
    setUserPreferences: setPreferencesMock,
    getUserPreferences: vi.fn(() => Promise.resolve(null)),
  }),
  getUserRepo: () => ({
    setMyUser: vi.fn((user: unknown) => Promise.resolve(user)),
    getMyUser: vi.fn(() => Promise.resolve(null)),
  }),
}));

vi.mock("./toast.actions", async () => ({
  runToast: (await import("../../test/helpers/toast-mock")).runToastMock,
  showToast: vi.fn(() => Promise.resolve()),
}));

vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    verbose: vi.fn(),
  }),
}));

vi.mock("./user.actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./user.actions")>();
  return {
    ...actual,
    activateAndSelectTone: vi.fn(),
    setSelectedToneId: (toneId: string, lease?: LocalDataWriteLease) =>
      setSelectedToneIdMock(toneId, lease),
  };
});

import { activateAndSelectTone } from "./user.actions";

const selectedToneId = () =>
  getAppState().userById[LOCAL_USER_ID]?.selectedToneId ?? null;

describe("writing style switch channels share one state transition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedManualStyles("default");
    listAppTargetsMock.mockImplementation(() =>
      Promise.resolve(Object.values(getAppState().appTargetById)),
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  });

  it.each([false, true, undefined])(
    "persists a tone with activation option %s",
    async (activate) => {
      produceAppState((draft) => {
        draft.tones.selectedToneId = "default";
      });
      const tone = {
        ...getAppState().toneById.email,
        id: "new-style",
        isSystem: false,
      };
      await upsertTone(tone, activate === undefined ? undefined : { activate });
      expect(getAppState().toneById[tone.id]).toEqual(tone);
      if (activate === false) {
        expect(activateAndSelectTone).not.toHaveBeenCalled();
        expect(selectedToneId()).toBe("default");
        expect(getAppState().tones.selectedToneId).toBe("default");
      } else {
        expect(activateAndSelectTone).toHaveBeenCalledWith(
          tone.id,
          expect.any(Object),
        );
        expect(getAppState().tones.selectedToneId).toBe(tone.id);
      }
    },
  );

  it.each(["email", "chat"])(
    "deletion closes only the editor owned by %s",
    async (editingId) => {
      produceAppState((draft) => {
        draft.toneById.email.isSystem = false;
        draft.toneEditor = {
          open: true,
          mode: "edit",
          toneId: editingId,
          targetId: null,
        };
      });
      await deleteTone("email");
      expect(getAppState().toneById.email).toBeUndefined();
      expect(getAppState().toneEditor.open).toBe(editingId !== "email");
      expect(getAppState().toneEditor.toneId).toBe(editingId);
    },
  );

  it.each([null, "chat"])(
    "does not rewrite preferences when deleting an unrelated style with active tone %s",
    async (activeToneId) => {
      produceAppState((draft) => {
        draft.userPrefs = { activeToneId } as NonNullable<
          typeof draft.userPrefs
        >;
      });
      await deleteTone("email");
      expect(setPreferencesMock).not.toHaveBeenCalled();
      expect(getAppState().userPrefs?.activeToneId).toBe(activeToneId);
    },
  );

  it("clears an app assignment that pointed at the deleted style", async () => {
    produceAppState((draft) => {
      draft.appTargetById.mail = {
        id: "mail",
        name: "Mail",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "email",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      };
    });

    await deleteTone("email");

    expect(getAppState().appTargetById.mail.toneId).toBeNull();
  });

  it("keeps an assignment when a reload restores the deleted style", async () => {
    const restored = structuredClone(getAppState().toneById.email);
    produceAppState((draft) => {
      draft.appTargetById.mail = {
        id: "mail",
        name: "Mail",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "email",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      };
    });
    listAppTargetsMock.mockImplementationOnce(() => {
      // A reload lands between the delete and the assignment cleanup, so the
      // style exists again and the assignment must survive.
      produceAppState((draft) => {
        draft.toneById.email = restored;
      });
      return Promise.resolve(Object.values(getAppState().appTargetById));
    });

    await deleteTone("email");

    expect(getAppState().appTargetById.mail.toneId).toBe("email");
  });

  it("clears an app assignment even when the default save fails", async () => {
    produceAppState((draft) => {
      draft.userPrefs = { activeToneId: "email" } as NonNullable<
        typeof draft.userPrefs
      >;
      draft.appTargetById.mail = {
        id: "mail",
        name: "Mail",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "email",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      };
    });
    setPreferencesMock.mockRejectedValueOnce(new Error("disk unavailable"));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      await deleteTone("email");
      expect(getAppState().appTargetById.mail.toneId).toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("persists the cleared default when deleting the active style", async () => {
    produceAppState((draft) => {
      draft.userPrefs = { activeToneId: "email" } as NonNullable<
        typeof draft.userPrefs
      >;
    });
    await deleteTone("email");
    expect(getAppState().userPrefs?.activeToneId).toBeNull();
    expect(setPreferencesMock).toHaveBeenCalledOnce();
    expect(setPreferencesMock).toHaveBeenCalledWith(
      expect.objectContaining({ activeToneId: null }),
      expect.any(Object),
    );
  });

  it("reports partial success if clearing the deleted default cannot be persisted", async () => {
    produceAppState((draft) => {
      draft.userPrefs = { activeToneId: "email" } as NonNullable<
        typeof draft.userPrefs
      >;
    });
    setPreferencesMock.mockRejectedValueOnce(new Error("disk unavailable"));
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      await expect(deleteTone("email")).resolves.toBeUndefined();
      expect(getAppState().toneById.email).toBeUndefined();
      expect(getAppState().userPrefs?.activeToneId).toBeNull();
      expect(getAppState().snackbarRequests).toContainEqual(
        expect.objectContaining({ mode: "error" }),
      );
      expect(latestSnackbarMessage()).toContain(
        "Style deleted, but its default setting could not be saved",
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("applyWritingStyleSelection writes selectedToneId", async () => {
    await applyWritingStyleSelection("email");
    expect(selectedToneId()).toBe("email");
    expect(setSelectedToneIdMock).toHaveBeenCalledWith(
      "email",
      expect.any(Object),
    );
  });

  it("pill forward, arrow forward, and cycle-hotkey forward all land on the next style", async () => {
    await applyInDictationStyleSwitch({ channel: "pill", direction: 1 });
    expect(selectedToneId()).toBe("email");

    await applyInDictationStyleSwitch({ channel: "arrows", direction: 1 });
    expect(selectedToneId()).toBe("chat");

    await applyInDictationStyleSwitch({
      channel: "cycle-hotkey",
      direction: 1,
    });
    expect(selectedToneId()).toBe("default");
  });

  it("a style-select hotkey writes the same selectedToneId slot", async () => {
    await applyInDictationStyleSwitch({ channel: "hotkey", toneId: "chat" });
    expect(selectedToneId()).toBe("chat");
  });

  it("named cycle/select helpers are aliases of the shared transition", async () => {
    await switchWritingStyleForward();
    expect(selectedToneId()).toBe("email");

    await switchWritingStyleBackward();
    expect(selectedToneId()).toBe("default");

    await selectToneByHotkey("chat");
    expect(selectedToneId()).toBe("chat");
  });

  it("applies the in-memory selection before the persist promise settles", async () => {
    let resolvePersist!: () => void;
    setSelectedToneIdMock.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolvePersist = resolve;
      }),
    );
    const pending = applyInDictationStyleSwitch({
      channel: "hotkey",
      toneId: "chat",
    });
    expect(selectedToneId()).toBe("chat");
    expect(pending).toBeInstanceOf(Promise);
    // Release the deferred persist promise after verifying the synchronous
    // in-memory update so the write lease does not leak into later tests.
    resolvePersist();
    await pending;
  });

  it("skips persist when there is no user so in-memory and disk stay aligned", async () => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    await applyInDictationStyleSwitch({ channel: "hotkey", toneId: "chat" });
    expect(setSelectedToneIdMock).not.toHaveBeenCalled();
    expect(selectedToneId()).toBeNull();
  });

  it("restores the previous selection when persistence fails", async () => {
    setSelectedToneIdMock.mockRejectedValueOnce(new Error("sqlite down"));
    await applyWritingStyleSelection("email");
    expect(selectedToneId()).toBe("email");
  });

  it("clears an app style the finished tone read does not hold", async () => {
    setAppState(
      {
        ...structuredClone(INITIAL_APP_STATE),
        userPrefs: createDefaultPreferences(),
        tones: { ...INITIAL_APP_STATE.tones, status: "error" },
        appTargetById: {
          "target-1": {
            id: "target-1",
            name: "Notes",
            createdAt: "2026-01-01T00:00:00.000Z",
            toneId: "local:gone-style",
            iconPath: null,
            pasteKeybind: null,
            insertionMethod: null,
            typingSpeedMs: null,
          },
        },
      },
      true,
    );
    listTonesMock.mockResolvedValueOnce([]);

    await loadTones();

    // The read finished, so the registry is complete and the style is gone.
    expect(getAppState().tones.status).toBe("success");
    expect(getAppState().appTargetById["target-1"]?.toneId).toBeNull();
  });

  it("keeps an app style the finished tone read holds", async () => {
    setAppState(
      {
        ...structuredClone(INITIAL_APP_STATE),
        userPrefs: createDefaultPreferences(),
        tones: { ...INITIAL_APP_STATE.tones, status: "error" },
        appTargetById: {
          "target-1": {
            id: "target-1",
            name: "Notes",
            createdAt: "2026-01-01T00:00:00.000Z",
            toneId: "local:cloud-style",
            iconPath: null,
            pasteKeybind: null,
            insertionMethod: null,
            typingSpeedMs: null,
          },
        },
      },
      true,
    );
    // A cloud style can hold an id that starts with the local prefix, and the
    // read proves it exists.
    listTonesMock.mockResolvedValueOnce([
      {
        id: "local:cloud-style",
        name: "Cloud Style",
        promptTemplate: "Keep it short",
        isSystem: false,
        sortOrder: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);

    await loadTones();

    expect(getAppState().appTargetById["target-1"]?.toneId).toBe(
      "local:cloud-style",
    );
  });

  it("keeps an app style until the preferences say which profiles exist", async () => {
    // A finished read carries cloud tones only, so a missing local tone says
    // nothing about the profile until the preference payload arrives.
    setAppState(
      {
        ...structuredClone(INITIAL_APP_STATE),
        tones: { ...INITIAL_APP_STATE.tones, status: "error" },
        appTargetById: {
          "target-1": {
            id: "target-1",
            name: "Notes",
            createdAt: "2026-01-01T00:00:00.000Z",
            toneId: "local:notes",
            iconPath: null,
            pasteKeybind: null,
            insertionMethod: null,
            typingSpeedMs: null,
          },
        },
      },
      true,
    );
    listTonesMock.mockResolvedValueOnce([]);

    await loadTones();

    expect(getAppState().tones.status).toBe("success");
    expect(getAppState().appTargetById["target-1"]?.toneId).toBe("local:notes");
  });

  it("synthesizes the loaded profile again before sweeping", async () => {
    setAppState(
      {
        ...structuredClone(INITIAL_APP_STATE),
        userPrefs: createDefaultPreferences(),
        tones: { ...INITIAL_APP_STATE.tones, status: "error" },
        appTargetById: {
          "target-1": {
            id: "target-1",
            name: "Notes",
            createdAt: "2026-01-01T00:00:00.000Z",
            toneId: "local:notes",
            iconPath: null,
            pasteKeybind: null,
            insertionMethod: null,
            typingSpeedMs: null,
          },
        },
      },
      true,
    );
    produceAppState((draft) => {
      draft.settings.localStyleProfiles.custom = [
        { id: "notes", name: "Notes", baseToneId: "default", overrides: {} },
      ];
    });
    listTonesMock.mockResolvedValueOnce([]);

    await loadTones();

    expect(getAppState().toneById["local:notes"]).toBeDefined();
    expect(getAppState().appTargetById["target-1"]?.toneId).toBe("local:notes");
  });

  it("keeps an app style when the tone read was partial", async () => {
    setAppState(
      {
        ...structuredClone(INITIAL_APP_STATE),
        userPrefs: createDefaultPreferences(),
        tones: { ...INITIAL_APP_STATE.tones, status: "error" },
        appTargetById: {
          "target-1": {
            id: "target-1",
            name: "Notes",
            createdAt: "2026-01-01T00:00:00.000Z",
            toneId: "local:cloud-style",
            iconPath: null,
            pasteKeybind: null,
            insertionMethod: null,
            typingSpeedMs: null,
          },
        },
      },
      true,
    );
    userTonesCompleteMock.value = false;
    listTonesMock.mockResolvedValueOnce([]);

    await loadTones();

    expect(getAppState().tones.userTonesComplete).toBe(false);
    expect(getAppState().appTargetById["target-1"]?.toneId).toBe(
      "local:cloud-style",
    );
  });

  it("drops stale tones when local data is cleared while listTones is in flight", async () => {
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    let resolveList!: (tones: unknown[]) => void;
    listTonesMock.mockImplementationOnce(
      () =>
        new Promise<unknown[]>((resolve) => {
          resolveList = resolve;
        }),
    );

    const loading = loadTones();
    const releaseClear = await beginLocalDataClear();
    releaseClear();

    resolveList([
      {
        id: "stale-tone",
        name: "Stale Tone",
        promptTemplate: "Keep concise",
        isSystem: false,
        sortOrder: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
    await loading;

    expect(getAppState().toneById["stale-tone"]).toBeUndefined();
  });
});
