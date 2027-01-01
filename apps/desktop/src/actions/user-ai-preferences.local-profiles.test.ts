import { beforeEach, expect, it, vi } from "vitest";
import type { Tone, UserPreferences } from "@maus-inc/types";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";
import { localProfileToneId } from "../utils/local-style/local-style.types";
import {
  applyLocalProfileTones,
  sweepDanglingLocalAssignments,
} from "../utils/local-style/local-profile-tones.utils";
import { setUserPreferences } from "../utils/user.utils";

const mocks = vi.hoisted(() => ({
  get: vi.fn<() => Promise<UserPreferences | null>>(),
  save: vi.fn<(value: UserPreferences) => Promise<UserPreferences>>(),
  showError: vi.fn(),
  clearAssignments:
    vi.fn<
      (
        toneIds: ReadonlySet<string>,
        isStillGone?: (toneId: string) => boolean,
      ) => Promise<boolean>
    >(),
  listTones: vi.fn<() => Promise<Tone[]>>(),
}));
vi.mock("./app-target.actions", () => ({
  clearDeletedToneAssignments: mocks.clearAssignments,
}));
vi.mock("../repos", () => ({
  getUserPreferencesRepo: () => ({
    getUserPreferences: mocks.get,
    setUserPreferences: mocks.save,
  }),
  getToneRepo: () => ({
    listTones: mocks.listTones,
    listTonesWithStatus: async () => ({
      tones: await mocks.listTones(),
      userTonesComplete: true,
    }),
  }),
}));
vi.mock("./app.actions", () => ({ showErrorSnackbar: mocks.showError }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ verbose: vi.fn(), warning: vi.fn(), error: vi.fn() }),
}));
import {
  createDefaultPreferences,
  updateUserPreferences,
} from "./user-actions-core";
import {
  isLocalProfilesUnreadable,
  setLocalStyleProfileOverrides,
  setLocalStyleProfiles,
} from "./user-ai-preferences.actions";
import { loadTones } from "./tone.actions";

const profile = {
  id: "profile-1",
  name: "My style",
  baseToneId: "default",
  overrides: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  const preferences = createDefaultPreferences();
  setAppState(
    {
      ...structuredClone(INITIAL_APP_STATE),
      userPrefs: {
        ...preferences,
        activeToneId: localProfileToneId(profile.id),
      },
      settings: {
        ...structuredClone(INITIAL_APP_STATE).settings,
        localStyleProfiles: { builtIn: {}, custom: [profile] },
      },
      tones: {
        ...structuredClone(INITIAL_APP_STATE).tones,
        selectedToneId: localProfileToneId(profile.id),
        // A style that is absent from a complete registry is gone, and only a
        // finished read makes the registry complete.
        status: "success",
      },
    },
    true,
  );
  mocks.get.mockReset().mockResolvedValue(null);
  mocks.save.mockReset().mockImplementation((value) => Promise.resolve(value));
  mocks.clearAssignments.mockReset().mockResolvedValue(true);
  mocks.listTones.mockReset().mockResolvedValue([]);
});

