// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@mui/material/styles";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { theme } from "../../theme";
import { ToneEditConfirmations } from "./ToneEditConfirmations";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

it.each(["delete", "discard"] as const)(
  "keeps the %s confirmation action focusable while its write is busy",
  async (kind) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onDelete = vi.fn();
    const onDiscard = vi.fn();
    try {
      const show = async (busy: boolean) => {
        await act(async () => {
          root.render(
            <IntlProvider locale="en">
              <ThemeProvider theme={theme}>
                <ToneEditConfirmations
                  deleteOpen={kind === "delete"}
                  discardOpen={kind === "discard"}
                  isBusy={busy}
                  onDelete={onDelete}
                  onDiscard={onDiscard}
                  onCancelDelete={vi.fn()}
                  onCancelDiscard={vi.fn()}
                />
              </ThemeProvider>
            </IntlProvider>,
          );
        });
      };
      await show(false);
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const action = [...dialog.querySelectorAll("button")].find(
        (button) =>
          button.textContent === (kind === "delete" ? "Delete" : "Discard"),
      )!;
      act(() => action.focus());
      await show(true);
      expect(document.activeElement).toBe(action);
      expect(action.disabled).toBe(false);
      expect(action.getAttribute("aria-disabled")).toBe("true");
      act(() => action.click());
      expect(onDelete).not.toHaveBeenCalled();
      expect(onDiscard).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);

it.each(["delete", "discard"] as const)(
  "does not confirm when Cancel is activated in the %s confirmation",
  async (kind) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onDelete = vi.fn();
    const onDiscard = vi.fn();
    const onCancelDelete = vi.fn();
    const onCancelDiscard = vi.fn();
    try {
      await act(async () => {
        root.render(
          <IntlProvider locale="en">
            <ThemeProvider theme={theme}>
              <ToneEditConfirmations
                deleteOpen={kind === "delete"}
                discardOpen={kind === "discard"}
                isBusy={false}
                onDelete={onDelete}
                onDiscard={onDiscard}
                onCancelDelete={onCancelDelete}
                onCancelDiscard={onCancelDiscard}
              />
            </ThemeProvider>
          </IntlProvider>,
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
      const cancel = [...dialog.querySelectorAll("button")].find(
        (button) => button.textContent === "Cancel",
      )!;
      if (kind === "discard") {
        const explanation =
          dialog.querySelector<HTMLElement>('[role="region"]')!;
        expect(document.activeElement).toBe(explanation);
        expect(explanation.textContent).toContain("unsaved changes");
      } else {
        expect(document.activeElement).toBe(cancel);
      }
      // JSDOM does not dispatch the browser's synthesized click on Enter.
      await act(async () => cancel.click());
      expect(
        kind === "delete" ? onCancelDelete : onCancelDiscard,
      ).toHaveBeenCalledOnce();
      expect(onDelete).not.toHaveBeenCalled();
      expect(onDiscard).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  },
);
