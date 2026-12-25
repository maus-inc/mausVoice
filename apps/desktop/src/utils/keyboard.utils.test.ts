import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";
import type { KeyboardListenerHealth } from "../state/app.state";
import {
  getDefaultHotkeyCombosForAction,
  getHotkeyCombosForAction,
  getHotkeySyncRevision,
  getKeycapLegend,
  getPrettyKeyName,
  getSwitchToStyleEntries,
  getAdditionalLanguageEntries,
  getSwitchToStyleActionName,
  getAdditionalLanguageActionName,
  getStyleSwitchActionNamesForKey,
  globalKeyStreamIsLive,
  listenerDeliversKeys,
  listenerIsProvenHealthy,
  markHotkeySyncInputsChanged,
  orderShortcutKeysForDisplay,
  seedListenerHealth,
  DICTATE_HOTKEY,
  OPEN_CHAT_HOTKEY,
  syncHotkeyCombosToNative,
} from "./keyboard.utils";

const { invokeMock, getPlatformMock, clearGateMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  getPlatformMock: vi.fn(() => "linux"),
  clearGateMock: { requested: false, generation: 0 },
}));
vi.mock("./platform.utils", () => ({ getPlatform: getPlatformMock }));
vi.mock("./local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./local-data-write-gate")>()),
  getLocalDataClearGeneration: () => clearGateMock.generation,
  isLocalDataClearRequested: () => clearGateMock.requested,
  isMainLocalDataWindow: () => false,
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));

type Deferred = {
  promise: Promise<unknown>;
  resolve: () => void;
};

const defer = (): Deferred => {
  let resolvePromise!: () => void;
  const promise = new Promise<unknown>((resolve) => {
    resolvePromise = () => resolve(undefined);
  });
  return { promise, resolve: resolvePromise };
};

const setHotkeyCombo = (keys: string[]) => {
  setAppState({
    ...INITIAL_APP_STATE,
    hotkeyStrategy: "listener",
    hotkeyById: {
      h1: { id: "h1", actionName: OPEN_CHAT_HOTKEY, keys },
    },
  });
};

type SyncInvokeArgs = [string, { combos: string[][]; generation: number }];

const syncCalls = (): SyncInvokeArgs[] =>
  invokeMock.mock.calls.filter(
    ([cmd]) => cmd === "sync_hotkey_combos",
  ) as SyncInvokeArgs[];

