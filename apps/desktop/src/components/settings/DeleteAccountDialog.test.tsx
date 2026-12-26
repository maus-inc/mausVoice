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
  deleteMyAccount: vi.fn(),
  signOut: vi.fn(),
  showSnackbar: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));

vi.mock("../../repos", () => ({
  getAuthRepo: () => ({
    deleteMyAccount: () => mocks.deleteMyAccount(),
    signOut: () => mocks.signOut(),
  }),
}));

vi.mock("../../actions/app.actions", () => ({
  showSnackbar: (...args: unknown[]) => mocks.showSnackbar(...args),
}));

vi.mock("../../actions/voice-activation.actions", () => ({
  stopVoiceActivation: vi.fn(() => Promise.resolve()),
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { IntlProvider } from "react-intl";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { requireElement } from "../../../test/helpers/dom";
import en from "../../i18n/locales/en.json";
import { DeleteAccountDialog } from "./DeleteAccountDialog";

ensureUiHarness();

const EMAIL = "morgan@example.com";
const CONFIRMATION_PHRASE = "delete";
const DELETION_FAILED =
  "An error occurred while attempting to delete your account. Please try again later.";
const DELETED_BUT_LEFT_BEHIND =
  "Deletion was not confirmed. Some local data may already have been removed. Local cleanup is incomplete.";

const snackbarMessages = () =>
  mocks.showSnackbar.mock.calls.map(([message]) => String(message));

const inlineError = () => document.querySelector('[role="alert"]')?.textContent;

/**
 * Deleting the account is two promises: the profile goes, and this device stops
 * holding what it kept for it. The dialog is where they meet, so these cover the
 * seam and the reporting around it — a wipe that cannot finish must not be told
 * as a deletion that failed, and the profile photo must not outlive the profile
 * it belongs to. What the dialog must not do is promise effects this build
 * cannot deliver: the toast names what was deleted from this device, because
 * there is no server-side account left for it to have deleted.
 */
describe("DeleteAccountDialog", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = () => {
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(DeleteAccountDialog),
        ),
      );
    });
  };

  const typeConfirmation = (value: string) => {
    // The dialog renders through a portal, so its fields are on the document
    // rather than inside the test's own container.
    const input = requireElement(
      document.querySelector("input"),
      "the confirmation field",
    );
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
      (button) => button.textContent?.trim() === "Delete account",
    );

  const submit = async () => {
    typeConfirmation(CONFIRMATION_PHRASE);
    await act(async () => {
      confirmButton()?.click();
    });
  };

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
    // The explicit `undefined` is the argument these mocks' types ask for:
    // `mockResolvedValue()` does not compile against them ("Expected 1
    // arguments, but got 0"), so dropping it is a type error rather than a
    // tidy-up.
    mocks.invoke.mockResolvedValue(undefined);
    mocks.deleteMyAccount.mockReset();
    mocks.deleteMyAccount.mockResolvedValue(undefined);
    mocks.signOut.mockReset();
    mocks.signOut.mockResolvedValue(undefined);
    mocks.showSnackbar.mockReset();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.deleteAccountDialog = true;
      draft.auth = { uid: "user-1", email: EMAIL } as typeof draft.auth;
      draft.local.profileImageByUserId = {
        "user-1": "data:image/png;base64,AAAA",
      };
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("keeps the pending deletion action focused while blocking duplicates and dismissal", async () => {
    let reject!: (error: Error) => void;
    mocks.deleteMyAccount.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    render();
    typeConfirmation(CONFIRMATION_PHRASE);
    const button = requireElement(confirmButton(), "the delete button");
    act(() => {
      button.focus();
      button.click();
    });
    await vi.waitFor(() =>
      expect(mocks.deleteMyAccount).toHaveBeenCalledTimes(1),
    );
    expect(document.activeElement).toBe(button);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-busy")).toBe("true");
    act(() => {
      button.click();
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(mocks.deleteMyAccount).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.deleteAccountDialog).toBe(true);
    await act(async () => reject(new Error("synthetic deletion failure")));
    expect(button.getAttribute("aria-disabled")).toBeNull();
    expect(button.disabled).toBe(false);
  });

  it("reports an old failure globally rather than in a reopened dialog", async () => {
    let reject!: (error: Error) => void;
    mocks.deleteMyAccount.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    render();
    typeConfirmation(CONFIRMATION_PHRASE);
    act(() => confirmButton()?.click());
    await vi.waitFor(() =>
      expect(mocks.deleteMyAccount).toHaveBeenCalledTimes(1),
    );
    act(() =>
      produceAppState((draft) => {
        draft.settings.deleteAccountDialog = false;
      }),
    );
    act(() =>
      produceAppState((draft) => {
        draft.settings.deleteAccountDialog = true;
      }),
    );
    await act(async () => reject(new Error("synthetic old failure")));
    expect(inlineError()).toBeUndefined();
    expect(snackbarMessages()).toEqual([DELETION_FAILED]);
    expect(getAppState().settings.deleteAccountDialog).toBe(true);
  });

  it("provides a named keyboard-scrollable region for the consequences and errors", () => {
    render();
    const region = document.querySelector('[role="region"]');
    expect(region?.getAttribute("tabindex")).toBe("0");
    const titleId = region?.getAttribute("aria-labelledby");
    expect(titleId && document.getElementById(titleId)?.textContent).toBe(
      "Delete account",
    );
  });

  it("starts only one deletion for two activations and permits retry after failure", async () => {
    let reject!: (error: Error) => void;
    mocks.deleteMyAccount.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    render();
    typeConfirmation(CONFIRMATION_PHRASE);
    act(() => {
      confirmButton()?.click();
      confirmButton()?.click();
    });
    await vi.waitFor(() =>
      expect(mocks.deleteMyAccount).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      reject(new Error("failed"));
    });
    expect(confirmButton()?.hasAttribute("disabled")).toBe(false);
    await act(async () => {
      confirmButton()?.click();
    });
    expect(mocks.deleteMyAccount).toHaveBeenCalledTimes(2);
  });

  it("removes this device's copy of the profile photo with the account", async () => {
    render();
    await submit();

    expect(mocks.deleteMyAccount).toHaveBeenCalled();
    expect(getAppState().local.profileImageByUserId).toEqual({});
    expect(
      window.localStorage.getItem("mausvoice-local-state") ?? "",
    ).not.toContain("data:image/png");
    expect(snackbarMessages()).toEqual([]);
    expect(getAppState().settings.deleteAccountDialog).toBe(false);
  });

  it("tells the deletion apart from a wipe that could not finish", async () => {
    mocks.invoke.mockImplementation((command: unknown) =>
      command === "clear_local_data"
        ? Promise.reject(new Error("database is locked"))
        : Promise.resolve(),
    );

    render();
    await submit();

    expect(mocks.deleteMyAccount).toHaveBeenCalled();
    expect(inlineError()).toBe(DELETED_BUT_LEFT_BEHIND);
    expect(snackbarMessages()).toEqual([]);
    // The clear gate stays closed and the dialog permits retry before sign-out.
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(getAppState().settings.deleteAccountDialog).toBe(true);
  });

  it("says the deletion failed when the deletion is what failed", async () => {
    mocks.deleteMyAccount.mockRejectedValue(new Error("offline"));

    render();
    await submit();

    expect(inlineError()).toBe(DELETION_FAILED);
    expect(snackbarMessages()).toEqual([]);
    expect(getAppState().settings.deleteAccountDialog).toBe(true);
    expect(getAppState().local.profileImageByUserId).toEqual({
      "user-1": "data:image/png;base64,AAAA",
    });
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    "finishes deletion only on confirmed release after stop fails (released: %s)",
    async (released) => {
      await startLiveRecording();
      mocks.invoke.mockImplementation((command: unknown) => {
        if (command === "stop_recording")
          return Promise.reject(new Error("audio unavailable"));
        if (command === "discard_recording" && !released)
          return Promise.reject(new Error("device held"));
        return Promise.resolve();
      });
      render();
      await submit();
      const commands = mocks.invoke.mock.calls.map(([command]) => command);
      expect(commands).toContain("discard_recording");
      expect(commands).toContain("clear_local_data");
      expect(commands.includes("complete_local_data_clear")).toBe(released);
      expect(getAppState().local.profileImageByUserId).toEqual({});
      expect(inlineError()).toBe(
        released ? undefined : DELETED_BUT_LEFT_BEHIND,
      );
      expect(snackbarMessages()).toEqual([]);
      expect(getAppState().settings.deleteAccountDialog).toBe(!released);
      expect(mocks.deleteMyAccount).toHaveBeenCalledTimes(1);
    },
  );
});
