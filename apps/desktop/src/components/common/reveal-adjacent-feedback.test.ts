// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { revealAdjacentFeedback } from "./reveal-adjacent-feedback";

const rect = (top: number, bottom: number): DOMRect =>
  ({ top, bottom, height: bottom - top }) as DOMRect;

describe("revealAdjacentFeedback", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  const setup = (actionTop: number, actionBottom: number) => {
    const container = document.createElement("div");
    const button = document.createElement("button");
    const alert = document.createElement("div");
    container.style.overflowY = "auto";
    container.append(button, alert);
    document.body.append(container);
    Object.defineProperties(container, {
      scrollHeight: { value: 300 },
      clientHeight: { value: 100 },
      offsetHeight: { value: 100 },
    });
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(rect(0, 200));
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(
      rect(actionTop, actionBottom),
    );
    vi.spyOn(alert, "getBoundingClientRect").mockReturnValue(rect(150, 350));
    return { container, button, alert };
  };

  it("partially reveals long feedback while keeping its action visible at CSS zoom", () => {
    const { container, button, alert } = setup(100, 140);
    revealAdjacentFeedback(button, alert);
    // The rects are at double scale, so 100 screen pixels are 50 scroll units.
    expect(container.scrollTop).toBe(50);
  });

  it("does not scroll a user back to an action that is already clipped", () => {
    const { container, button, alert } = setup(-10, 30);
    revealAdjacentFeedback(button, alert);
    expect(container.scrollTop).toBe(0);
  });

  it("does not reveal even short feedback when the user scrolled the action out of its scrollport", () => {
    const { container, button, alert } = setup(10, 30);
    vi.spyOn(container, "getBoundingClientRect").mockReturnValue(
      rect(100, 300),
    );
    vi.spyOn(alert, "getBoundingClientRect").mockReturnValue(rect(140, 160));
    const scroll = vi.fn();
    alert.scrollIntoView = scroll;
    revealAdjacentFeedback(button, alert);
    expect(scroll).not.toHaveBeenCalled();
    expect(container.scrollTop).toBe(0);
  });
});