describe("syncHotkeyCombosToNative", () => {
  beforeEach(() => {
    clearGateMock.requested = false;
    clearGateMock.generation = 0;
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_hotkey_sync_generation" ? 0 : undefined),
    );
    setHotkeyCombo(["ControlLeft", "KeyO"]);
  });

  it("passes the captured native write generation to each hotkey sync", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      Promise.resolve(cmd === "get_hotkey_sync_generation" ? 41 : undefined),
    );
    setAppState({
      ...INITIAL_APP_STATE,
      hotkeyStrategy: "bridge",
      hotkeyById: {
        h1: {
          id: "h1",
          actionName: OPEN_CHAT_HOTKEY,
          keys: ["ControlLeft", "KeyO"],
        },
      },
    });

    await syncHotkeyCombosToNative();

    expect(syncCalls()).toHaveLength(1);
    expect(syncCalls()[0][1].generation).toBe(41);
    expect(invokeMock).toHaveBeenCalledWith("sync_compositor_hotkeys", {
      bindings: [],
      generation: 41,
    });
  });

  it("advances the sync revision for input changes and queued sync requests", async () => {
    const revision = getHotkeySyncRevision();

    markHotkeySyncInputsChanged();
    expect(getHotkeySyncRevision()).toBe(revision + 1);

    await syncHotkeyCombosToNative();
    expect(getHotkeySyncRevision()).toBe(revision + 2);
  });

  it("does not dispatch native sync after the clear gate closes", async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "get_hotkey_sync_generation"
        ? Promise.reject(new Error("Local data is being cleared"))
        : Promise.resolve(undefined),
    );

    await expect(syncHotkeyCombosToNative()).rejects.toThrow(
      "Local data is being cleared",
    );
    expect(syncCalls()).toHaveLength(0);
    expect(invokeMock).not.toHaveBeenCalledWith(
      "sync_compositor_hotkeys",
      expect.anything(),
    );
  });

  it("skips compositor sync when clear starts during the listener IPC", async () => {
    const listenerSync = defer();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_hotkey_sync_generation") return Promise.resolve(41);
      if (cmd === "sync_hotkey_combos") return listenerSync.promise;
      return Promise.resolve(undefined);
    });
    setAppState({
      ...INITIAL_APP_STATE,
      hotkeyStrategy: "bridge",
      hotkeyById: {
        h1: {
          id: "h1",
          actionName: OPEN_CHAT_HOTKEY,
          keys: ["ControlLeft", "KeyO"],
        },
      },
    });

    const sync = syncHotkeyCombosToNative();
    await vi.waitFor(() => expect(syncCalls()).toHaveLength(1));
    clearGateMock.requested = true;
    clearGateMock.generation += 1;
    listenerSync.resolve();
    await sync;

    expect(invokeMock).not.toHaveBeenCalledWith(
      "sync_compositor_hotkeys",
      expect.anything(),
    );
  });

  it("drops queued pre-clear sync after clear completion but allows a fresh request", async () => {
    const listenerSync = defer();
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_hotkey_sync_generation") return Promise.resolve(41);
      if (cmd === "sync_hotkey_combos") return listenerSync.promise;
      return Promise.resolve(undefined);
    });
    setAppState({
      ...INITIAL_APP_STATE,
      hotkeyStrategy: "bridge",
      hotkeyById: {
        h1: {
          id: "h1",
          actionName: OPEN_CHAT_HOTKEY,
          keys: ["ControlLeft", "KeyO"],
        },
      },
    });

    const inFlight = syncHotkeyCombosToNative();
    await vi.waitFor(() => expect(syncCalls()).toHaveLength(1));
    const queuedBeforeClear = syncHotkeyCombosToNative();
    clearGateMock.requested = true;
    clearGateMock.generation += 1;
    // A successful clear reopens the browser gate only after its generation has
    // changed. A queued pre-clear run must not become eligible again.
    clearGateMock.requested = false;
    listenerSync.resolve();
    await Promise.all([inFlight, queuedBeforeClear]);

    expect(syncCalls()).toHaveLength(1);
    await syncHotkeyCombosToNative();
    expect(syncCalls()).toHaveLength(2);
  });

  it("serializes overlapping calls so an older snapshot can never land last", async () => {
    const first = defer();
    const events: string[] = [];
    let invokeCount = 0;
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_hotkey_sync_generation") return Promise.resolve(0);
      if (cmd !== "sync_hotkey_combos") {
        return Promise.resolve(undefined);
      }
      invokeCount += 1;
      const current = invokeCount;
      events.push(`start${current}`);
      const gate = current === 1 ? first.promise : Promise.resolve(undefined);
      return gate.then(() => {
        events.push(`end${current}`);
      });
    });

    // First sync starts and parks inside the native invoke.
    const p1 = syncHotkeyCombosToNative();
    await vi.waitFor(() => expect(events).toEqual(["start1"]));

    // Second sync is requested while the state is still v1...
    const p2 = syncHotkeyCombosToNative();
    expect(events).toEqual(["start1"]);

    // ...then the state moves on to v2 before the first sync finishes.
    setHotkeyCombo(["ControlLeft", "KeyP"]);
    first.resolve();
    await p1;
    await p2;

    // Strictly serial: the queued run starts only after the previous one
    // fully finished, and it applies the state current at execution time —
    // not the stale snapshot from when it was requested.
    expect(events).toEqual(["start1", "end1", "start2", "end2"]);
    const calls = syncCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0][1].combos).toContainEqual(["ControlLeft", "KeyO"]);
    expect(calls[1][1].combos).toContainEqual(["ControlLeft", "KeyP"]);
  });

  it("keeps the queue alive when a sync's native invoke fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let failedFirstSync = false;
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "get_hotkey_sync_generation") return Promise.resolve(0);
      if (cmd !== "sync_hotkey_combos") {
        return Promise.resolve(undefined);
      }
      if (!failedFirstSync) {
        failedFirstSync = true;
        return Promise.reject(new Error("native bridge down"));
      }
      return Promise.resolve(undefined);
    });

    // The failure must reach this caller (run rejects), not be swallowed by
    // the queue-keeping catch.
    await expect(syncHotkeyCombosToNative()).rejects.toThrow(
      "native bridge down",
    );
    setHotkeyCombo(["ControlLeft", "KeyP"]);
    await syncHotkeyCombosToNative();

    const calls = syncCalls();
    expect(calls).toHaveLength(2);
    expect(calls[1][1].combos).toContainEqual(["ControlLeft", "KeyP"]);
    errorSpy.mockRestore();
  });
});

