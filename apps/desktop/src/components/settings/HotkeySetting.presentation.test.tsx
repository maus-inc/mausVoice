// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { beforeEach, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import {
  getDefaultHotkeyCombosForAction,
  getHotkeyCombosForAction,
} from "../../utils/keyboard.utils";
import en from "../../i18n/locales/en.json";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { HotkeySetting } from "./HotkeySetting";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  remove: vi.fn(),
  sync: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({
    saveHotkey: mocks.save,
    deleteHotkey: mocks.remove,
  }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

beforeEach(() => {
  mocks.save.mockReset().mockImplementation(() => Promise.resolve());
  mocks.remove.mockReset().mockImplementation(() => Promise.resolve());
  mocks.sync.mockReset().mockResolvedValue(true);
  mocks.error.mockReset();
});

const renderSetting = (actionName: string, requireLoaded = false) => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: en },
        createElement(HotkeySetting, {
          title: "Hold to dictate",
          description: "Hold a key",
          actionName,
          requireLoaded,
        }),
      ),
    ),
  );
  return {
    host,
    cleanup: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

it("marks the platform default combo as Default when nothing is configured", () => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    expect(host.textContent).toContain("Default");
  } finally {
    cleanup();
  }
});

it("does not mark a custom combo as Default", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
  };
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    expect(host.textContent).not.toContain("Default");
  } finally {
    cleanup();
  }
});

it("shows the additional binding ordinal as a visible label", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary", "extra"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
    extra: { id: "extra", actionName: "dictate", keys: ["KeyB"] },
  };
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    const label = [...host.querySelectorAll("span")].find((node) =>
      node.textContent?.includes("Additional shortcut 1"),
    );
    expect(label).toBeTruthy();
    expect(label?.hasAttribute("hidden")).toBe(false);
  } finally {
    cleanup();
  }
});

it("names the conflicting action in the overlap warning", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["dictate", "cancel"];
  state.hotkeyById = {
    dictate: {
      id: "dictate",
      actionName: "dictate",
      keys: ["ControlLeft", "KeyA"],
    },
    cancel: {
      id: "cancel",
      actionName: "cancel-transcription",
      keys: ["ControlLeft"],
    },
  };
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    expect(host.textContent).toContain("Overlaps with");
    expect(host.textContent).toContain("Cancel transcription");
    expect(host.textContent).toContain(
      "One press may trigger more than one action.",
    );
  } finally {
    cleanup();
  }
});

it("keeps the overlap live region mounted before a conflict appears", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["dictate"];
  state.hotkeyById = {
    dictate: {
      id: "dictate",
      actionName: "dictate",
      keys: ["ControlLeft", "KeyA"],
    },
  };
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    // The status region has to exist while there is nothing to announce, so a
    // conflict detected later changes an existing region instead of inserting
    // a populated one that screen readers may pass over in silence.
    const region = host.querySelector('[role="status"]');
    const wrapper = region?.parentElement;
    if (!region || !wrapper) {
      throw new Error(
        "the overlap live region and its wrapper must be mounted",
      );
    }
    expect(region.textContent).toBe("");
    // While idle the region stays in the accessibility tree: it is visually
    // hidden (clipped, absolutely positioned), not display:none, so the live
    // region is present before the first conflict and the later content change
    // is announced. The wrapper generates no box, so the row spacing is
    // unchanged.
    expect(getComputedStyle(region).display).not.toBe("none");
    expect(getComputedStyle(region).position).toBe("absolute");
    expect(getComputedStyle(wrapper).display).toBe("contents");
    act(() =>
      produceAppState((state) => {
        state.hotkeyById["cancel"] = {
          id: "cancel",
          actionName: "cancel-transcription",
          keys: ["ControlLeft"],
        };
        state.settings.hotkeyIds.push("cancel");
      }),
    );
    expect(host.querySelector('[role="status"]')).toBe(region);
    expect(getComputedStyle(wrapper).display).toBe("block");
    expect(getComputedStyle(region).display).toBe("flex");
    expect(region.textContent).toContain("Overlaps with");
    expect(region.textContent).toContain("Cancel transcription");
  } finally {
    cleanup();
  }
});

