// @vitest-environment jsdom
import { act, createElement } from "react";
import { IntlProvider } from "react-intl";
import { describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { mountWithTheme } from "../../../test/helpers/render";
import fr from "../../i18n/locales/fr.json";
import { ThemeModeToggle } from "./ThemeModeToggle";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
ensureUiHarness();

describe("theme menu localization", () => {
  it("uses the same localized choice in the trigger tooltip and menu", () => {
    const { container, unmount } = mountWithTheme(
      createElement(
        IntlProvider,
        { locale: "fr", messages: fr },
        createElement(ThemeModeToggle),
      ),
    );
    try {
      const trigger = container.querySelector("button")!;
      act(() => trigger.click());
      const selected = document.querySelector<HTMLElement>(
        '[role="menuitemradio"][aria-checked="true"]',
      )!;
      expect(trigger.title).toBe(`Thème : ${selected.textContent}`);
      const dark = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
      ].find((item) => item.textContent === fr.dark)!;
      act(() => dark.click());
      expect(trigger.title).toBe(`Thème : ${fr.dark}`);
    } finally {
      unmount();
    }
  });
});
