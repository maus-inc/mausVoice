// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  sync: vi.fn(),
  error: vi.fn(),
  load: vi.fn(),
  clearRequested: vi.fn(() => false),
}));
vi.mock("../../repos", () => ({
  getHotkeyRepo: () => ({ replaceStyleHotkeys: mocks.replace }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../../actions/hotkey.actions", () => ({
  loadHotkeys: mocks.load,
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("../../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/local-data-write-gate")
  >()),
  isLocalDataClearRequested: mocks.clearRequested,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { StyleHotkeysDialog } from "./StyleHotkeysDialog";

ensureUiHarness();
it("locks style shortcut edits and dismissals while replacing, then allows a failed save to be retried", async () => {
  let reject!: (error: Error) => void;
  mocks.replace.mockReset().mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  mocks.replace.mockResolvedValue([]);
  mocks.sync.mockReset().mockResolvedValue(undefined);
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    const hotkey = requireElement(
      document.querySelector<HTMLElement>(
        '.MuiDialogContent-root div[tabindex="0"]',
      ),
      "hotkey",
    );
    expect(hotkey.getAttribute("role")).toBe("textbox");
    expect(hotkey.getAttribute("aria-label")).toBe("Shortcut for Concise");
    expect(
      document.getElementById(hotkey.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBeTruthy();
    act(() => hotkey.focus());
    expect(getAppState().isRecordingHotkey).toBe(true);
    const save = button("Save");
    act(() => {
      save.focus();
      save.click();
      save.click();
      button("Cancel").click();
    });
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    expect(hotkey.getAttribute("aria-disabled")).toBe("true");
    expect(hotkey.tabIndex).toBe(-1);
    expect(save.disabled).toBe(false);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(save);
    expect(save.querySelector('[role="progressbar"]')).not.toBeNull();
    act(() => {
      save.click();
      save.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    expect(getAppState().isRecordingHotkey).toBe(false);
    await act(async () => {
      reject(new Error("failed"));
    });
    expect(mocks.error).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Error: failed",
    );
    expect(hotkey.getAttribute("aria-disabled")).toBeNull();
    expect(save.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(save);
    await act(async () => {
      save.click();
    });
    expect(mocks.replace).toHaveBeenCalledTimes(2);
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("keeps the dialog open for a retry when the native sync fails after the save", async () => {
  // The repo replacement runs the same guard the native check does: the rows the
  // caller expects must still be the stored ones, or the save is rejected as
  // changed elsewhere. A retry that resends the pre-save snapshot trips it.
  let stored: unknown[] = [];
  mocks.replace
    .mockReset()
    .mockImplementation((_prefix, next, _lease, expected) => {
      if (JSON.stringify(expected ?? []) !== JSON.stringify(stored)) {
        return Promise.reject(new Error("STYLE_HOTKEYS_CHANGED"));
      }
      stored = next;
      return Promise.resolve(next);
    });
  mocks.sync
    .mockReset()
    .mockRejectedValueOnce(new Error("sync failed"))
    .mockImplementation(() => Promise.resolve());
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    const hotkey = requireElement(
      document.querySelector<HTMLElement>(
        '.MuiDialogContent-root div[tabindex="0"]',
      ),
      "hotkey",
    );
    act(() => hotkey.focus());
    act(() => {
      produceAppState((draft) => {
        draft.keysHeld = ["MetaLeft", "KeyK"];
      });
    });
    await act(() => {
      button("Save").click();
    });
    // The rows are committed in one transaction before the native sync runs,
    // so the failure is reported without discarding them or closing the dialog.
    expect(mocks.replace).toHaveBeenCalledTimes(1);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    // The dialog reports the failure in its own error surface rather than a
    // snackbar, because the dialog is still open and owns the retry.
    expect(mocks.error).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "sync failed",
    );
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    expect(button("Save").getAttribute("aria-busy")).not.toBe("true");
    await act(() => {
      button("Save").click();
    });
    // The retry carries the committed rows, not the snapshot from before the
    // first save, so the native guard accepts it instead of reporting a conflict.
    expect(mocks.replace).toHaveBeenCalledTimes(2);
    expect(mocks.replace.mock.calls[1][3]).toEqual(stored);
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it.each(["failure", "superseded"] as const)(
  "preserves a style draft and rebases after a %s conflict reload",
  async (scenario) => {
    mocks.replace
      .mockReset()
      .mockRejectedValueOnce(new Error("STYLE_HOTKEYS_CHANGED"))
      .mockResolvedValueOnce([]);
    mocks.sync.mockReset().mockResolvedValue(undefined);
    mocks.error.mockReset();
    let completeRead: () => void = () => {
      throw new Error("Read has not started");
    };
    mocks.load.mockReset();
    if (scenario === "failure") {
      mocks.load
        .mockImplementationOnce(async () => {
          produceAppState((draft) => {
            draft.settings.hotkeysStatus = "error";
          });
          return false;
        })
        .mockImplementationOnce(() => {
          produceAppState((draft) => {
            draft.settings.hotkeysStatus = "loading";
          });
          return new Promise<boolean>((resolve) => {
            completeRead = () => {
              produceAppState((draft) => {
                draft.hotkeyById.existing.keys = ["Cmd", "2"];
                draft.settings.hotkeysStatus = "success";
              });
              resolve(true);
            };
          });
        });
    } else {
      mocks.load.mockImplementationOnce(() => {
        produceAppState((draft) => {
          draft.settings.hotkeysStatus = "loading";
        });
        return new Promise<boolean>((resolve) => {
          completeRead = () => resolve(false);
        });
      });
    }
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = true;
      draft.settings.hotkeysStatus = "success";
      draft.tones.status = "success";
      draft.toneById.test = {
        id: "test",
        name: "Concise",
        sortOrder: 1,
        isDeprecated: false,
      } as (typeof draft.toneById)[string];
      draft.hotkeyById.existing = {
        id: "existing",
        actionName: "switch-to-style:test",
        keys: ["Cmd", "1"],
      };
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const button = (text: string) =>
      requireElement(
        [...document.querySelectorAll("button")].find(
          (element) => element.textContent?.trim() === text,
        ),
        text,
      );
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(StyleHotkeysDialog),
          ),
        ),
      );
      const clear = requireElement(
        document.querySelector<HTMLButtonElement>(
          'button[aria-label="Clear style hotkey"]',
        ),
        "clear style hotkey",
      );
      act(() => clear.click());
      await act(async () => button("Save").click());
      expect(mocks.load).toHaveBeenCalledTimes(1);

      if (scenario === "failure") {
        expect(document.body.textContent).toContain(
          "Failed to load style hotkeys",
        );
        await act(async () => button("Try again").click());
        expect(mocks.load).toHaveBeenCalledTimes(2);
      }
      const pendingSave = button("Save");
      expect(
        pendingSave.disabled ||
          pendingSave.getAttribute("aria-disabled") === "true",
      ).toBe(true);
      act(() => pendingSave.click());
      expect(mocks.replace).toHaveBeenCalledTimes(1);
      expect(document.body.textContent).toContain("Set hotkey");

      await act(async () => {
        if (scenario === "superseded") {
          // The newer read publishes before the older conflict read returns false.
          produceAppState((draft) => {
            draft.hotkeyById.existing.keys = ["Cmd", "2"];
            draft.settings.hotkeysStatus = "success";
          });
        }
        completeRead();
      });
      expect(getAppState().hotkeyById.existing.keys).toEqual(["Cmd", "2"]);
      expect(document.body.textContent).toContain("Set hotkey");
      expect(button("Save").disabled).toBe(false);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        "Your style shortcuts changed in another window. Review them and save again.",
      );
      expect(mocks.error).not.toHaveBeenCalled();

      await act(async () => button("Save").click());
      expect(mocks.replace).toHaveBeenLastCalledWith(
        "switch-to-style:",
        [],
        undefined,
        [
          {
            id: "existing",
            actionName: "switch-to-style:test",
            keys: ["Cmd", "2"],
          },
        ],
      );
      expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  },
);

it("does not rebase a pending conflict onto a snapshot observed during a local-data clear", async () => {
  mocks.clearRequested.mockReturnValue(false);
  mocks.replace
    .mockReset()
    .mockRejectedValueOnce(new Error("STYLE_HOTKEYS_CHANGED"))
    .mockResolvedValueOnce([]);
  mocks.sync.mockReset().mockResolvedValue(undefined);
  mocks.error.mockReset();
  mocks.load.mockReset().mockImplementationOnce(async () => {
    produceAppState((draft) => {
      draft.settings.hotkeysStatus = "error";
    });
    return false;
  });
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.tones.status = "success";
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
    draft.hotkeyById.existing = {
      id: "existing",
      actionName: "switch-to-style:test",
      keys: ["Cmd", "1"],
    };
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    act(() =>
      requireElement(
        document.querySelector<HTMLButtonElement>(
          'button[aria-label="Clear style hotkey"]',
        ),
        "clear style hotkey",
      ).click(),
    );
    await act(async () => button("Save").click());
    expect(button("Save").disabled).toBe(true);

    mocks.clearRequested.mockReturnValue(true);
    await act(async () => {
      produceAppState((draft) => {
        draft.hotkeyById.existing.keys = ["Cmd", "2"];
        draft.settings.hotkeysStatus = "success";
      });
    });
    expect(button("Save").disabled).toBe(true);
    expect(document.querySelector('[role="alert"]')).toBeNull();

    mocks.clearRequested.mockReturnValue(false);
    await act(async () => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "loading";
      });
    });
    await act(async () => {
      produceAppState((draft) => {
        draft.hotkeyById.existing.keys = ["Cmd", "3"];
        draft.settings.hotkeysStatus = "success";
      });
    });
    expect(button("Save").disabled).toBe(false);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Your style shortcuts changed in another window",
    );
    await act(async () => button("Save").click());
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "switch-to-style:",
      [],
      undefined,
      [
        {
          id: "existing",
          actionName: "switch-to-style:test",
          keys: ["Cmd", "3"],
        },
      ],
    );
  } finally {
    mocks.clearRequested.mockReturnValue(false);
    act(() => root.unmount());
    container.remove();
  }
});

