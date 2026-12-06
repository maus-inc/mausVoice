// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { ContextMenu, buildContextMenuPaperSx } from "./ContextMenuSurface";
import {
  CHROME_MENU_FOCUS_RING,
  CHROME_MENU_RADIUS,
  CHROME_MENU_Z_INDEX,
} from "./chromeMenu";
import { theme } from "../../theme";

/**
 * Reads the `border-radius` emotion emitted for the first of an element's
 * classes that carries one.
 *
 * `el.style` is empty for anything styled through `sx`, so the value has to come
 * from the cascade. Reading it back keeps these tests pointed at what renders.
 */
const emittedRadiusFor = (el: HTMLElement): string | undefined => {
  const classes = [...el.classList];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      const selector = (rule as CSSStyleRule).selectorText ?? "";
      if (!classes.some((c) => selector.includes(`.${c}`))) continue;
      const radius = (rule as CSSStyleRule).style?.borderRadius;
      if (radius) return radius;
    }
  }
  return undefined;
};

ensureUiHarness();

it("focuses the context menu without scrolling its page", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  try {
    act(() =>
      root.render(
        <ContextMenu items={[{ label: "Delete", onClick: vi.fn() }]} />,
      ),
    );
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(document.activeElement).toBe(menu);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  } finally {
    act(() => root.unmount());
    focus.mockRestore();
    host.remove();
  }
});

it("keeps keyboard selection distinct from a stationary pointer and restores pointer selection on movement", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <ContextMenu
          items={[
            { label: "Edit", onClick: vi.fn() },
            { label: "Delete", onClick: vi.fn() },
          ]}
        />,
      ),
    );
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    const rows = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    act(() => {
      rows[1].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
    });
    expect(menu.dataset.keyboardNavigation).toBe("true");
    expect(menu.getAttribute("aria-activedescendant")).toBe(
      "context-menu-item-0",
    );
    act(() =>
      rows[1].dispatchEvent(new MouseEvent("mousemove", { bubbles: true })),
    );
    expect(menu.dataset.keyboardNavigation).toBe("true");
    act(() => {
      const move = new MouseEvent("mousemove", { bubbles: true });
      Object.defineProperty(move, "movementX", { value: 1 });
      rows[1].dispatchEvent(move);
    });
    expect(menu.dataset.keyboardNavigation).toBe("false");
    expect(menu.getAttribute("aria-activedescendant")).toBe(
      "context-menu-item-1",
    );
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("takes its corner from the shared menu radius, not the shape scale", () => {
  // `borderRadius: 1.5` here was multiplied by the shape token and rendered a
  // 21px paper around 14px rows. The paper has to agree with the menu rows.
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <ContextMenu items={[{ label: "Delete", onClick: vi.fn() }]} />,
      ),
    );
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    // The rendered menu, not a separately invoked builder: calling
    // `buildContextMenuPaperSx()` here would still pass if `ContextMenu`
    // stopped applying it, which is the regression worth catching. jsdom routes
    // `sx` through emotion, so the value is read back from the emitted rule
    // rather than from the element's inline style.
    const radius = emittedRadiusFor(menu);
    expect(radius).toBe("12px");
    expect(radius).toBe(CHROME_MENU_RADIUS);
    // The radius is asserted as a literal above on purpose: comparing the
    // paper only to `CHROME_MENU_RADIUS` passes when the constant itself moves
    // to 21px, because both sides move together. 12px is the rung.
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("stacks the menu in the modal band and rings its focus on the paper", () => {
  // The wrapper that positions the menu is a different component from this one
  // and used to repeat the number, so the two could disagree and the paper
  // would paint behind its own anchor. Asserting the built rule against the
  // shared constant is what keeps them together.
  const built = buildContextMenuPaperSx() as unknown as (
    t: typeof theme,
  ) => Record<string, unknown>;
  const paper = built(theme) as {
    zIndex?: unknown;
    "&:focus-visible"?: { outline?: unknown; outlineColor?: unknown };
  };
  expect(paper.zIndex).toBe(CHROME_MENU_Z_INDEX);
  expect(paper["&:focus-visible"]?.outline).toBe(
    `${CHROME_MENU_FOCUS_RING} solid`,
  );
  // A focus ring on a menu paper is an outline rather than a shadow because the
  // paper clips its children; a shadow ring would be cut off by that clip.
  expect(paper["&:focus-visible"]?.outlineColor).toBe("primary.main");
});
