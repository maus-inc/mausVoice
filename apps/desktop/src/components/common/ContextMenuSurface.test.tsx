// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { ContextMenu } from "./ContextMenuSurface";
import { CHROME_MENU_RADIUS } from "./chromeMenu";
import { LAYERS } from "../../styles/layers";
import { theme } from "../../theme";

import { emittedBorderRadius } from "../../../test/helpers/css-cascade";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlMockModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlMockModule(importOriginal);
});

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
    expect(menu.getAttribute("aria-label")).toBe("Context menu");
    expect(document.activeElement).toBe(menu);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    // This menu keeps DOM focus on the container and moves its active
    // descendant with arrows. Its rows must not also enter the page Tab order.
    for (const item of menu.querySelectorAll('[role="menuitem"]')) {
      expect(item.getAttribute("tabindex")).toBe("-1");
    }
  } finally {
    act(() => root.unmount());
    focus.mockRestore();
    host.remove();
  }
});

it("allows contextual surfaces to provide a localized menu name", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <ContextMenu
          ariaLabel="Localized message actions"
          items={[{ label: "Copy", onClick: vi.fn() }]}
        />,
      ),
    );
    expect(
      document
        .querySelector<HTMLElement>('[role="menu"]')
        ?.getAttribute("aria-label"),
    ).toBe("Localized message actions");
  } finally {
    act(() => root.unmount());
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
    expect(rows.map((row) => row.getAttribute("tabindex"))).toEqual([
      "-1",
      "-1",
    ]);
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
  // 21px paper around 14px rows. Both now share the 12px menu rung.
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
    const radius = emittedBorderRadius(menu);
    expect(radius).toBe("12px");
    expect(radius).toBe(CHROME_MENU_RADIUS);
    const row = menu.querySelector<HTMLElement>('[role="menuitem"]')!;
    expect(emittedBorderRadius(row)).toBe("12px");
    // The radius is asserted as a literal above on purpose: comparing the
    // paper only to `CHROME_MENU_RADIUS` passes when the constant itself moves
    // to 21px, because both sides move together. 12px is the rung.
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("stacks the rendered menu in the popover band, above modals and below toasts", () => {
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
    // Read the band from the rendered menu: asserting the token against itself
    // would still pass if the component stopped using it.
    expect(getComputedStyle(menu).zIndex).toBe(String(LAYERS.popover));
    expect(LAYERS.popover).toBeGreaterThan(theme.zIndex.modal);
    expect(LAYERS.popover).toBeLessThan(theme.zIndex.snackbar);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