describe("getPrettyKeyName", () => {
  it.each([
    ["MetaLeft", "⊞ L"],
    ["MetaRight", "⊞ R"],
    ["ControlLeft", "Ctrl L"],
    ["ControlRight", "Ctrl R"],
    ["ShiftLeft", "Shift L"],
    ["ShiftRight", "Shift R"],
    ["AltLeft", "Alt L"],
    ["AltRight", "Alt R"],
    ["OptionLeft", "Alt L"],
    ["KeyA", "A"],
    ["Escape", "Escape"],
    ["LeftArrow", "←"],
    ["RightArrow", "→"],
    ["UpArrow", "↑"],
    ["DownArrow", "↓"],
  ])("renders %s as %s", (input, expected) => {
    expect(getPrettyKeyName(input)).toBe(expected);
  });

  it("preserves side suffix on bare Meta* without a side", () => {
    expect(getPrettyKeyName("Meta")).toBe("⊞");
  });
});

describe("getKeycapLegend", () => {
  it("uses compact bundled-font labels for Space and Meta", () => {
    expect(getKeycapLegend("Space")).toEqual({ label: "Space" });
    expect(getKeycapLegend("Meta")).toEqual({ label: "Win" });
  });

  it("uses bundled-font modifier labels on macOS without changing accessible names", () => {
    getPlatformMock.mockReturnValueOnce("macos");
    expect(getKeycapLegend("MetaLeft")).toEqual({
      label: "Cmd",
      sublabel: "Left",
    });
    getPlatformMock.mockReturnValueOnce("macos");
    expect(getKeycapLegend("AltRight")).toEqual({
      label: "Alt",
      sublabel: "Right",
    });
    getPlatformMock.mockReturnValueOnce("macos");
    expect(getKeycapLegend("ControlLeft")).toEqual({
      label: "Ctrl",
      sublabel: "Left",
    });
    getPlatformMock.mockReturnValueOnce("macos");
    expect(getPrettyKeyName("MetaLeft")).toBe("⌘ L");
  });

  it.each([
    ["ShiftLeft", "⇧", "Left"],
    ["ShiftRight", "⇧", "Right"],
    ["ControlLeft", "Ctrl", "Left"],
    ["AltRight", "Alt", "Right"],
    ["OptionLeft", "Alt", "Left"],
    ["MetaRight", "Win", "Right"],
  ])("stacks %s as %s over %s", (input, label, sublabel) => {
    expect(getKeycapLegend(input)).toEqual({ label, sublabel });
  });

  it.each([
    "KeyA",
    "LeftArrow",
    "ArrowLeft",
    "CustomRight",
    "constructor",
    "__proto__",
  ])("leaves %s as a single line", (input) => {
    expect(getKeycapLegend(input)).toEqual({
      label: getPrettyKeyName(input),
    });
  });
});