it("refuses to save when the stored profile list was incomplete", async () => {
  const state = structuredClone(getAppState());
  state.settings.localStyleProfilesReadable = false;
  setAppState(state, true);

  await expect(
    setLocalStyleProfiles({ builtIn: {}, custom: [] }),
  ).rejects.toThrow("could not be read completely");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("reports a payload that cannot be read at write time as a refusal", async () => {
  const state = structuredClone(getAppState());
  state.settings.localStyleProfilesReadable = true;
  // The queue re-reads the payload it is about to replace, so a row that only
  // becomes unreadable after the store was trusted stops before any SQLite call.
  if (state.userPrefs) state.userPrefs.localStyleProfiles = "{not json";
  setAppState(state, true);

  const error = await setLocalStyleProfiles({ builtIn: {}, custom: [] }).catch(
    (reason: unknown) => reason,
  );

  expect(isLocalProfilesUnreadable(error)).toBe(true);
  expect(mocks.save).not.toHaveBeenCalled();
});

it("clears the selected style when its local profile is deleted", async () => {
  const failureLog = vi.spyOn(console, "error").mockImplementation(() => {});

  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  expect(mocks.clearAssignments).toHaveBeenCalledWith(
    new Set([localProfileToneId(profile.id)]),
    expect.any(Function),
  );
  // A cleared assignment is a success, so nothing reports it as still assigned.
  expect(failureLog).not.toHaveBeenCalled();
  failureLog.mockRestore();
  expect(getAppState().userPrefs?.activeToneId).toBeNull();
  expect(getAppState().tones.selectedToneId).toBeNull();
  expect(
    getAppState().toneById[localProfileToneId(profile.id)],
  ).toBeUndefined();
  expect(mocks.save.mock.calls[0]?.[0]?.activeToneId).toBeNull();
});

it("keeps the saved selection when a user style takes the id before the write", async () => {
  const id = localProfileToneId(profile.id);
  const deleting = setLocalStyleProfiles({ builtIn: {}, custom: [] });
  // A tone read lands before the queued write runs and registers a
  // user-defined style under the same id. The synthesizer leaves that style in
  // place, so the saved selection still names a style that exists.
  produceAppState((draft) => {
    draft.toneById[id] = {
      id,
      name: "Cloud style",
      promptTemplate: "",
      isSystem: false,
      createdAt: 0,
      sortOrder: 0,
    };
  });
  await deleting;

  expect(mocks.save.mock.calls[0]?.[0]?.activeToneId).toBe(id);
  expect(mocks.clearAssignments).not.toHaveBeenCalled();
});

it("hands the clear an ownership test that reads the tone registry", async () => {
  const id = localProfileToneId(profile.id);
  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  const isStillGone = mocks.clearAssignments.mock.calls[0]?.[1];
  expect(isStillGone?.(id)).toBe(true);
  // A tone read that lands after the recheck and before the clear registers a
  // user-defined style under the id. The clear runs inside the queue and asks
  // again, so it leaves that style alone.
  produceAppState((draft) => {
    draft.toneById[id] = {
      id,
      name: "Cloud style",
      promptTemplate: "",
      isSystem: false,
      createdAt: 0,
      sortOrder: 0,
    };
  });

  expect(isStillGone?.(id)).toBe(false);
});

it("keeps an app assignment while the delete is in flight and the save fails", async () => {
  const id = localProfileToneId(profile.id);
  // The stored record still holds the profile, as the database does until the
  // delete commits, so a reconcile cannot read it as already removed.
  mocks.get.mockResolvedValue({
    ...createDefaultPreferences(),
    localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
  });
  setAppState(
    {
      ...getAppState(),
      appTargetById: {
        "target-1": {
          id: "target-1",
          name: "Notes",
          createdAt: "2026-01-01T00:00:00.000Z",
          toneId: id,
          iconPath: null,
          pasteKeybind: null,
          insertionMethod: null,
          typingSpeedMs: null,
        },
      },
    },
    true,
  );
  let failSave: () => void = () => {};
  mocks.save.mockImplementation(
    () =>
      new Promise<UserPreferences>((_resolve, reject) => {
        failSave = () => reject(new Error("offline"));
      }),
  );

  const deleting = setLocalStyleProfiles({ builtIn: {}, custom: [] });
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());

  // Nothing is cleared while the write is in flight: an unrelated app-target
  // write would copy the empty value into the row before the delete lands.
  expect(mocks.clearAssignments).not.toHaveBeenCalled();
  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);

  failSave();
  await expect(deleting).rejects.toThrow("offline");

  // The profile is still there, so the assignment it holds must be too, and the
  // row is never asked to clear it.
  expect(mocks.clearAssignments).not.toHaveBeenCalled();
  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
});

