// @vitest-environment jsdom
import { Switch } from "@mui/material";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import { ListTile } from "./ListTile";

ensureUiHarness();

it("does not make a switch-only row into a second interactive control", () => {
  const element = document.createElement("div");
  element.innerHTML = renderToStaticMarkup(
    <MemoryRouter>
      <ListTile
        title="Startup"
        trailing={<Switch slotProps={{ input: { "aria-label": "Startup" } }} />}
      />
    </MemoryRouter>,
  );
  const input = element.querySelector("input");
  expect(input).not.toBeNull();
  expect(input?.closest('[role="button"]')).toBeNull();
  expect(element.querySelector(".MuiListItemButton-root")).toBeNull();
  // No hidden hover-affordance button may linger in the DOM either.
  expect(element.querySelectorAll('[role="button"]').length).toBe(0);
});
it("keeps navigation rows actionable", () => {
  const element = document.createElement("div");
  element.innerHTML = renderToStaticMarkup(
    <MemoryRouter>
      <ListTile title="Settings" onClick={() => undefined} />
    </MemoryRouter>,
  );
  expect(element.querySelector('[role="button"]')).not.toBeNull();
});

it("forwards hover-intent handlers to the row shell", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const enter = vi.fn();
  const leave = vi.fn();
  const Pointer =
    typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  try {
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ListTile, {
            title: "Settings",
            onClick: () => undefined,
            shellHandlers: { onPointerEnter: enter, onPointerLeave: leave },
          }),
        ),
      ),
    );
    const row = container.firstElementChild as HTMLElement;
    act(() => {
      row.dispatchEvent(new Pointer("pointerover", { bubbles: true }));
    });
    expect(enter).toHaveBeenCalledTimes(1);
    act(() => {
      row.dispatchEvent(new Pointer("pointerout", { bubbles: true }));
    });
    expect(leave).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("keeps row hover and focus affordances while forwarding intent handlers", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onPointerEnter = vi.fn();
  const onPointerLeave = vi.fn();
  const onFocus = vi.fn();
  const onBlur = vi.fn();
  const Pointer =
    typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  try {
    act(() =>
      root.render(
        <MemoryRouter>
          <ListTile
            title="Settings"
            onClick={() => undefined}
            trailing={<span>Idle</span>}
            trailingHover={<span>Hover</span>}
            shellHandlers={{ onPointerEnter, onPointerLeave, onFocus, onBlur }}
          />
        </MemoryRouter>,
      ),
    );
    const shell = container.firstElementChild as HTMLElement;
    const row = container.querySelector<HTMLElement>('[role="button"]')!;
    const hover = [...container.querySelectorAll("span")].find(
      (e) => e.textContent === "Hover",
    )!;
    const wrapper = hover.closest(".MuiIconButton-root") as HTMLElement;
    expect(getComputedStyle(wrapper).display).toBe("none");
    act(() => {
      shell.dispatchEvent(new Pointer("pointerover", { bubbles: true }));
      shell.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(onPointerEnter).toHaveBeenCalledTimes(1);
    expect(getComputedStyle(wrapper).display).not.toBe("none");
    act(() => {
      shell.dispatchEvent(new Pointer("pointerout", { bubbles: true }));
      shell.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(onPointerLeave).toHaveBeenCalledTimes(1);
    expect(getComputedStyle(wrapper).display).toBe("none");
    act(() => row.focus());
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(getComputedStyle(wrapper).display).not.toBe("none");
    act(() => row.blur());
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(getComputedStyle(wrapper).display).toBe("none");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});
