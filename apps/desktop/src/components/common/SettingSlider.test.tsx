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