it("keeps an assignment when the store dropped the profile and the save fails", async () => {
  const id = localProfileToneId(profile.id);
  // An earlier, failed delete already dropped the profile from the settings
  // slice while the last saved payload and the row kept it. This save is the one
  // that proves the removal from that payload, and it fails too.
  setAppState(
    {
      ...getAppState(),
      userPrefs: {
        ...createDefaultPreferences(),
        activeToneId: id,
        localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
      },
      settings: {
        ...getAppState().settings,
        localStyleProfiles: { builtIn: {}, custom: [] },
      },
      toneById: {},
      appTargetById: {
        "target-1": {
          id: "target-1",
          name: "Notes",
          createdAt: "2026-01-01T00:00:00.000Z",
          toneId: id,
          iconPath: null,
          pasteKeybind: null,
          insertionMethod: null,
          typingSpeedMs: null,
        },
      },
    },
    true,
  );
  mocks.get.mockResolvedValue({
    ...createDefaultPreferences(),
    activeToneId: id,
    localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
  });
  let failSave: () => void = () => {};
  mocks.save.mockImplementation(
    () =>
      new Promise<UserPreferences>((_resolve, reject) => {
        failSave = () => reject(new Error("offline"));
      }),
  );

  const saving = setLocalStyleProfiles({ builtIn: {}, custom: [] });
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());

  // A tone read lands while the write is in flight. The store holds no tone for
  // the profile, so only the write's own pending mark keeps the sweep off the
  // assignment it still holds.
  produceAppState((draft) => {
    draft.tones.status = "success";
    draft.tones.userTonesComplete = true;
    applyLocalProfileTones(draft, { clearAssignments: false });
    sweepDanglingLocalAssignments(draft);
  });
  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);

  failSave();
  await expect(saving).rejects.toThrow("offline");

  expect(getAppState().toneById[id]).toBeDefined();
  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
});

it("keeps an app assignment when a save that predates a profile edit lands", async () => {
  const id = localProfileToneId(profile.id);
  setAppState(
    {
      ...getAppState(),
      appTargetById: {
        "target-1": {
          id: "target-1",
          name: "Notes",
          createdAt: "2026-01-01T00:00:00.000Z",
          toneId: id,
          iconPath: null,
          pasteKeybind: null,
          insertionMethod: null,
          typingSpeedMs: null,
        },
      },
    },
    true,
  );
  // A save is already in flight when the edit lands. Its payload was read
  // before the edit, so its response carries the list without the profile.
  let release: (value: UserPreferences) => void = () => {};
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<UserPreferences>((resolve) => {
        release = resolve;
      }),
  );

  const earlier = updateUserPreferences(() => {});
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));

  const edited = { ...profile, name: "My style edited" };
  const edit = setLocalStyleProfiles({ builtIn: {}, custom: [edited] });

  release({ ...createDefaultPreferences() });
  await earlier;
  await edit;

  expect(getAppState().toneById[id]).toBeDefined();
  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
});

it("clears a dangling assignment on a reload but not on a save response", () => {
  const id = localProfileToneId(profile.id);
  const target = {
    id: "target-1",
    name: "Notes",
    createdAt: "2026-01-01T00:00:00.000Z",
    toneId: id,
    iconPath: null,
    pasteKeybind: null,
    insertionMethod: null,
    typingSpeedMs: null,
  };
  setAppState(
    { ...getAppState(), appTargetById: { "target-1": target } },
    true,
  );

  // A reload is the only way a style removed elsewhere is discovered, so it
  // clears the assignment the stored row still holds.
  produceAppState((draft) => {
    setUserPreferences(draft, { ...createDefaultPreferences() });
  });
  expect(getAppState().appTargetById["target-1"]?.toneId).toBeNull();

  setAppState(
    { ...getAppState(), appTargetById: { "target-1": target } },
    true,
  );
  produceAppState((draft) => {
    setUserPreferences(
      draft,
      { ...createDefaultPreferences() },
      {
        clearStaleAssignments: false,
      },
    );
  });
  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
});

it("keeps an assignment when the stored profile payload cannot be read", () => {
  const id = localProfileToneId(profile.id);
  const target = {
    id: "target-1",
    name: "Notes",
    createdAt: "2026-01-01T00:00:00.000Z",
    toneId: id,
    iconPath: null,
    pasteKeybind: null,
    insertionMethod: null,
    typingSpeedMs: null,
  };
  setAppState(
    { ...getAppState(), appTargetById: { "target-1": target } },
    true,
  );

  // A payload that does not parse reads as no profiles, and that is not proof
  // that any of them was deleted, so the sweep keeps the assignment.
  produceAppState((draft) => {
    setUserPreferences(draft, {
      ...createDefaultPreferences(),
      localStyleProfiles: "{not json",
    });
  });
  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
});

