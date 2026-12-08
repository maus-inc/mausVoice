// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState, useAppStore } from "../../store";
import { theme } from "../../theme";
import { StylingDialog } from "./StylingDialog";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

it("names a managed style dialog by its title and exposes the status separately", () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.toneById = {
    global: {
      id: "global",
      name: "Managed style",
      promptTemplate: "Example",
      isGlobal: true,
      isSystem: false,
      createdAt: 0,
      sortOrder: 0,
    },
  };
  state.tones.viewingToneId = "global";
  state.tones.viewingToneOpen = true;
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <ThemeProvider theme={theme}>
          <IntlProvider locale="en">
            <StylingDialog />
          </IntlProvider>
        </ThemeProvider>,
      ),
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(
      document.getElementById(dialog.getAttribute("aria-labelledby")!)
        ?.textContent,
    ).toBe("Managed style");
    const status = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="This style is managed by your organization."]',
    )!;
    expect(status.disabled).toBe(false);
    act(() => status.click());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      status.getAttribute("aria-label"),
    );
    act(() => {
      status.focus();
      status.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(useAppStore.getState().tones.viewingToneOpen).toBe(true);
    expect(status).toBe(document.activeElement);
    act(() => {
      status.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(useAppStore.getState().tones.viewingToneOpen).toBe(false);
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