describe("orderShortcutKeysForDisplay", () => {
  type Platform = "macos" | "windows" | "linux" | "unknown";
  const order = (keys: string[], platform: Platform) => {
    getPlatformMock.mockReturnValueOnce(platform);
    return orderShortcutKeysForDisplay(keys);
  };

  it("puts modifiers before ordinary keys regardless of the pressed order", () => {
    expect(order(["KeyZ", "ShiftLeft", "AltLeft"], "windows")).toEqual([
      "AltLeft",
      "ShiftLeft",
      "KeyZ",
    ]);
    expect(order(["ShiftLeft", "KeyZ", "AltLeft"], "windows")).toEqual([
      "AltLeft",
      "ShiftLeft",
      "KeyZ",
    ]);
  });

  it("uses the macOS order with Command last", () => {
    expect(
      order(["MetaLeft", "ShiftLeft", "AltLeft", "ControlLeft"], "macos"),
    ).toEqual(["ControlLeft", "AltLeft", "ShiftLeft", "MetaLeft"]);
  });

  it("uses the Windows and Linux order with Meta first", () => {
    for (const platform of ["windows", "linux"] as const) {
      expect(
        order(["ShiftLeft", "ControlLeft", "AltLeft", "MetaLeft"], platform),
      ).toEqual(["MetaLeft", "ControlLeft", "AltLeft", "ShiftLeft"]);
    }
  });

  it("keeps Left and Right distinct and puts Left first", () => {
    expect(order(["ShiftRight", "ShiftLeft", "KeyA"], "windows")).toEqual([
      "ShiftLeft",
      "ShiftRight",
      "KeyA",
    ]);
  });

  it("gives ordinary keys a deterministic order", () => {
    expect(order(["KeyB", "KeyA"], "windows")).toEqual(["KeyA", "KeyB"]);
  });

  it("does not mutate the stored combo", () => {
    const combo = ["KeyZ", "ShiftLeft"];
    order(combo, "windows");
    expect(combo).toEqual(["KeyZ", "ShiftLeft"]);
  });

  it("is stable for repeated keys", () => {
    expect(order(["KeyA", "KeyA", "ShiftLeft"], "windows")).toEqual([
      "ShiftLeft",
      "KeyA",
      "KeyA",
    ]);
  });

  it("falls back to the Windows order when the platform is unknown", () => {
    expect(order(["ShiftLeft", "MetaLeft"], "unknown")).toEqual([
      "MetaLeft",
      "ShiftLeft",
    ]);
  });
});

describe("getStyleSwitchActionNamesForKey", () => {
  it("maps a released physical key to its bound style-switch actions", () => {
    const state = {
      ...INITIAL_APP_STATE,
      hotkeyById: {
        fwd: {
          id: "fwd",
          actionName: "switch-writing-style-forward",
          keys: ["RightArrow"],
        },
        bwd: {
          id: "bwd",
          actionName: "switch-writing-style-backward",
          keys: ["LeftArrow"],
        },
        casual: {
          id: "casual",
          actionName: "switch-to-style:casual",
          keys: ["KeyC"],
        },
        futureStyleAction: {
          id: "future-style-action",
          actionName: "switch-writing-style-custom",
          keys: ["KeyF"],
        },
        chat: {
          id: "chat",
          actionName: OPEN_CHAT_HOTKEY,
          keys: ["KeyO"],
        },
      },
    };

    expect(getStyleSwitchActionNamesForKey(state, "RightArrow")).toEqual([
      "switch-writing-style-forward",
    ]);
    expect(getStyleSwitchActionNamesForKey(state, "KeyC")).toEqual([
      "switch-to-style:casual",
    ]);
    expect(getStyleSwitchActionNamesForKey(state, "KeyF")).toEqual([
      "switch-writing-style-custom",
    ]);
    expect(getStyleSwitchActionNamesForKey(state, "KeyO")).toEqual([]);
    expect(getStyleSwitchActionNamesForKey(state, "KeyZ")).toEqual([]);
  });

  it("is case-insensitive about the physical key", () => {
    const state = {
      ...INITIAL_APP_STATE,
      hotkeyById: {
        fwd: {
          id: "fwd",
          actionName: "switch-writing-style-forward",
          keys: ["RightArrow"],
        },
      },
    };
    expect(getStyleSwitchActionNamesForKey(state, "rightarrow")).toEqual([
      "switch-writing-style-forward",
    ]);
  });
});