it("sends the style group it opened with, and resyncs when another window changed it", async () => {
  mocks.replace.mockReset();
  mocks.replace
    .mockRejectedValueOnce(
      new Error("error returned from database: STYLE_HOTKEYS_CHANGED"),
    )
    .mockResolvedValueOnce([]);
  mocks.sync.mockReset().mockResolvedValue(undefined);
  mocks.error.mockReset();
  mocks.load.mockReset().mockImplementation(async () => {
    produceAppState((draft) => {
      draft.hotkeyById.existing.keys = ["Cmd", "2"];
      draft.hotkeyById.unrelated = {
        id: "unrelated",
        actionName: "toggle-recording",
        keys: ["Cmd", "3"],
      } as (typeof draft.hotkeyById)[string];
      draft.settings.hotkeysStatus = "success";
    });
    return true;
  });
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.toneById.test = {
      id: "test",
      name: "Concise",
      sortOrder: 1,
      isDeprecated: false,
    } as (typeof draft.toneById)[string];
    draft.hotkeyById.existing = {
      id: "existing",
      actionName: "switch-to-style:other",
      keys: ["Cmd", "1"],
    } as (typeof draft.hotkeyById)[string];
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const button = (text: string) =>
    requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === text,
      ),
      text,
    );
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    await act(() => {
      button("Save").click();
    });
    // The group the dialog rendered with travels with the replacement, so
    // native can refuse to delete a shortcut another window just saved.
    expect(mocks.replace).toHaveBeenCalledWith(
      "switch-to-style:",
      expect.any(Array),
      undefined,
      [
        {
          id: "existing",
          actionName: "switch-to-style:other",
          keys: ["Cmd", "1"],
        },
      ],
    );
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Your style shortcuts changed in another window. Review them and save again.",
    );
    expect(mocks.error).not.toHaveBeenCalled();
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    await act(() => {
      button("Save").click();
    });
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "switch-to-style:",
      expect.any(Array),
      undefined,
      [
        {
          id: "existing",
          actionName: "switch-to-style:other",
          keys: ["Cmd", "2"],
        },
      ],
    );
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it.each(["replace", "sync"] as const)(
  "reports a %s failure without putting an old error in a reopened dialog",
  async (stage) => {
    let reject!: (error: Error) => void;
    const deferred = () =>
      new Promise<never>((_, fail) => {
        reject = fail;
      });
    mocks.replace
      .mockReset()
      .mockImplementation(() =>
        stage === "replace" ? deferred() : Promise.resolve([]),
      );
    mocks.sync
      .mockReset()
      .mockImplementation(() =>
        stage === "sync" ? deferred() : Promise.resolve(),
      );
    mocks.error.mockReset();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = true;
      draft.settings.hotkeysStatus = "success";
      draft.tones.status = "success";
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(StyleHotkeysDialog),
          ),
        ),
      );
      const save = requireElement(
        [...document.querySelectorAll("button")].find(
          (element) => element.textContent?.trim() === "Save",
        ),
        "Save",
      );
      await act(async () => {
        save.click();
      });
      expect(reject).toBeDefined();
      act(() =>
        produceAppState((draft) => {
          draft.settings.styleHotkeysDialogOpen = false;
        }),
      );
      act(() =>
        produceAppState((draft) => {
          draft.settings.styleHotkeysDialogOpen = true;
        }),
      );
      const error = new Error("old failure");
      await act(async () => reject(error));
      expect(mocks.error).toHaveBeenCalledWith(error);
      expect(
        document.querySelector('[role="alert"]')?.textContent ?? "",
      ).not.toContain("old failure");
      expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  },
);

