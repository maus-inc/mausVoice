// @vitest-environment jsdom
import { ThemeProvider } from "@mui/material";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";
import en from "../../i18n/locales/en.json";
import { theme } from "../../theme";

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

it("keeps the visible readout on a newer queued value while an older save settles", async () => {
  let finishFirst!: () => void;
  let finishSecond!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  const secondGate = new Promise<void>((resolve) => {
    finishSecond = resolve;
  });
  const committed: number[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const Harness = () => {
    const [saved, setSaved] = useState(0.35);
    const onCommit = async (value: number) => {
      committed.push(value);
      if (committed.length === 1) await firstGate;
      if (committed.length === 2) await secondGate;
      setSaved(value);
    };
    return (
      <IntlProvider locale="en" messages={en}>
        <ThemeProvider theme={theme}>
          <SettingSlider
            title="Volume"
            description="A description"
            value={saved}
            onCommit={onCommit}
          />
        </ThemeProvider>
      </IntlProvider>
    );
  };
  const slider = () =>
    host.querySelector<HTMLInputElement>('input[type="range"]')!;
  const pressRight = () =>
    act(() => {
      slider().focus();
      slider().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });

  try {
    act(() => root.render(<Harness />));
    pressRight();
    pressRight();
    expect(committed).toHaveLength(1);
    expect(committed[0]).toBeCloseTo(0.4);
    expect(host.textContent).toContain("45%");

    await act(async () => {
      finishFirst();
      await firstGate;
      await vi.waitFor(() => expect(committed).toHaveLength(2));
      expect(committed[0]).toBeCloseTo(0.4);
      expect(committed[1]).toBeCloseTo(0.45);
    });

    // The parent has now published the first commit (40%), while the later
    // queued commit (45%) remains pending. A readout-copy effect would regress
    // to 40% here even though the thumb still shows 45%.
    expect(Number(slider().value)).toBeCloseTo(0.45);
    expect(host.textContent).toContain("45%");
    expect(host.textContent).not.toContain("40%");

    await act(async () => {
      finishSecond();
      await secondGate;
    });
    expect(Number(slider().value)).toBeCloseTo(0.45);
    expect(host.textContent).toContain("45%");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the drag value while a save from the previous gesture settles", async () => {
  let finishSave!: () => void;
  const saveGate = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  const committed: number[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const Harness = () => {
    const [saved, setSaved] = useState(0.35);
    const onCommit = async (value: number) => {
      committed.push(value);
      await saveGate;
      setSaved(value);
    };
    return (
      <IntlProvider locale="en" messages={en}>
        <ThemeProvider theme={theme}>
          <div data-saved={String(saved)}>
            <SettingSlider
              title="Volume"
              description="A description"
              value={saved}
              onCommit={onCommit}
            />
          </div>
        </ThemeProvider>
      </IntlProvider>
    );
  };
  const slider = () =>
    host.querySelector<HTMLInputElement>('input[type="range"]')!;
  const savedValue = () =>
    host.querySelector("[data-saved]")?.getAttribute("data-saved");

  try {
    act(() => root.render(<Harness />));
    act(() => {
      slider().focus();
      slider().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(committed).toEqual([0.4]);

    // The hand goes back onto the thumb before the first save resolves. A
    // pointer drag that has not been released is the gesture MUI reports as
    // live, and it is what a queued save must not overwrite.
    const root_ = slider().closest<HTMLElement>(".MuiSlider-root")!;
    vi.spyOn(root_, "getBoundingClientRect").mockReturnValue({
      left: 0,
      width: 100,
      top: 0,
      height: 20,
      right: 100,
      bottom: 20,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    const pointer = (type: string, clientX: number) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY: 10,
        button: 0,
        buttons: 1,
      });
      Object.defineProperty(event, "pointerId", { value: 1 });
      return event;
    };
    act(() => {
      root_.dispatchEvent(pointer("pointerdown", 55));
      document.dispatchEvent(pointer("pointermove", 55));
    });
    expect(host.textContent).toContain("55%");

    // The save resolves and the parent publishes 40%, and a macrotask lets the
    // settled effect run before the readout is read. Waiting on the published
    // value is what stops the assertion from passing before the copy it tests
    // for could have happened.
    await act(async () => {
      finishSave();
      await saveGate;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(savedValue()).toBe("0.4");

    // The settled effect has re-run with nothing pending. A readout copy that
    // ignored the live gesture would have pulled 40% over the thumb at 55%.
    expect(host.textContent).toContain("55%");
    expect(host.textContent).not.toContain("40%");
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