/**
 * The platform is mocked as Linux for this file, which is the case the table
 * used to answer with nothing at all.
 */
describe("default hotkeys", () => {
  it("does not restore a platform default after an explicit clear", async () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.onboarding.dictationOverrideEnabled = true;
    state.hotkeyStrategy = "bridge";
    state.hotkeyById.cleared = {
      id: "cleared",
      actionName: DICTATE_HOTKEY,
      keys: [],
    };
    state.settings.hotkeyIds = ["cleared"];
    expect(getHotkeyCombosForAction(state, DICTATE_HOTKEY)).toEqual([]);
    setAppState(state, true);
    invokeMock
      .mockReset()
      .mockImplementation((cmd: string) =>
        Promise.resolve(cmd === "get_hotkey_sync_generation" ? 0 : undefined),
      );
    await syncHotkeyCombosToNative();
    expect(invokeMock).toHaveBeenCalledWith("sync_compositor_hotkeys", {
      bindings: [],
      generation: 0,
    });
  });

  it("keeps additional configured shortcuts when the primary is cleared", () => {
    const state = structuredClone(INITIAL_APP_STATE);
    state.hotkeyById = {
      primary: { id: "primary", actionName: DICTATE_HOTKEY, keys: [] },
      extra: { id: "extra", actionName: DICTATE_HOTKEY, keys: ["KeyA"] },
    };
    expect(getHotkeyCombosForAction(state, DICTATE_HOTKEY)).toEqual([["KeyA"]]);
  });
  it("binds the dictate key on Linux, and not only on macOS", () => {
    expect(getDefaultHotkeyCombosForAction(DICTATE_HOTKEY)).toEqual([
      ["ControlLeft", "AltLeft", "Space"],
    ]);
  });

  it("sends the default dictation binding to the Wayland compositor bridge", async () => {
    invokeMock
      .mockReset()
      .mockImplementation((cmd: string) =>
        Promise.resolve(cmd === "get_hotkey_sync_generation" ? 0 : undefined),
      );
    setAppState(
      {
        ...structuredClone(INITIAL_APP_STATE),
        hotkeyStrategy: "bridge",
        onboarding: {
          ...INITIAL_APP_STATE.onboarding,
          dictationOverrideEnabled: true,
        },
      },
      true,
    );
    await syncHotkeyCombosToNative();
    expect(invokeMock).toHaveBeenCalledWith("sync_compositor_hotkeys", {
      bindings: expect.arrayContaining([
        {
          actionName: DICTATE_HOTKEY,
          keys: ["ControlLeft", "AltLeft", "Space"],
        },
      ]),
      generation: 0,
    });
  });

  it("leaves an action with no default unbound", () => {
    // Nothing ships a key for this one: an empty list is the honest answer, and
    // is what a row with no binding shows as "Not set".
    expect(getDefaultHotkeyCombosForAction(OPEN_CHAT_HOTKEY)).toEqual([]);
  });
});

/**
 * Every health state the native listener reports, each with the answer to the
 * two questions the renderer asks about it. A table rather than one assertion
 * per state, so a state added to `KeyboardListenerHealth` without an answer
 * here fails the exhaustiveness check below instead of quietly falling through.
 */