it("keeps the saved default style while a failed delete is in flight", async () => {
  const id = localProfileToneId(profile.id);
  // The stored record still holds the profile and names it as the default, as
  // the database does until the delete commits.
  mocks.get.mockResolvedValue({
    ...createDefaultPreferences(),
    activeToneId: id,
    localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
  });
  let failSave: () => void = () => {};
  mocks.save.mockImplementation(
    () =>
      new Promise<UserPreferences>((_resolve, reject) => {
        failSave = () => reject(new Error("offline"));
      }),
  );

  const deleting = setLocalStyleProfiles({ builtIn: {}, custom: [] });
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());

  // A save queued behind this delete reads the store, so the optimistic draft
  // must keep the stored default. Clearing it here let that save persist a
  // null, and the failed delete then restored the profile without its default.
  expect(getAppState().userPrefs?.activeToneId).toBe(id);

  failSave();
  await expect(deleting).rejects.toThrow("offline");

  expect(getAppState().userPrefs?.activeToneId).toBe(id);
});

it("drops a synthesized tone when its creation fails", async () => {
  const created = { ...profile, id: "profile-2", name: "Second style" };
  const toneId = localProfileToneId(created.id);
  let failSave: () => void = () => {};
  mocks.save.mockImplementation(
    () =>
      new Promise<UserPreferences>((_resolve, reject) => {
        failSave = () => reject(new Error("offline"));
      }),
  );

  const creating = setLocalStyleProfiles((current) => ({
    ...current,
    custom: [...current.custom, created],
  }));
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
  // The optimistic tone exists while the write is pending, so the picker can
  // show the style the person just made.
  expect(getAppState().toneById[toneId]).toBeDefined();

  failSave();
  await expect(creating).rejects.toThrow("offline");

  // The profile never stored, so the picker must not offer it.
  expect(getAppState().toneById[toneId]).toBeUndefined();
});

it("keeps an assignment until a tone read confirms the style is gone", () => {
  const id = localProfileToneId(profile.id);
  const target = {
    id: "target-1",
    name: "Notes",
    createdAt: "2026-01-01T00:00:00.000Z",
    toneId: id,
    iconPath: null,
    pasteKeybind: null,
    insertionMethod: null,
    typingSpeedMs: null,
  };
  setAppState(
    {
      ...getAppState(),
      appTargetById: { "target-1": target },
      tones: { ...getAppState().tones, status: "error" },
    },
    true,
  );

  // The read failed, so the registry is incomplete and a missing id proves
  // nothing. A cloud style can hold a local-prefixed id, and clearing it here
  // dropped a style that still exists.
  produceAppState((draft) => {
    setUserPreferences(draft, { ...createDefaultPreferences() });
  });

  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
});

it("keeps a cloud style that holds the id of a deleted profile", async () => {
  const id = localProfileToneId(profile.id);
  const cloudTone: Tone = {
    id,
    name: "Mine",
    promptTemplate: "Keep it short.",
    createdAt: 0,
    isSystem: false,
    sortOrder: 100,
  };
  const preferences = createDefaultPreferences();
  setAppState(
    {
      ...getAppState(),
      userPrefs: { ...preferences, activeToneId: id },
      toneById: { ...getAppState().toneById, [id]: cloudTone },
    },
    true,
  );

  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  expect(getAppState().toneById[id]).toEqual(cloudTone);
  expect(getAppState().userPrefs?.activeToneId).toBe(id);
  expect(mocks.clearAssignments).not.toHaveBeenCalled();
});

it("keeps an unrelated selected style when another profile is deleted", async () => {
  const preferences = createDefaultPreferences();
  setAppState(
    {
      ...getAppState(),
      userPrefs: { ...preferences, activeToneId: "default" },
    },
    true,
  );

  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  expect(getAppState().userPrefs?.activeToneId).toBe("default");
});

