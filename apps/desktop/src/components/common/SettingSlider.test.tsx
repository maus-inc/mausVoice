// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";

vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

import { SettingSlider } from "./SettingSlider";

ensureUiHarness();

it("names the slider, describes it, and keeps the bubble off the helper text", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onCommit = vi.fn();
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <SettingSlider
            title="Pill click volume"
            description="Lower the volume of the click the pill makes."
            value={0.35}
            onCommit={onCommit}
          />
        </IntlProvider>,
      ),
    );

    // MUI puts the ARIA surface on the range input inside the thumb, not on the
    // styled root, so the name and the description are read from there.
    const slider = document.querySelector<HTMLInputElement>(
      '.MuiSlider-root input[type="range"]',
    )!;
    expect(slider).not.toBeNull();
    // The name comes from the visible heading, so the two cannot disagree.
    expect(
      document.getElementById(slider.getAttribute("aria-labelledby") ?? "")
        ?.textContent,
    ).toBe("Pill click volume");
    expect(slider.getAttribute("aria-label")).toBeNull();
    expect(slider.getAttribute("aria-valuetext")).toBe("35%");

    // The explanation owns `aria-describedby`, so the control is announced with
    // its reason rather than its name alone.
    const describedBy = slider.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(
      "Lower the volume of the click the pill makes.",
    );

    // The readout is visible whether or not the control is being touched, so
    // the floating duplicate that used to cover the helper text stays off.
    expect(document.querySelector(".MuiSlider-valueLabel")).toBeNull();
    expect(host.textContent).toContain("35%");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the heading and value with keyboard focus only when the setting fits", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <div className="MuiDialogContent-root">
            <SettingSlider
              title="Volume"
              description="A description"
              value={0.35}
              onCommit={() => {}}
            />
          </div>
        </IntlProvider>,
      ),
    );
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    const content = slider.closest<HTMLElement>(".MuiDialogContent-root")!;
    const label = document.getElementById(
      slider.getAttribute("aria-labelledby")!,
    )!;
    const section = label.parentElement!.parentElement!;
    const scroll = vi.fn();
    section.scrollIntoView = scroll;
    const sectionRect = vi
      .spyOn(section, "getBoundingClientRect")
      .mockReturnValue({ height: 140 } as DOMRect);
    vi.spyOn(content, "getBoundingClientRect").mockReturnValue({
      height: 180,
    } as DOMRect);
    const matches = vi.spyOn(slider, "matches").mockReturnValue(true);
    act(() => slider.focus());
    expect(scroll).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
    });

    act(() => slider.blur());
    scroll.mockClear();
    sectionRect.mockReturnValue({ height: 200 } as DOMRect);
    act(() => slider.focus());
    expect(scroll).not.toHaveBeenCalled();

    act(() => slider.blur());
    sectionRect.mockReturnValue({ height: 140 } as DOMRect);
    matches.mockReturnValue(false);
    act(() => slider.focus());
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the compact heading with the focused control without moving after focus changes", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const originalStyle = window.getComputedStyle;
  let frame: FrameRequestCallback | undefined;
  try {
    act(() =>
      root.render(
        <IntlProvider locale="en" messages={en}>
          <div role="dialog">
            <div className="MuiDialogContent-root">
              <SettingSlider
                compactControlFirst
                title="Volume"
                description="Explanation"
                value={0.35}
                onCommit={() => {}}
              />
            </div>
          </div>
        </IntlProvider>,
      ),
    );
    const slider = host.querySelector<HTMLInputElement>('input[type="range"]')!;
    const title = document.getElementById(
      slider.getAttribute("aria-labelledby")!,
    )!;
    const heading = title.parentElement!;
    const section = heading.parentElement!;
    const control = section.children[2] as HTMLElement;
    const content = slider.closest<HTMLElement>(".MuiDialogContent-root")!;
    const paper = slider.closest<HTMLElement>('[role="dialog"]')!;
    const scroll = vi.fn();
    heading.scrollIntoView = scroll;
    const matches = vi.spyOn(slider, "matches").mockReturnValue(true);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        if (element === control) return { order: "1" } as CSSStyleDeclaration;
        if (element === content)
          return { overflowY: "visible" } as CSSStyleDeclaration;
        return originalStyle(element, pseudo);
      },
    );
    vi.spyOn(heading, "getBoundingClientRect").mockReturnValue({
      top: 10,
    } as DOMRect);
    const controlRect = vi
      .spyOn(control, "getBoundingClientRect")
      .mockReturnValue({ bottom: 120 } as DOMRect);
    vi.spyOn(paper, "getBoundingClientRect").mockReturnValue({
      height: 150,
    } as DOMRect);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frame = callback;
      return 1;
    });

    act(() => slider.focus());
    expect(frame).toBeDefined();
    act(() => frame!(0));
    expect(scroll).toHaveBeenCalledWith({ block: "start", inline: "nearest" });
    scroll.mockClear();
    act(() => slider.blur());
    frame = undefined;
    act(() => slider.focus());
    act(() => slider.blur());
    act(() => frame!(0));
    expect(scroll).not.toHaveBeenCalled();
    frame = undefined;
    controlRect.mockReturnValue({ bottom: 200 } as DOMRect);
    act(() => slider.focus());
    act(() => frame!(0));
    expect(scroll).not.toHaveBeenCalled();
    act(() => slider.blur());
    frame = undefined;
    matches.mockReturnValue(false);
    act(() => slider.focus());
    expect(frame).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    act(() => root.unmount());
    host.remove();
  }
});