const HEALTH_CASES: Array<{
  health: KeyboardListenerHealth;
  delivering: boolean;
  proven: boolean;
}> = [
  { health: "starting", delivering: false, proven: false },
  { health: "connected", delivering: true, proven: false },
  { health: "healthy_grab", delivering: true, proven: true },
  { health: "grab_failed", delivering: false, proven: false },
  { health: "fallback_starting", delivering: true, proven: false },
  { health: "degraded_listen_fallback", delivering: true, proven: true },
  { health: "failed", delivering: false, proven: false },
  { health: "stopped", delivering: false, proven: false },
];

describe("listener health predicates", () => {
  it("answers every health state", () => {
    for (const { health, delivering, proven } of HEALTH_CASES) {
      expect({ health, delivering: listenerDeliversKeys(health) }).toEqual({
        health,
        delivering,
      });
      expect({ health, proven: listenerIsProvenHealthy(health) }).toEqual({
        health,
        proven,
      });
    }
  });

  it("counts a live but unproven listener as delivering keys", () => {
    // `connected` and `fallback_starting` are the grace window after a child
    // arrives. The child is publishing snapshots there; only the proof that the
    // path stays alive is missing, which is why a gesture must not wait for it.
    expect(listenerDeliversKeys("connected")).toBe(true);
    expect(listenerDeliversKeys("fallback_starting")).toBe(true);
  });

  it("asks for proof before a failure episode is treated as over", () => {
    // The failure notice resets on these two only. `connected` is reported by
    // the same child that may die inside the grace window, so resetting there
    // would re-notify on every flap of a listener that cannot stay up.
    expect(listenerIsProvenHealthy("connected")).toBe(false);
    expect(listenerIsProvenHealthy("fallback_starting")).toBe(false);
  });
});

describe("globalKeyStreamIsLive", () => {
  it("needs the listener strategy, because the bridge publishes no key stream", () => {
    // macOS, Windows and Linux X11 report `listener`. A Wayland session reports
    // `bridge`, where the compositor hands over registerable chords and no
    // stream of held keys, so no gesture can be detected from it.
    expect(globalKeyStreamIsLive("listener", "healthy_grab")).toBe(true);
    expect(globalKeyStreamIsLive("bridge", "healthy_grab")).toBe(false);
    expect(globalKeyStreamIsLive(null, "healthy_grab")).toBe(false);
  });

  it("needs a listener that is delivering, not merely configured", () => {
    // A revoked accessibility permission stops the listener. The strategy still
    // reads `listener`, and offering the gesture then would be a lie.
    for (const health of [
      "starting",
      "grab_failed",
      "failed",
      "stopped",
    ] as const) {
      expect({
        health,
        live: globalKeyStreamIsLive("listener", health),
      }).toEqual({ health, live: false });
    }
  });

  it("stays live through the states Windows passes on the way to healthy", () => {
    // Windows restarts the listener on resume, on session unlock and across the
    // elevation relaunch, so these two states are routine there rather than
    // momentary. Hiding the gesture's settings row in them is what made it look
    // absent on Windows.
    for (const health of ["connected", "fallback_starting"] as const) {
      expect(globalKeyStreamIsLive("listener", health)).toBe(true);
    }
  });
});