it("opens an unsaved recorder for Add another without clearing the platform default", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    expect(add).toBeDefined();
    act(() => add?.click());
    // A second recorder is on screen for the user to record into.
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(2);
    expect(host.textContent).toContain("Additional shortcut 1");
    // Nothing was written: an empty saved binding would read as an explicit
    // clear and switch off a default the user never touched.
    expect(Object.keys(getAppState().hotkeyById)).toEqual([]);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual(
      getDefaultHotkeyCombosForAction("dictate"),
    );
  } finally {
    cleanup();
  }
});

it("drops an unsaved additional recorder without writing anything", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const remove = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Delete hotkey",
    );
    expect(remove).toBeDefined();
    act(() => remove?.click());
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(1);
    expect(Object.keys(getAppState().hotkeyById)).toEqual([]);
  } finally {
    cleanup();
  }
});

it("keeps the inherited default when the first additional chord is recorded", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    // The recorder reads the keys the native listener reports held, so the
    // chord is driven through that same seam rather than a synthetic DOM event.
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      // Keeping the default and saving the chord are one ordered step, so the
      // assertions have to wait for both writes to settle.
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // The default the primary row was showing must survive as a real binding;
    // the first saved record otherwise ends the action's inheritance of it.
    // The exact pair, in order: the kept default leads and the recorded chord
    // sits behind it. A weaker assertion would pass with the default twice.
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual([
      defaults[0],
      ["KeyE"],
    ]);
  } finally {
    cleanup();
  }
});

it("does not save the chord when keeping the inherited default fails", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  mocks.save.mockImplementation(() => Promise.reject(new Error("disk full")));
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Only one write was attempted: the chord must not land on its own, or it
    // would become the sole binding and retire the default it was added beside.
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.hotkeyIds).toEqual([]);
    // The recorder is still there holding the chord for a retry, not an empty
    // row the user would have to record into again.
    const afterFailure = [...host.querySelectorAll('[role="textbox"]')];
    expect(afterFailure.length).toBe(2);
    expect(afterFailure[afterFailure.length - 1].textContent).toContain("E");
  } finally {
    cleanup();
  }
});

it("shows one row for a draft chord while its save is still in flight", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
  };
  setAppState(state, true);
  // The write is held open by hand, so the resolver only exists once the
  // component has actually started saving.
  let land: (() => void) | undefined;
  mocks.save.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        land = resolve;
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // The optimistic publish and the draft describe one binding, so the row
    // must not appear twice while the write is on its way to disk.
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(2);
    expect(land).toBeTypeOf("function");
    await act(async () => {
      land?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(2);
  } finally {
    cleanup();
  }
});

it("brings the draft chord back when its own save fails", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
  };
  setAppState(state, true);
  mocks.save.mockImplementation(() => Promise.reject(new Error("disk full")));
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // The rollback took the optimistic row back out, so the draft is the row
    // on screen again and it still holds the chord for a retry.
    expect(getAppState().settings.hotkeyIds).toEqual(["primary"]);
    const visible = [...host.querySelectorAll('[role="textbox"]')];
    expect(visible.length).toBe(2);
    expect(visible[visible.length - 1].textContent).toContain("E");
  } finally {
    cleanup();
  }
});

it("deletes the published row when its draft save is still in flight", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
  };
  setAppState(state, true);
  // The write is held open by hand, so the resolver only exists once the
  // component has actually started saving.
  let land: (() => void) | undefined;
  mocks.save.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        land = resolve;
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const remove = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Delete hotkey",
    );
    act(() => remove?.click());
    // The row on screen is the published binding, so removing it takes the
    // binding out of the store and forgets the draft behind it, instead of
    // only forgetting the draft and leaving the saved row in place.
    expect(getAppState().settings.hotkeyIds).toEqual(["primary"]);
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(1);
    expect(land).toBeTypeOf("function");
    await act(async () => {
      land?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // The delete is queued behind the save it overtakes, so it reaches the
    // repo once that write settles.
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.hotkeyIds).toEqual(["primary"]);
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(1);
  } finally {
    cleanup();
  }
});

