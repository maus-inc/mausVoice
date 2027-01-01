// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../../utils/feature.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/feature.utils")>()),
  shouldShowFeatureReleaseDialog: () => true,
}));
vi.mock("../../actions/app.actions", () => ({ showConfetti: vi.fn() }));
vi.mock("../settings/HotkeySetting", () => ({ HotkeySetting: () => null }));
vi.mock("../settings/AIAgentModeConfiguration", () => ({
  AIAgentModeConfiguration: () => null,
}));

import { FeatureReleaseDialog } from "./FeatureReleaseDialog";
ensureUiHarness();

describe("FeatureReleaseDialog", () => {
  it("names the feature introduction across its pages", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(FeatureReleaseDialog),
          ),
        ),
      );
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog?.getAttribute("aria-label")).toBe(
        "A more powerful mausVoice",
      );
      const next = [...document.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Next"),
      );
      if (!next) throw new Error("Missing Next button");
      act(() => next.click());
      expect(dialog?.getAttribute("aria-label")).toBe(
        "A more powerful mausVoice",
      );
      // The dialog carries no title element, so each page title is the
      // outermost heading and the settings sections under it are h3.
      const pageTitle = dialog?.querySelector("h2");
      expect(pageTitle?.textContent).toBe("Set Your Shortcut");
      expect(dialog?.querySelector("h1")).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
  it("keeps the practice field visibly named after text is entered", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          createElement(
            IntlProvider,
            { locale: "en", messages: en },
            createElement(FeatureReleaseDialog),
          ),
        ),
      );
      for (
        let i = 0;
        i < 3 && !document.querySelector("textarea:not([aria-hidden])");
        i++
      ) {
        const next = [...document.querySelectorAll("button")].find(
          (button) => button.textContent?.trim() === "Next",
        );
        expect(next).toBeDefined();
        act(() => next!.click());
      }
      const field = document.querySelector<HTMLTextAreaElement>(
        "textarea:not([aria-hidden])",
      )!;
      expect(field).toBeTruthy();
      const label = document.getElementById(
        field.getAttribute("aria-labelledby") ?? "",
      );
      expect(label?.textContent).toBe("Test out Agent Mode right now");
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      act(() => {
        setter.call(field, "Synthetic practice text");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(field.value).toBe("Synthetic practice text");
      expect(label?.textContent).toBe("Test out Agent Mode right now");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

it("makes the long introduction keyboard-scrollable without changing the page actions", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: en },
          createElement(FeatureReleaseDialog),
        ),
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const region = dialog.querySelector<HTMLElement>('[role="region"]');
    expect(region?.tabIndex).toBe(0);
    expect(region?.getAttribute("aria-label")).toBe(
      "A more powerful mausVoice",
    );
    expect(region?.textContent).toContain("Turn on Review before insert");
    const next = Array.from(dialog.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Next",
    );
    expect(next).toBeDefined();
    act(() => next!.click());
    expect(dialog.querySelector('[role="region"]')).toBe(region);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