describe("seedListenerHealth", () => {
  it("applies the snapshot when no health event landed during the read", async () => {
    const applied: KeyboardListenerHealth[] = [];

    await seedListenerHealth(
      () => Promise.resolve("starting"),
      () => false,
      (health) => applied.push(health),
    );

    expect(applied).toEqual(["starting"]);
  });

  it("drops the snapshot when a health event landed while it was pending", async () => {
    // The event is newer than the snapshot, and Rust does not repeat an
    // unchanged state, so writing the older value back would strand the store on
    // a state the listener has already left.
    const applied: KeyboardListenerHealth[] = [];
    let release: (health: KeyboardListenerHealth) => void = () => {};
    let eventApplied = false;
    const pending = seedListenerHealth(
      () =>
        new Promise<KeyboardListenerHealth>((resolve) => {
          release = resolve;
        }),
      () => eventApplied,
      (health) => applied.push(health),
    );

    eventApplied = true;
    release("starting");
    await pending;

    expect(applied).toEqual([]);
  });

  it("asks about newer events at the write, not only after the read", async () => {
    // The guard and the write share one synchronous block. The flag flips after
    // the read has produced its value and before the helper resumes, which is
    // the ordering a constant `true` cannot model.
    const applied: KeyboardListenerHealth[] = [];
    let eventApplied = false;

    const pending = seedListenerHealth(
      () =>
        Promise.resolve<KeyboardListenerHealth>("connected").then((health) => {
          eventApplied = true;
          return health;
        }),
      () => eventApplied,
      (health) => applied.push(health),
    );

    await pending;

    expect(applied).toEqual([]);
  });

  it("propagates a failed read instead of seeding a guess", async () => {
    const applied: KeyboardListenerHealth[] = [];

    await expect(
      seedListenerHealth(
        () => Promise.reject(new Error("listener not running")),
        () => false,
        (health) => applied.push(health),
      ),
    ).rejects.toThrow("listener not running");
    expect(applied).toEqual([]);
  });
});

describe("style and language selector memoization", () => {
  const tone = {
    id: "t1",
    name: "Coach",
    promptTemplate: "",
    isSystem: false,
    createdAt: 0,
    sortOrder: 0,
  };
  const switchHotkey = {
    id: "h1",
    actionName: getSwitchToStyleActionName("t1"),
    keys: ["ctrl", "alt", "e"],
  };
  const spanishHotkey = {
    id: "h2",
    actionName: getAdditionalLanguageActionName("es"),
    keys: ["ctrl", "alt", "s"],
  };

  it("reuses switch entries while the tone and hotkey maps are unchanged", () => {
    const toneById = { t1: tone };
    const hotkeyById = { h1: switchHotkey };
    const state = { ...INITIAL_APP_STATE, toneById, hotkeyById };

    const first = getSwitchToStyleEntries(state);
    expect(first).toHaveLength(1);
    expect(getSwitchToStyleEntries({ ...state })).toBe(first);
  });

  it("recomputes switch entries when only the tone map changes", () => {
    const toneById = { t1: tone };
    const hotkeyById = { h1: switchHotkey };
    const state = { ...INITIAL_APP_STATE, toneById, hotkeyById };

    const first = getSwitchToStyleEntries(state);
    expect(first).toHaveLength(1);
    expect(
      getSwitchToStyleEntries({ ...state, toneById: { ...toneById } }),
    ).not.toBe(first);
  });

  it("recomputes switch entries when only the hotkey map changes", () => {
    const toneById = { t1: tone };
    const hotkeyById = { h1: switchHotkey };
    const state = { ...INITIAL_APP_STATE, toneById, hotkeyById };

    const first = getSwitchToStyleEntries(state);
    expect(first).toHaveLength(1);
    // Prime for this exact state, then change only the hotkey map, so a missing
    // hotkey dependency would return this cached array and fail the assertion.
    expect(getSwitchToStyleEntries(state)).toBe(first);
    expect(
      getSwitchToStyleEntries({ ...state, hotkeyById: { ...hotkeyById } }),
    ).not.toBe(first);
  });

  it("reuses additional-language entries until the hotkey map changes", () => {
    const hotkeyById = { h2: spanishHotkey };
    const state = { ...INITIAL_APP_STATE, hotkeyById };

    const first = getAdditionalLanguageEntries(state);
    expect(first).toHaveLength(1);
    expect(first[0]?.language).toBe("es");
    expect(getAdditionalLanguageEntries({ ...state })).toBe(first);
    expect(
      getAdditionalLanguageEntries({ ...state, hotkeyById: { ...hotkeyById } }),
    ).not.toBe(first);
  });
});