it("does not save the chord when its draft was deleted while the default was being kept", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  let land: (() => void) | undefined;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        land = resolve;
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = ["KeyE"];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    // Keeping the default is in flight; the draft is still the row on screen.
    expect(land).toBeTypeOf("function");
    const remove = [...host.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === "Delete hotkey",
    );
    act(() => remove?.click());
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(1);
    await act(async () => {
      land?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Only the default was written. The deleted row must not come back as a
    // saved binding just because the write it was waiting on succeeded.
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual([
      defaults[0],
    ]);
    expect(host.querySelectorAll('[role="textbox"]').length).toBe(1);
  } finally {
    cleanup();
  }
});

it("does not overwrite a newer recording with the chord the default write captured", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  const resolvers: (() => void)[] = [];
  mocks.save.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        resolvers.push(resolve);
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  const record = async (key: string) => {
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = [key];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    // The first recording starts the keep-the-default write, which is held open.
    await record("KeyE");
    expect(resolvers.length).toBe(1);
    // The second recording is the user's latest choice. It waits for the
    // retention write rather than reading its optimistic row as a durable
    // primary, so nothing new has reached the repo yet.
    await record("KeyF");
    expect(resolvers.length).toBe(1);
    await act(async () => {
      resolvers[0]?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // The continuation must not publish the chord it captured: the newer
    // recording is the one that goes through, and only once the default is kept.
    expect(resolvers.length).toBe(2);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toContainEqual([
      "KeyF",
    ]);
    expect(
      getHotkeyCombosForAction(getAppState(), "dictate"),
    ).not.toContainEqual(["KeyE"]);
    await act(async () => {
      resolvers[1]?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual([
      defaults[0],
      ["KeyF"],
    ]);
  } finally {
    cleanup();
  }
});

it("keeps the newest chord in the draft when both of its saves fail", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
  };
  setAppState(state, true);
  const rejecters: ((error: Error) => void)[] = [];
  mocks.save.mockImplementation(
    () =>
      new Promise<void>((_resolve, reject) => {
        rejecters.push(reject);
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  const record = async (key: string) => {
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const row = recorders[recorders.length - 1] as HTMLElement;
    act(() => row.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = [key];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    await record("KeyE");
    // The first write is still in flight, so the row on screen is the published
    // one and the second recording edits that row.
    expect(rejecters.length).toBe(1);
    await record("KeyF");
    await act(async () => {
      rejecters[0]?.(new Error("disk full"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      rejecters[1]?.(new Error("disk full"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Both writes failed, so the rollback reveals the draft again. It has to
    // hold the chord the user recorded last, not the one the first attempt took.
    expect(getAppState().settings.hotkeyIds).toEqual(["primary"]);
    const visible = [...host.querySelectorAll('[role="textbox"]')];
    expect(visible.length).toBe(2);
    expect(visible[visible.length - 1].textContent).toContain("F");
  } finally {
    cleanup();
  }
});

it("does not save a second chord on the strength of an optimistic default row", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  const settlers: ((error?: Error) => void)[] = [];
  mocks.save.mockImplementation(
    () =>
      new Promise<void>((resolve, reject) => {
        settlers.push((error) => (error ? reject(error) : resolve()));
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  const record = async (key: string) => {
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const draft = recorders[recorders.length - 1] as HTMLElement;
    act(() => draft.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = [key];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    await record("KeyE");
    expect(settlers.length).toBe(1);
    // The default row is on screen but not on disk yet. A second recording must
    // not read it as a durable primary and save its chord independently.
    await record("KeyF");
    expect(settlers.length).toBe(1);
    await act(async () => {
      settlers[0]?.(new Error("disk full"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Keeping the default failed, so no chord may persist: it would become the
    // action's only binding and retire the inherited default.
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual(
      defaults,
    );
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    expect(recorders[recorders.length - 1].textContent).toContain("F");
  } finally {
    cleanup();
  }
});

it("shows the landed chord when a newer recording fails after it", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeyIds = ["primary"];
  state.hotkeyById = {
    primary: { id: "primary", actionName: "dictate", keys: ["KeyA"] },
  };
  setAppState(state, true);
  const settlers: ((error?: Error) => void)[] = [];
  mocks.save.mockImplementation(
    () =>
      new Promise<void>((resolve, reject) => {
        settlers.push((error) => (error ? reject(error) : resolve()));
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  const record = async (key: string) => {
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const row = recorders[recorders.length - 1] as HTMLElement;
    act(() => row.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = [key];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    await record("KeyE");
    await record("KeyF");
    await act(async () => {
      settlers[0]?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      settlers[1]?.(new Error("disk full"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // E reached disk, so it is the durable value the failed F rolls back to.
    // The row stays on screen holding it: a draft is only rendered while no
    // save for its id has landed, and in that window `saved` is false, so the
    // success handler never drops a draft a newer recording still needs.
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual([
      ["KeyA"],
      ["KeyE"],
    ]);
    const visible = [...host.querySelectorAll('[role="textbox"]')];
    expect(visible.length).toBe(2);
    expect(visible[visible.length - 1].textContent).toContain("E");
  } finally {
    cleanup();
  }
});

it("waits for a pending primary recording before saving an additional chord", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  const settlers: ((error?: Error) => void)[] = [];
  mocks.save.mockImplementation(
    () =>
      new Promise<void>((resolve, reject) => {
        settlers.push((error) => (error ? reject(error) : resolve()));
      }),
  );
  const { host, cleanup } = renderSetting("dictate");
  const recordInto = async (index: number, key: string) => {
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const row = (
      index < 0 ? recorders[recorders.length + index] : recorders[index]
    ) as HTMLElement;
    act(() => row.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = [key];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  try {
    // The primary recorder takes the first binding while the default is still
    // inherited, so its row is optimistic too.
    await recordInto(0, "KeyP");
    expect(settlers.length).toBe(1);
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    await recordInto(-1, "KeyE");
    // The additional chord must not read that optimistic row as a durable
    // primary and commit independently of it.
    expect(settlers.length).toBe(1);
    await act(async () => {
      settlers[0]?.(new Error("disk full"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual(
      defaults,
    );
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    expect(recorders[recorders.length - 1].textContent).toContain("E");
  } finally {
    cleanup();
  }
});

it("allows a later first-row write after an earlier one failed", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  let attempt = 0;
  mocks.save.mockImplementation(() => {
    attempt += 1;
    return attempt === 1
      ? Promise.reject(new Error("disk full"))
      : Promise.resolve();
  });
  const { host, cleanup } = renderSetting("dictate");
  const record = async (key: string) => {
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const row = recorders[recorders.length - 1] as HTMLElement;
    act(() => row.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = [key];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    await record("KeyE");
    expect(mocks.save).toHaveBeenCalledTimes(1);
    // A failed retention must not stay in the ref, or every later attempt
    // would be handed the same settled promise and never reach the repo.
    await record("KeyF");
    expect(mocks.save.mock.calls.length).toBeGreaterThan(1);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual([
      defaults[0],
      ["KeyF"],
    ]);
  } finally {
    cleanup();
  }
});

it("recovers when the first-row write rejects instead of reporting failure", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = {};
  state.settings.hotkeyIds = [];
  setAppState(state, true);
  const defaults = getDefaultHotkeyCombosForAction("dictate");
  let attempt = 0;
  mocks.save.mockImplementation(() => {
    attempt += 1;
    return attempt === 1
      ? Promise.reject(new Error("disk full"))
      : Promise.resolve();
  });
  // saveKey reports a failure through the snackbar. If that reporter throws, the
  // write rejects rather than resolving false, so the pending ref has to clear
  // on the rejection path too.
  let report = true;
  mocks.error.mockImplementation(() => {
    if (report) {
      report = false;
      throw new Error("snackbar unavailable");
    }
  });
  const { host, cleanup } = renderSetting("dictate");
  const record = async (key: string) => {
    const recorders = [...host.querySelectorAll('[role="textbox"]')];
    const row = recorders[recorders.length - 1] as HTMLElement;
    act(() => row.focus());
    act(() =>
      produceAppState((state) => {
        state.keysHeld = [key];
      }),
    );
    await act(async () => {
      produceAppState((state) => {
        state.keysHeld = [];
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  try {
    const add = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.trim().startsWith("Add another"),
    );
    act(() => add?.click());
    await record("KeyE");
    expect(mocks.save).toHaveBeenCalledTimes(1);
    await record("KeyF");
    expect(mocks.save.mock.calls.length).toBeGreaterThan(1);
    expect(getHotkeyCombosForAction(getAppState(), "dictate")).toEqual([
      defaults[0],
      ["KeyF"],
    ]);
  } finally {
    cleanup();
  }
});

it("hides quick shortcut editors during loading and failure, and restores their drafts after retry", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeysStatus = "success";
  state.hotkeyById.primary = {
    id: "primary",
    actionName: "dictate",
    keys: ["KeyA"],
  };
  state.settings.hotkeyIds = ["primary"];
  setAppState(state, true);
  const { host, cleanup } = renderSetting("dictate", true);
  try {
    const add = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add another",
    );
    if (!add) throw new Error("Missing add button");
    act(() => add.click());
    expect(host.textContent).toContain("Additional shortcut 1");
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
      }),
    );
    expect(host.querySelector('[role="textbox"]')).toBeNull();
    expect(host.textContent).toContain("Loading shortcuts");
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
      }),
    );
    expect(host.querySelector('[role="textbox"]')).toBeNull();
    expect(host.textContent).toContain("Could not load shortcuts");
    expect(
      [...host.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Try again",
      ),
    ).toBe(true);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "success";
      }),
    );
    expect(host.querySelector('[role="textbox"]')).not.toBeNull();
    expect(host.textContent).toContain("Additional shortcut 1");
  } finally {
    cleanup();
  }
});

it("keeps an activation warning on a saved quick shortcut until an explicit retry succeeds", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "listener";
  state.settings.hotkeysStatus = "success";
  state.hotkeyById.primary = {
    id: "primary",
    actionName: "dictate",
    keys: ["KeyA"],
  };
  state.settings.hotkeyIds = ["primary"];
  setAppState(state, true);
  mocks.sync.mockResolvedValueOnce(false).mockResolvedValue(true);
  const { host, cleanup } = renderSetting("dictate", true);
  try {
    const recorder = host.querySelector<HTMLElement>('[role="textbox"]');
    if (!recorder) throw new Error("Missing recorder");
    act(() => recorder.focus());
    act(() =>
      produceAppState((draft) => {
        draft.keysHeld = ["KeyB"];
      }),
    );
    await act(async () => {
      produceAppState((draft) => {
        draft.keysHeld = [];
      });
      for (let i = 0; i < 15; i += 1) await Promise.resolve();
    });
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyB"]);
    expect(host.textContent).toContain(
      "Could not activate the current hotkey. Please try again.",
    );
    const retry = [...host.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Try again",
    );
    if (!retry) throw new Error("Missing activation retry");
    await act(async () => {
      retry.click();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain(
      "Could not activate the current hotkey. Please try again.",
    );
  } finally {
    cleanup();
  }
});

it("releases an interrupted recorder and retains a failed activation for retry", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "listener";
  state.settings.hotkeysStatus = "success";
  state.hotkeyById.primary = {
    id: "primary",
    actionName: "dictate",
    keys: ["KeyA"],
  };
  state.settings.hotkeyIds = ["primary"];
  setAppState(state, true);
  let finishSave!: () => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  // Exercise the same readiness guard as the real queued native call.
  mocks.sync.mockImplementation(
    async (guard?: () => boolean) => guard?.() ?? true,
  );
  const { host, cleanup } = renderSetting("dictate", true);
  try {
    const recorder = host.querySelector<HTMLElement>('[role="textbox"]');
    if (!recorder) throw new Error("Missing recorder");
    act(() => recorder.focus());
    expect(getAppState().isRecordingHotkey).toBe(true);
    await act(async () => {
      produceAppState((draft) => {
        draft.keysHeld = ["KeyB"];
      });
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(mocks.save).toHaveBeenCalledOnce();
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
        draft.keysHeld = [];
      }),
    );
    expect(getAppState().isRecordingHotkey).toBe(false);
    expect(host.querySelector('[role="textbox"]')).toBeNull();
    await act(async () => {
      finishSave();
      for (let i = 0; i < 15; i += 1) await Promise.resolve();
    });
    act(() =>
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "success";
      }),
    );
    expect(getAppState().hotkeyById.primary.keys).toEqual(["KeyB"]);
    expect(host.textContent).toContain("Could not activate the current hotkey");
    const retry = [...host.querySelectorAll("button")].find(
      (item) => item.textContent?.trim() === "Try again",
    );
    if (!retry) throw new Error("Missing activation retry");
    await act(async () => {
      retry.click();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain(
      "Could not activate the current hotkey",
    );
  } finally {
    cleanup();
  }
});
