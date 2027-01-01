// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import { theme } from "../../theme";
import { ChangePasswordDialog } from "./ChangePasswordDialog";

const mocks = vi.hoisted(() => ({ send: vi.fn(), error: vi.fn() }));
vi.mock("../../repos", () => ({
  getAuthRepo: () => ({ sendPasswordResetRequest: mocks.send }),
}));
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
afterEach(() => setAppState(structuredClone(INITIAL_APP_STATE), true));

describe("ChangePasswordDialog", () => {
  it("wraps long addresses without changing the email or dismissal", () => {
    const email =
      "averylongexampleaddressforlayoutverification@example.invalid";
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.changePasswordDialogOpen = true;
      draft.auth = { ...draft.auth, email } as NonNullable<typeof draft.auth>;
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(
              ThemeProvider,
              { theme },
              createElement(ChangePasswordDialog),
            ),
          ),
        ),
      );
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const titleId = dialog.getAttribute("aria-labelledby");
      expect(titleId).toBeTruthy();
      expect(document.getElementById(titleId!)?.textContent).toBe(
        "Change password",
      );
      expect(dialog.textContent).toContain(email);
      expect(
        getComputedStyle(dialog.querySelector(".MuiDialogContent-root")!)
          .overflowWrap,
      ).toBe("anywhere");
      act(() => {
        dialog.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(getAppState().settings.changePasswordDialogOpen).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});

it("keeps the submit control focused while a reset request is pending and allows retry", async () => {
  let reject!: (error: Error) => void;
  mocks.send
    .mockReset()
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValueOnce(undefined);
  mocks.error.mockReset();
  setAppState(structuredClone(INITIAL_APP_STATE), true);
  produceAppState((draft) => {
    draft.settings.changePasswordDialogOpen = true;
    draft.auth = {
      ...draft.auth,
      email: "fixture@example.invalid",
    } as NonNullable<typeof draft.auth>;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(
            ThemeProvider,
            { theme },
            createElement(ChangePasswordDialog),
          ),
        ),
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const submit = [...dialog.querySelectorAll("button")].find(
      (e) => e.textContent?.trim() === "Send reset link",
    )!;
    act(() => {
      submit.focus();
      submit.click();
      submit.click();
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(submit.disabled).toBe(false);
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(submit.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(submit);
    act(() => {
      submit.click();
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(getAppState().settings.changePasswordDialogOpen).toBe(true);
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    await act(async () => reject(new Error("fixture failure")));
    expect(mocks.error).not.toHaveBeenCalled();
    // The user reads a sentence they can act on; the provider text stays in the
    // log for a support bundle.
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not send the password reset email. Try again.",
    );
    expect(dialog.querySelector('[role="alert"]')?.textContent).not.toContain(
      "fixture failure",
    );
    expect(consoleError).toHaveBeenCalledWith(
      "Password reset request failed",
      expect.any(Error),
    );
    consoleError.mockRestore();
    expect(document.activeElement).toBe(submit);
    expect(submit.getAttribute("aria-disabled")).toBeNull();
    await act(async () => submit.click());
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(getAppState().settings.changePasswordDialogOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each(["success", "failure"] as const)(
  "does not change a reopened dialog when an old request ends in %s",
  async (outcome) => {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    mocks.send.mockReset().mockImplementation(
      () =>
        new Promise<void>((done, fail) => {
          resolve = done;
          reject = fail;
        }),
    );
    mocks.error.mockReset();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    produceAppState((draft) => {
      draft.settings.changePasswordDialogOpen = true;
      draft.auth = {
        ...draft.auth,
        email: "fixture@example.invalid",
      } as NonNullable<typeof draft.auth>;
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(
              ThemeProvider,
              { theme },
              createElement(ChangePasswordDialog),
            ),
          ),
        ),
      );
      const submit = [...document.querySelectorAll("button")].find(
        (e) => e.textContent?.trim() === "Send reset link",
      )!;
      act(() => submit.click());
      act(() =>
        produceAppState((draft) => {
          draft.settings.changePasswordDialogOpen = false;
        }),
      );
      act(() =>
        produceAppState((draft) => {
          draft.settings.changePasswordDialogOpen = true;
        }),
      );
      await act(async () => {
        if (outcome === "success") resolve();
        else reject(new Error("old failure"));
      });
      expect(getAppState().settings.changePasswordDialogOpen).toBe(true);
      expect(
        document.querySelector('[role="alert"]')?.textContent ?? "",
      ).not.toContain("old failure");
      if (outcome === "failure")
        expect(mocks.error).toHaveBeenCalledWith(
          "Could not send the password reset email. Try again.",
        );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);