it("keeps an edit whose earlier save was still in flight", async () => {
  // The first two saves hold their completion until the test releases them, so
  // the second edit lands in the settings slice before the first save
  // re-applies its own payload over it. A third edit read from that slice
  // would extend the first save and drop the second edit from what it persists.
  const releases: Array<() => void> = [];
  mocks.save.mockImplementation((value) => {
    if (releases.length >= 2) return Promise.resolve(value);
    return new Promise<UserPreferences>((resolve) => {
      releases.push(() => resolve(value));
    });
  });

  const first = setLocalStyleProfileOverrides("default", {
    concision: "strong",
  });
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  const second = setLocalStyleProfileOverrides("formal", {
    register: "casual",
  });
  releases[0]?.();
  await first;
  await vi.waitFor(() => expect(releases).toHaveLength(2));

  const third = setLocalStyleProfileOverrides("default", {
    concision: "light",
  });
  releases[1]?.();
  await Promise.all([second, third]);

  const expected = {
    default: { concision: "light" },
    formal: { register: "casual" },
  };
  const persisted = JSON.parse(
    mocks.save.mock.calls.at(-1)?.[0]?.localStyleProfiles ?? "{}",
  );
  expect(persisted.builtIn).toEqual(expected);
  expect(getAppState().settings.localStyleProfiles.builtIn).toEqual(expected);
});

it("stores a built-in override and removes the key when reset", async () => {
  await setLocalStyleProfileOverrides("default", { concision: "strong" });

  expect(getAppState().settings.localStyleProfiles.builtIn.default).toEqual({
    concision: "strong",
  });

  await setLocalStyleProfileOverrides("default", {});

  expect(getAppState().settings.localStyleProfiles.builtIn).toEqual({});
  const persisted = JSON.parse(
    mocks.save.mock.calls.at(-1)?.[0]?.localStyleProfiles ?? "{}",
  );
  expect(persisted.builtIn).toEqual({});
});

it("keeps an app assignment when a tone read lands during the delete", async () => {
  const id = localProfileToneId(profile.id);
  mocks.get.mockResolvedValue({
    ...createDefaultPreferences(),
    localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
  });
  setAppState(
    {
      ...getAppState(),
      appTargetById: {
        "target-1": {
          id: "target-1",
          name: "Notes",
          createdAt: "2026-01-01T00:00:00.000Z",
          toneId: id,
          iconPath: null,
          pasteKeybind: null,
          insertionMethod: null,
          typingSpeedMs: null,
        },
      },
    },
    true,
  );
  let failSave: () => void = () => {};
  mocks.save.mockImplementation(
    () =>
      new Promise<UserPreferences>((_resolve, reject) => {
        failSave = () => reject(new Error("offline"));
      }),
  );

  const deleting = setLocalStyleProfiles({ builtIn: {}, custom: [] });
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());

  // The settings slice has dropped the profile, so a read that finishes here
  // sees a complete registry without it. The deletion is not stored yet.
  await loadTones();

  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);

  failSave();
  await expect(deleting).rejects.toThrow("offline");

  expect(getAppState().appTargetById["target-1"]?.toneId).toBe(id);
});

it("clears the saved selection a delete finds only in the stored row", async () => {
  const id = localProfileToneId(profile.id);
  // The settings slice no longer holds the profile, so the first edit removes
  // nothing and its write keeps the selection.
  produceAppState((draft) => {
    draft.settings.localStyleProfiles = { builtIn: {}, custom: [] };
  });
  await setLocalStyleProfiles({ builtIn: {}, custom: [] });
  expect(mocks.save.mock.calls.at(-1)?.[0]?.activeToneId).toBe(id);

  // The saved row still holds the profile and the selection that names it, so
  // only the diff against that row can remove them.
  produceAppState((draft) => {
    draft.userPrefs = {
      ...(draft.userPrefs ?? createDefaultPreferences()),
      localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
      activeToneId: id,
    };
  });
  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls.at(-1)?.[0]?.activeToneId).toBeNull();
  expect(mocks.clearAssignments).toHaveBeenCalledTimes(1);
});

