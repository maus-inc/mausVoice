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
    expect(trigger.getAttribute("aria-controls")).toBeNull();
    openMenu();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(trigger.id).not.toBe("");
    expect(menu.getAttribute("aria-labelledby")).toBe(trigger.id);
    expect(menu.id).not.toBe("");
    expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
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

  it("moves focus between radio items and returns it to the trigger on Escape", async () => {
    mounted = renderToggle();
    const trigger = mounted.container.querySelector("button")!;
    act(() => trigger.focus());
    openMenu();
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const items = [
      ...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ];
    const focused = document.activeElement;
    expect(items).toContain(focused);
    const index = items.indexOf(focused as HTMLElement);
    act(() => {
      focused!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(items[(index + 1) % items.length]);
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await vi.waitFor(() =>
      expect(trigger.getAttribute("aria-expanded")).toBe("false"),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(trigger.getAttribute("aria-controls")).toBeNull();
    expect(changeSpy).not.toHaveBeenCalled();
  });

  it("crossfades a detail-one activation", () => {
    mounted = renderToggle();
    openMenu();

    clickMenuItem("Dark", 1);

    expect(changeSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy.mock.calls[0][1]).toEqual({ animate: true });
  });

  it("snaps a detail-zero activation and restores focus after selecting a scheme", async () => {
    mounted = renderToggle();
    const trigger = mounted.container.querySelector("button")!;
    act(() => trigger.focus());
    openMenu();

    // This jsdom test supplies the detail-zero click a browser normally
    // synthesizes for Enter/Space. It verifies the handler mapping, not native
    // key synthesis; the separate Chromium fixture covers simulated keyboard
    // navigation/selection, not the packaged WebView.
    clickMenuItem("Dark", 0);

    expect(changeSpy).toHaveBeenCalledTimes(1);
    expect(changeSpy.mock.calls[0][1]).toEqual({ animate: false });
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    openMenu();
    const dark = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].find((item) => item.textContent?.includes("Dark"));
    expect(dark?.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(dark);
  });
});
