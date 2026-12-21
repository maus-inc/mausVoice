// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { setAppState } from "../../store";
import { theme } from "../../theme";
import { ManualAddStyle } from "./ManualAddStyle";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
ensureUiHarness();

it("shows the managed and last-selected explanations within their menu items", async () => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.toneById = {
    default: {
      id: "default",
      name: "Only style",
      promptTemplate: "Example",
      isGlobal: true,
      isSystem: false,
      createdAt: 0,
      sortOrder: 0,
    },
  };
  setAppState(state, true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ThemeProvider theme={theme}>
          <IntlProvider locale="en">
            <ManualAddStyle />
          </IntlProvider>
        </ThemeProvider>,
      ),
    );
    const trigger = host.querySelector("button")!;
    await act(async () => {
      trigger.focus();
      trigger.click();
    });
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.getAttribute("aria-labelledby")).toBe(trigger.id);
    expect(trigger.id).not.toBe("");
    const popover = menu.closest<HTMLElement>(".MuiPopover-root")!;
    expect(getComputedStyle(popover).containerType).toBe("size");
    const rules = [...document.styleSheets].flatMap((sheet) => [
      ...sheet.cssRules,
    ]);
    expect(
      rules.some(
        (rule) =>
          rule.cssText.includes("max-width:320px") &&
          rule.cssText.includes("max-height:320px"),
      ),
    ).toBe(true);
    const row = [
      ...document.querySelectorAll('[role="menuitemcheckbox"]'),
    ].find((e) => e.textContent?.includes("Only style"))!;
    expect(row.textContent).toContain(
      "This style is managed by your organization.",
    );
    expect(row.textContent).toContain("At least one style must be selected.");
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(row.querySelector("button")).toBeNull();
    expect(row.querySelector('[role="button"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    setAppState(structuredClone(INITIAL_APP_STATE), true);
  }
});