it("keeps the saved selection when the tone read was partial", async () => {
  const id = localProfileToneId(profile.id);
  // The registry holds built-in styles only, so an absent tone is not evidence
  // that the style was deleted.
  produceAppState((draft) => {
    draft.tones.userTonesComplete = false;
    draft.toneById = {};
  });
  mocks.get.mockResolvedValue({
    ...createDefaultPreferences(),
    localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
  });

  await setLocalStyleProfiles({ builtIn: {}, custom: [] });

  expect(mocks.save.mock.calls[0]?.[0]?.activeToneId).toBe(id);
  expect(mocks.clearAssignments).not.toHaveBeenCalled();
});

it("refuses to save over a stored payload it could not read", async () => {
  // The stored value is valid JSON with a shape no writer produces. Saving over
  // it would replace every profile it might still hold with this edit's config,
  // so the write stops and the row keeps the value a person can repair by hand.
  const corrupt = JSON.stringify({ builtIn: {}, custom: { weekly: {} } });
  // The store holds the raw preference the loader read, which is the value the
  // write derives from.
  produceAppState((draft) => {
    draft.userPrefs = {
      ...createDefaultPreferences(),
      localStyleProfiles: corrupt,
    };
  });
  mocks.save.mockClear();

  await expect(
    setLocalStyleProfiles({ builtIn: {}, custom: [] }),
  ).rejects.toThrow(/could not be read/u);

  expect(mocks.save).not.toHaveBeenCalled();
});

it("can commit a local-style change before its response rejects", async () => {
  const initial = {
    ...createDefaultPreferences(),
    localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
  };
  produceAppState((draft) => {
    draft.userPrefs = initial;
  });
  let stored: UserPreferences = structuredClone(initial);
  mocks.get.mockImplementation(async () => structuredClone(stored));
  mocks.save.mockImplementation(async (value) => {
    stored = structuredClone(value);
    throw new Error("response lost after commit");
  });

  await expect(
    setLocalStyleProfiles((current) => ({
      ...current,
      custom: current.custom.map((item) => ({ ...item, name: "Changed" })),
    })),
  ).rejects.toThrow("response lost after commit");

  expect(JSON.parse(stored.localStyleProfiles!).custom[0].name).toBe("Changed");
  expect(getAppState().settings.localStyleProfiles.custom[0]?.name).toBe(
    "Changed",
  );
  // The editor reports uncertainty; the generic preferences toast would claim
  // failure separately and compete with its inline feedback.
  expect(mocks.showError).not.toHaveBeenCalled();
});

it("models a rejected detached style write overwriting a later acknowledged edit", async () => {
  const initial = {
    ...createDefaultPreferences(),
    localStyleProfiles: JSON.stringify({ builtIn: {}, custom: [profile] }),
  };
  produceAppState((draft) => {
    draft.userPrefs = initial;
  });
  let stored: UserPreferences = structuredClone(initial);
  let latePayload: UserPreferences | null = null;
  mocks.get.mockImplementation(async () => structuredClone(stored));
  mocks.save.mockImplementationOnce(async (value) => {
    latePayload = structuredClone(value);
    throw new Error("response lost while write remains pending");
  });
  mocks.save.mockImplementation(async (value) => {
    stored = structuredClone(value);
    return structuredClone(stored);
  });
  const rename = (name: string) =>
    setLocalStyleProfiles((current) => ({
      ...current,
      custom: current.custom.map((item) => ({ ...item, name })),
    }));

  await expect(rename("Earlier")).rejects.toThrow("response lost");
  await rename("Later");
  expect(JSON.parse(stored.localStyleProfiles!).custom[0].name).toBe("Later");
  expect(latePayload).not.toBeNull();
  // Hypothetical native completion after its rejected response. The mock does
  // not establish whether Tauri permits this ordering in the packaged app.
  stored = structuredClone(latePayload!);
  expect(JSON.parse(stored.localStyleProfiles!).custom[0].name).toBe("Earlier");
});
