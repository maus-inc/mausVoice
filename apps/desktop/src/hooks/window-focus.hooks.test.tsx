// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../test/helpers/jsdom-ui-harness";
import { useWindowFocusRefresh } from "./window-focus.hooks";

ensureUiHarness();

const Probe = ({ refresh }: { refresh: () => void }) => {
  useWindowFocusRefresh(refresh);
  return null;
};

describe("useWindowFocusRefresh", () => {
  let container: HTMLDivElement;
  let root: Root;

  const render = (refresh: () => void) => {
    act(() => {
      root.render(<Probe refresh={refresh} />);
    });
  };

  const setVisibility = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setVisibility("visible");
  });

  it("refreshes when the window regains focus", () => {
    const refresh = vi.fn();
    render(refresh);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes when the document becomes visible without gaining focus", () => {
    const refresh = vi.fn();
    render(refresh);

    act(() => {
      setVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the document becomes hidden", () => {
    const refresh = vi.fn();
    render(refresh);

    act(() => {
      setVisibility("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(refresh).not.toHaveBeenCalled();
  });

  it("uses the newest callback without re-subscribing", () => {
    const first = vi.fn();
    const second = vi.fn();
    render(first);
    render(second);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("stops listening once unmounted", () => {
    const refresh = vi.fn();
    render(refresh);
    act(() => root.unmount());

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(refresh).not.toHaveBeenCalled();
    root = createRoot(container);
  });
});
