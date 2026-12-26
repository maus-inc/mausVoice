// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { interactionFeedback } from "../../../test/helpers/interaction-feedback";
import en from "../../i18n/locales/en.json";
import { ToolParamsTooltip } from "./ToolParamsTooltip";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

ensureUiHarness();
afterEach(() => vi.useRealTimers());

it("opens parameters for keyboard and touch, and Escape restores focus", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ToolParamsTooltip
            params={{ reason: "Already visible", path: "/notes.txt" }}
          />
        </IntlProvider>,
      ),
    );
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Tool parameters");
    expect(button.tabIndex).toBe(0);
    expect(getComputedStyle(button).minWidth).toBe("30px");
    expect(getComputedStyle(button).minHeight).toBe("30px");
    expect(interactionFeedback(button, ":hover")?.backgroundColor).toBeTruthy();
    expect(
      interactionFeedback(button, ":active")?.backgroundColor,
    ).toBeTruthy();
    expect(interactionFeedback(button, ":active")?.transform).toBe(
      "scale(0.94)",
    );
    act(() => button.focus());
    act(() => button.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("/notes.txt");
    expect(dialog.textContent).toContain("Tool parameters");
    expect(dialog.textContent).not.toContain("Already visible");
    expect(dialog.getAttribute("aria-labelledby")).toBe(`${dialog.id}-title`);
    expect(document.getElementById(`${dialog.id}-title`)?.tagName).toBe("H2");
    expect(button.getAttribute("aria-controls")).toBe(dialog.id);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(dialog);
    const close = dialog.querySelector<HTMLButtonElement>(
      'button[aria-label="Close"]',
    )!;
    act(() => close.click());
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
    act(() => button.click());
    act(() =>
      document
        .querySelector('[role="dialog"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
    );
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("closes if the parameters disappear and does not reopen when they return", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (params: Record<string, unknown>) =>
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ToolParamsTooltip params={params} />
        </IntlProvider>,
      ),
    );
  try {
    render({ path: "/notes.txt" });
    act(() => host.querySelector("button")!.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    render({ reason: "Already visible" });
    expect(host.querySelector("button")).toBeNull();
    render({ path: "/other.txt" });
    expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("does not render a trigger when only the separately displayed reason is present", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <ToolParamsTooltip params={{ reason: "Already visible" }} />
        </IntlProvider>,
      ),
    );
    expect(host.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