it("shows a native sync failure inside the current dialog and permits retry", async () => {
  mocks.replace.mockReset().mockResolvedValue([]);
  mocks.sync
    .mockReset()
    .mockRejectedValueOnce(new Error("sync failed"))
    .mockResolvedValueOnce(undefined);
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.tones.status = "success";
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    const save = requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === "Save",
      ),
      "Save",
    );
    await act(async () => save.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Error: sync failed",
    );
    expect(mocks.error).not.toHaveBeenCalled();
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    await act(async () => save.click());
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it.each(["replace", "sync"] as const)(
  "does not close a reopened dialog when an earlier %s succeeds",
  async (stage) => {
    let resolve!: () => void;
    const deferred = () =>
      new Promise<void>((done) => {
        resolve = done;
      });
    mocks.replace.mockReset().mockImplementation(async () => {
      if (stage === "replace") await deferred();
      return [];
    });
    mocks.sync.mockReset().mockImplementation(async () => {
      if (stage === "sync") await deferred();
    });
    mocks.error.mockReset();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.styleHotkeysDialogOpen = true;
      draft.settings.hotkeysStatus = "success";
      draft.tones.status = "success";
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(StyleHotkeysDialog),
          ),
        ),
      );
      const save = requireElement(
        [...document.querySelectorAll("button")].find(
          (element) => element.textContent?.trim() === "Save",
        ),
        "Save",
      );
      await act(async () => save.click());
      expect(resolve).toBeDefined();
      act(() =>
        produceAppState((draft) => {
          draft.settings.styleHotkeysDialogOpen = false;
        }),
      );
      act(() =>
        produceAppState((draft) => {
          draft.settings.styleHotkeysDialogOpen = true;
        }),
      );
      await act(async () => resolve());
      expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
      expect(mocks.sync).toHaveBeenCalledTimes(1);
      expect(mocks.error).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  },
);

