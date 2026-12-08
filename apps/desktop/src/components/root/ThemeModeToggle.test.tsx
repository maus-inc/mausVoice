// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { mountWithTheme } from "../../../test/helpers/render";
import { emittedBorderRadius } from "../../../test/helpers/css-cascade";
import { changeThemeScheme } from "../../utils/theme-transition.utils";
import { ThemeModeToggle } from "./ThemeModeToggle";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

vi.mock("../../utils/theme-transition.utils", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/theme-transition.utils")
  >()),
  changeThemeScheme: vi.fn((apply: () => void) => apply()),
}));

ensureUiHarness();

const changeSpy = vi.mocked(changeThemeScheme);

const renderToggle = () => {
  const { container, unmount } = mountWithTheme(createElement(ThemeModeToggle));
  return { container, unmount };
};

const clickMenuItem = (label: string, detail: number) => {
  const item = Array.from(
    document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
  ).find((element) => element.textContent?.includes(label));
  if (!item) throw new Error(`menu item "${label}" not rendered`);
  act(() => {
    item.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail }),
    );
  });
};

describe("theme mode toggle", () => {
  let mounted: ReturnType<typeof renderToggle> | undefined;

  beforeEach(() => {
    changeSpy.mockClear();
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = undefined;
  });

  const openMenu = () => {
    const trigger = mounted!.container.querySelector("button");
    if (!trigger) throw new Error("theme toggle not rendered");
    act(() => {
      trigger.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
      );
    });
  };

  it("names the menu trigger and uses the menu radius for its paper and rows", () => {
    mounted = renderToggle();
    const trigger = mounted.container.querySelector("button")!;
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    openMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const paper = menu.closest<HTMLElement>(".MuiPaper-root")!;
    expect(emittedBorderRadius(paper)).toBe("12px");
    const items = [
      ...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ];
    expect(items).toHaveLength(3);
    expect(
      items.filter((item) => item.getAttribute("aria-checked") === "true"),
    ).toHaveLength(1);
    for (const item of items) expect(emittedBorderRadius(item)).toBe("12px");
  });

  it("crossfades a pointer-chosen scheme", () => {
    mounted = renderToggle();
    openMenu();

    clickMenuItem("Dark", 1);

    expect(changeSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy.mock.calls[0][1]).toEqual({ animate: true });
  });

  it("snaps a keyboard-activated scheme, since keyboard actions never animate", () => {
    mounted = renderToggle();
    openMenu();

    // Enter or Space on a MenuItem fires click with detail 0.
    clickMenuItem("Dark", 0);

    expect(changeSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy.mock.calls[0][1]).toEqual({ animate: false });
    openMenu();
    const dark = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].find((item) => item.textContent?.includes("Dark"));
    expect(dark?.getAttribute("aria-checked")).toBe("true");
  });
});
