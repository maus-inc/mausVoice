// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTranscriptClickForward } from "./useTranscriptClickForward";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const Harness = ({ onTrigger }: { onTrigger: () => void }) => {
  const handleTranscriptClick = useTranscriptClickForward();
  return (
    <div data-transcription-row="row-1">
      <button data-details-trigger="true" onClick={onTrigger}>
        details
      </button>
      <div data-click-layer onClick={handleTranscriptClick} />
    </div>
  );
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const render = (onTrigger: () => void): HTMLDivElement => {
  act(() => {
    root.render(<Harness onTrigger={onTrigger} />);
  });
  const layer = container.querySelector("[data-click-layer]");
  if (!layer) throw new Error("click layer did not render");
  return layer as HTMLDivElement;
};

const nonCollapsedSelection = () =>
  ({ isCollapsed: false }) as unknown as Selection;

describe("useTranscriptClickForward", () => {
  it("opens details after the double-click window on a plain click", () => {
    const onTrigger = vi.fn();
    const layer = render(onTrigger);

    act(() => {
      layer.click();
    });
    // Not immediate: the second press of a double-click must arrive first.
    expect(onTrigger).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(299);
    });
    // Still inside the window: a regression that shortened the delay to 1 ms
    // would fire here and must fail this test.
    expect(onTrigger).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it("does not open details when a selection is already active", () => {
    const onTrigger = vi.fn();
    const layer = render(onTrigger);
    vi.spyOn(window, "getSelection").mockReturnValue(nonCollapsedSelection());

    act(() => {
      layer.click();
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it("does not open details when the selection grows during the delay", () => {
    const onTrigger = vi.fn();
    const layer = render(onTrigger);

    act(() => {
      layer.click();
    });
    // A drag that ends inside the window turns the click into a selection.
    vi.spyOn(window, "getSelection").mockReturnValue(nonCollapsedSelection());
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it("cancels a pending forward when another pointer press lands", () => {
    const onTrigger = vi.fn();
    const layer = render(onTrigger);

    act(() => {
      layer.click();
    });
    act(() => {
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onTrigger).not.toHaveBeenCalled();
  });
});