it("does not apply an earlier conflict reload to a reopened editor", async () => {
  let finish!: (value: boolean) => void;
  mocks.replace
    .mockReset()
    .mockRejectedValue(new Error("STYLE_HOTKEYS_CHANGED"));
  mocks.load.mockReset().mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
  );
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.styleHotkeysDialogOpen = true;
    draft.settings.hotkeysStatus = "success";
    draft.tones.status = "success";
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(StyleHotkeysDialog),
        ),
      ),
    );
    const save = requireElement(
      [...document.querySelectorAll("button")].find(
        (element) => element.textContent?.trim() === "Save",
      ),
      "Save",
    );
    await act(async () => save.click());
    expect(mocks.load).toHaveBeenCalledTimes(1);
    act(() =>
      produceAppState((draft) => {
        draft.settings.styleHotkeysDialogOpen = false;
      }),
    );
    act(() =>
      produceAppState((draft) => {
        draft.settings.styleHotkeysDialogOpen = true;
      }),
    );
    await act(async () => finish(true));
    expect(getAppState().settings.styleHotkeysDialogOpen).toBe(true);
    expect(document.body.textContent).not.toContain(
      "Your style shortcuts changed in another window",
    );
    expect(mocks.error).toHaveBeenCalledWith(
      "Your style shortcuts changed in another window. Review them and save again.",
    );
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
