// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  beginNativeRecording,
  resetNativeRecordingSession,
} from "../../utils/native-recording-session";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import {
  ACCOUNT_CREATED_AT_STORAGE_KEY,
  LOCAL_STATE_STORAGE_KEY,
  ONBOARDED_AT_STORAGE_KEY,
} from "../../utils/local-storage.utils";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY } from "../../utils/local-data-write-gate";
import { ClearLocalDataDialog } from "./ClearLocalDataDialog";

ensureUiHarness();

// `setAppState(..., true)` wants a whole AppState; the store's draft helper is
// how the app itself opens a dialog, so the test opens it the same way.
const openDialog = () => {
  produceAppState((draft) => {
    draft.settings.clearLocalDataDialogOpen = true;
  });
};

describe("ClearLocalDataDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(ClearLocalDataDialog),
        ),
      );
    });
  };

  /**
   * The phrase gate lives on the typed value, so the confirm button has to stay
   * disabled until the field matches. Reaching the input through the label is
   * the same path a person takes.
   */
  const typeConfirmation = (value: string) => {
    // MUI dialogs render through a portal on the document body, not in the
    // container the root was attached to.
    const input = document.querySelector<HTMLInputElement>("input");
    if (!input) {
      throw new Error("No confirmation input rendered");
    }
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set;

    act(() => {
      setter?.call(input, value);
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };

  const confirmButton = () =>
    [...document.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Clear local data",
    );

  /** Open a native recording so the teardown below has a stream to stop. */
  const startLiveRecording = async (): Promise<void> => {
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "recording_generation") return Promise.resolve(1);
      if (command === "start_recording") {
        return Promise.resolve({ sampleRate: 16_000 });
      }
      return Promise.resolve(new ArrayBuffer(4));
    });
    await beginNativeRecording(null);
    mocks.invoke.mockImplementation((command: string) =>
      Promise.resolve(
        command === "start_recording"
          ? { sampleRate: 16_000 }
          : new ArrayBuffer(4),
      ),
    );
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    window.localStorage.clear();
    resetNativeRecordingSession();
    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValue(undefined);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    // jsdom cannot navigate, so the reload the dialog performs after a wipe is
    // observed instead of executed.
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload: vi.fn() },
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("emits the shared compact container rule, not a literal per dialog", () => {
    openDialog();
    render();

    // The threshold lives in `styles/viewport.ts` and is used as a computed
    // style key, so a typo there would silently drop the rule instead of
    // failing to compile. Read the generated sheet the way the browser does.
    const generatedStyles = Array.from(
      document.querySelectorAll("style[data-emotion]"),
      (style) => style.textContent ?? "",
    )
      .join("\n")
      .replace(/\s+/g, "");

    expect(generatedStyles).toContain("@container(max-width:220px)");
  });

  it("starts only one wipe for two activations before rendering busy state", async () => {
    let reject!: (error: Error) => void;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
      confirmButton()?.click();
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === "Cancel")
        ?.click();
    });
    expect(getAppState().settings.clearLocalDataDialogOpen).toBe(true);
    await vi.waitFor(() => {
      expect(
        mocks.invoke.mock.calls.filter(
          ([command]) => command === "stop_key_listener",
        ),
      ).toHaveLength(1);
    });
    await act(async () => {
      reject(new Error("failed"));
    });
    expect(confirmButton()?.hasAttribute("disabled")).toBe(false);
  });

  it("keeps the pending clear action focused and guards repeat activation", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data" ? pending : Promise.resolve(),
    );
    openDialog();
    render();
    typeConfirmation("clear");
    const confirm = confirmButton()!;
    act(() => {
      confirm.focus();
      confirm.click();
    });
    try {
      await vi.waitFor(() =>
        expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data"),
      );
      expect(document.activeElement).toBe(confirm);
      expect(confirm.disabled).toBe(false);
      expect(confirm.getAttribute("aria-disabled")).toBe("true");
      expect(confirm.getAttribute("aria-busy")).toBe("true");
      act(() => {
        confirm.click();
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(
        mocks.invoke.mock.calls.filter(
          ([command]) => command === "clear_local_data",
        ),
      ).toHaveLength(1);
      expect(getAppState().settings.clearLocalDataDialogOpen).toBe(true);
    } finally {
      await act(async () => {
        finish();
        await pending;
      });
    }
  });

  it.each([
    { focused: true, clipped: true },
    { focused: false, clipped: true },
    { focused: true, clipped: false },
  ])(
    "reveals the busy action only if focused and clipped ($focused, $clipped)",
    async ({ focused, clipped }) => {
      let finish!: () => void;
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      mocks.invoke.mockImplementation((command: string) =>
        command === "clear_local_data" ? pending : Promise.resolve(),
      );
      openDialog();
      render();
      typeConfirmation("clear");
      const confirm = confirmButton()!;
      const scroll = vi.fn();
      Object.defineProperty(confirm, "scrollIntoView", {
        configurable: true,
        value: scroll,
      });
      vi.spyOn(confirm, "getBoundingClientRect").mockReturnValue({
        top: clipped ? 5 : 15,
        left: 10,
        right: 30,
        bottom: 30,
      } as DOMRect);
      vi.spyOn(
        confirm.closest('[role="dialog"]')!,
        "getBoundingClientRect",
      ).mockReturnValue({
        top: 10,
        left: 0,
        right: 100,
        bottom: 100,
      } as DOMRect);
      act(() => {
        if (focused) confirm.focus();
        else document.querySelector<HTMLInputElement>("input")?.focus();
        confirm.click();
      });
      try {
        await vi.waitFor(() =>
          expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data"),
        );
        expect(scroll).toHaveBeenCalledTimes(focused && clipped ? 1 : 0);
      } finally {
        await act(async () => {
          finish();
          await pending;
        });
      }
    },
  );

  it("wipes local data even when a subsystem stop fails and keeps recovery pending without exposing native error details", async () => {
    await startLiveRecording();
    window.localStorage.setItem(LOCAL_STATE_STORAGE_KEY, "{}");
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload },
    });
    mocks.invoke.mockImplementation((command: string) =>
      command === "stop_key_listener"
        ? Promise.reject(new Error("private native diagnostic"))
        : Promise.resolve(),
    );
    openDialog();
    render();
    typeConfirmation("clear");
    act(() => confirmButton()?.click());
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Local data was cleared, but mausVoice could not confirm that recording or keyboard monitoring stopped.",
      );
    });
    expect(document.body.textContent).not.toContain(
      "private native diagnostic",
    );
    expect(mocks.invoke).toHaveBeenCalledWith(
      "stop_recording",
      expect.anything(),
    );
    expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data");
    expect(mocks.invoke).not.toHaveBeenCalledWith("complete_local_data_clear");
    expect(window.localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("waits for discard, then completes the clear without retrying a failed capture", async () => {
    await startLiveRecording();
    let confirm!: () => void;
    const discard = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    mocks.invoke.mockImplementation((command: string) => {
      if (command === "stop_recording")
        return Promise.reject(new Error("capture failed"));
      if (command === "discard_recording") return discard;
      return Promise.resolve();
    });
    openDialog();
    render();
    typeConfirmation("clear");
    act(() => confirmButton()?.click());
    try {
      await vi.waitFor(() =>
        expect(mocks.invoke).toHaveBeenCalledWith(
          "discard_recording",
          expect.anything(),
        ),
      );
      expect(mocks.invoke).not.toHaveBeenCalledWith(
        "complete_local_data_clear",
      );
      expect(window.location.reload).not.toHaveBeenCalled();
    } finally {
      await act(() => {
        confirm();
      });
    }
    expect(mocks.invoke).toHaveBeenCalledWith("complete_local_data_clear");
    expect(window.location.reload).toHaveBeenCalledOnce();
  });

  it("asks for the phrase, so a stray click cannot wipe the device", () => {
    openDialog();
    render();

    expect(confirmButton()?.hasAttribute("disabled")).toBe(true);

    typeConfirmation("clear");

    expect(confirmButton()?.hasAttribute("disabled")).toBe(false);
  });

  it("empties localStorage after the Rust wipe and before the reload", async () => {
    window.localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      JSON.stringify({ state: { local: {} } }),
    );
    window.localStorage.setItem(ACCOUNT_CREATED_AT_STORAGE_KEY, "2026-01-01");
    window.localStorage.setItem(ONBOARDED_AT_STORAGE_KEY, "2026-01-02");
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload },
    });

    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data");
    });

    expect(window.localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBeNull();
    expect(
      window.localStorage.getItem(ACCOUNT_CREATED_AT_STORAGE_KEY),
    ).toBeNull();
    expect(window.localStorage.getItem(ONBOARDED_AT_STORAGE_KEY)).toBeNull();
    expect(reload).toHaveBeenCalled();
  });

  it("stops the recorder and the key listener before wiping", async () => {
    await startLiveRecording();
    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data");
    });

    const commands = mocks.invoke.mock.calls.map(([command]) => command);
    // Presence first: `indexOf` returns -1 for a command that never ran, and -1
    // is less than every real index, so an ordering check on its own would pass
    // if the teardown were deleted outright.
    expect(commands).toContain("stop_key_listener");
    expect(commands).toContain("stop_recording");
    expect(commands.indexOf("stop_key_listener")).toBeLessThan(
      commands.indexOf("clear_local_data"),
    );
    expect(commands.indexOf("stop_recording")).toBeLessThan(
      commands.indexOf("clear_local_data"),
    );
  });

  it("reports a partial clear instead of reloading into the data it kept", async () => {
    window.localStorage.setItem(LOCAL_STATE_STORAGE_KEY, "{}");
    const removeItem = window.localStorage.removeItem.bind(window.localStorage);
    const spy = vi
      .spyOn(window.localStorage, "removeItem")
      .mockImplementation((key: string) => {
        if (key === LOCAL_STATE_STORAGE_KEY) {
          throw new Error("storage is read-only");
        }
        removeItem(key);
      });
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload },
    });

    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Unable to clear app-owned browser storage keys",
      );
    });
    // Reloading would restore the state the dialog just promised to remove.
    expect(reload).not.toHaveBeenCalled();
    expect(document.querySelector("input")).not.toBeNull();

    spy.mockRestore();
  });

  it("cannot be dismissed out from under a wipe that is already running", async () => {
    let finishWipe: (() => void) | null = null;
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data"
        ? new Promise<void>((resolve) => {
            finishWipe = resolve;
          })
        : Promise.resolve(),
    );

    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data");
    });

    // Escape is the path the disabled Cancel button cannot cover. MUI listens
    // for it on the modal root, so the event starts inside the dialog and
    // bubbles: a `document`-level dispatch never reaches that handler, and an
    // assertion after one would pass whatever the dialog did.
    act(() => {
      document.querySelector<HTMLElement>('[role="dialog"]')?.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
        }),
      );
    });

    // The flag, not the element: a dismissed dialog is unmounted after its
    // exit transition, so a DOM check here would pass while the dialog was
    // already on its way out.
    expect(getAppState().settings.clearLocalDataDialogOpen).toBe(true);

    await act(async () => {
      finishWipe?.();
    });
  });

  // The browser blocking storage is the failure a person can act on: it is a
  // setting, not a transient error, and the raw cause reads as a stack trace.
  // The dialog keeps its own sentence for it and does not reload.
  it("names the problem when the browser refuses to reach storage", async () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage is blocked by policy");
      },
    });
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload },
    });

    try {
      openDialog();
      render();
      typeConfirmation("clear");
      act(() => {
        confirmButton()?.click();
      });

      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(
          "Browser storage is unavailable",
        );
      });
      expect(reload).not.toHaveBeenCalled();
    } finally {
      if (original) {
        Object.defineProperty(window, "localStorage", original);
      }
    }
  });

  it("brings the error into view without moving focus", async () => {
    const scroll = vi.fn();
    const previous = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scroll,
    });
    try {
      mocks.invoke.mockImplementation((command: string) =>
        command === "stop_key_listener"
          ? Promise.reject(new Error("stop failed"))
          : Promise.resolve(),
      );
      openDialog();
      render();
      typeConfirmation("clear");
      act(() => {
        confirmButton()?.focus();
        confirmButton()?.click();
      });
      await vi.waitFor(() =>
        expect(scroll).toHaveBeenCalledWith({ block: "nearest" }),
      );
      expect(document.activeElement).toBe(confirmButton());
    } finally {
      if (previous) {
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollIntoView",
          previous,
        );
      } else {
        delete (HTMLElement.prototype as { scrollIntoView?: unknown })
          .scrollIntoView;
      }
    }
  });

  it("keeps recovery protected when a subsystem reports a gate error after the wipe", async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === "stop_key_listener"
        ? Promise.reject(new Error("Local data is already being cleared."))
        : Promise.resolve(),
    );
    openDialog();
    render();
    typeConfirmation("clear");
    act(() => confirmButton()?.click());
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Local data was cleared, but mausVoice could not confirm",
      );
    });
    expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data");
    expect(mocks.invoke).not.toHaveBeenCalledWith("complete_local_data_clear");
    expect(
      window.localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
    ).toBe("1");
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(getAppState().settings.clearLocalDataDialogOpen).toBe(true);
  });

  it("translates a coded capture teardown failure", async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data"
        ? Promise.reject(
            "capture-teardown-unconfirmed: Local data was cleared, but the microphone could not be released (warm capture stream). Quit and reopen the app to release it.",
          )
        : Promise.resolve(),
    );

    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Local data was cleared, but mausVoice could not release the microphone. Quit and reopen mausVoice to release it.",
      );
    });
    expect(document.body.textContent).not.toContain(
      "capture-teardown-unconfirmed",
    );
    expect(mocks.invoke).not.toHaveBeenCalledWith("complete_local_data_clear");
    expect(window.location.reload).not.toHaveBeenCalled();
  });

  it("shows an uncoded native message unchanged", async () => {
    const nativeMessage =
      "Database cleared, but recording or keyboard monitoring could not be stopped";
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data"
        ? Promise.reject(nativeMessage)
        : Promise.resolve(),
    );

    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(nativeMessage);
    });
  });

  it("releases the browser latch when the native gate refuses a clear", async () => {
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload },
    });
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data"
        ? Promise.reject(new Error("Local data is already being cleared."))
        : Promise.resolve(),
    );

    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data");
    });
    await vi.waitFor(() => {
      expect(
        window.localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
      ).toBeNull();
    });
    // This attempt was refused before the native clear began, so release its
    // own latch and permit a retry. A marker that predated this attempt is
    // covered separately below and must remain in place.
    expect(reload).not.toHaveBeenCalled();
    expect(document.querySelector("input")).not.toBeNull();
    expect(getAppState().settings.clearLocalDataDialogOpen).toBe(true);
  });

  it("keeps a marker another clear wrote when the native gate refuses", async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data"
        ? Promise.reject(new Error("Local data is already being cleared."))
        : Promise.resolve(),
    );

    openDialog();
    render();
    typeConfirmation("clear");
    window.localStorage.setItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, "1");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("clear_local_data");
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Local data is already being cleared.",
      );
    });
    expect(
      window.localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
    ).toBe("1");
  });

  it("reports a native string rejection without discarding its recovery instructions", async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data"
        ? Promise.reject("The native clear could not stop the running pill.")
        : Promise.resolve(),
    );
    openDialog();
    render();
    typeConfirmation("clear");

    await act(async () => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "The native clear could not stop the running pill.",
      );
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("complete_local_data_clear");
    expect(
      window.localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
    ).toBe("1");
  });

  it("uses a useful fallback for an empty native rejection", async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data" ? Promise.reject("  ") : Promise.resolve(),
    );
    openDialog();
    render();
    typeConfirmation("clear");

    await act(async () => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Failed to clear local data.",
      );
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("complete_local_data_clear");
    expect(
      window.localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
    ).toBe("1");
  });

  it("keeps the dialog open and reports the failure when the wipe fails", async () => {
    mocks.invoke.mockImplementation((command: string) =>
      command === "clear_local_data"
        ? Promise.reject(new Error("database is locked"))
        : Promise.resolve(),
    );

    openDialog();
    render();
    typeConfirmation("clear");
    act(() => {
      confirmButton()?.click();
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("database is locked");
    });
    // Still mounted: the failure keeps the dialog and its confirmation field on
    // screen so the person can retry.
    expect(document.querySelector("input")).not.toBeNull();
  });
});
