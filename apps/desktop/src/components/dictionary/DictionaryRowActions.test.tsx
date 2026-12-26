// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { theme } from "../../theme";
import { DictionaryRowActions } from "./DictionaryRowActions";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();

it("makes managed status available to keyboard and touch without deleting", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onDelete = vi.fn();
  try {
    act(() =>
      root.render(
        <ThemeProvider theme={theme}>
          <IntlProvider locale="en">
            <DictionaryRowActions
              isGlobal
              termSourceValue="Example"
              onDelete={onDelete}
            />
          </IntlProvider>
        </ThemeProvider>,
      ),
    );
    const button = host.querySelector("button")!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-label")).toBe(
      "This term is managed by your organization.",
    );
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      );
      button.focus();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      button.getAttribute("aria-label"),
    );
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(document.activeElement).toBe(button);
    act(() => button.click());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
      button.getAttribute("aria-label"),
    );
    expect(onDelete).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
