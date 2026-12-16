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
