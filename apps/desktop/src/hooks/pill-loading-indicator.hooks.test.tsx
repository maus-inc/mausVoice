// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../test/helpers/jsdom-ui-harness";

const mocks = vi.hoisted(() => ({
  prefs: { pillLoadingIndicator: "text-only" } as
    { pillLoadingIndicator: string } | undefined,
  push: vi.fn((_style: string) => Promise.resolve()),
  warning: vi.fn(),
}));

vi.mock("../actions/windows-sync.actions", () => ({
  pushPillLoadingIndicatorToNative: mocks.push,
}));

vi.mock("../store", () => ({
  useAppStore: (selector: (state: object) => unknown) => selector({}),
}));

vi.mock("../utils/user.utils", () => ({
  getMyUserPreferences: () => mocks.prefs,
}));

vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ warning: mocks.warning }),
}));

import { usePushPillLoadingIndicator } from "./pill-loading-indicator.hooks";

ensureUiHarness();

const Probe = ({ isMainWindow }: { isMainWindow: boolean }) => {
  usePushPillLoadingIndicator(isMainWindow);
  return null;
};

/** Lets queued promise callbacks run. */
const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

describe("usePushPillLoadingIndicator", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.push.mockReset();
    mocks.push.mockImplementation(() => Promise.resolve());
    mocks.warning.mockReset();
    mocks.prefs = { pillLoadingIndicator: "text-only" };
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("pushes the saved style on mount from the main window", async () => {
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.push).toHaveBeenCalledWith("text-only");
  });

  it("does nothing outside the main window", async () => {
    await act(async () => {
      root.render(<Probe isMainWindow={false} />);
    });
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("falls back to verbatim when no preferences are loaded", async () => {
    mocks.prefs = undefined;
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    expect(mocks.push).toHaveBeenCalledWith("verbatim");
  });

  it("pushes each live change once, and not again when nothing changed", async () => {
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    expect(mocks.push).toHaveBeenCalledTimes(1);

    mocks.prefs = { pillLoadingIndicator: "circular" };
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    expect(mocks.push).toHaveBeenCalledTimes(2);
    expect(mocks.push).toHaveBeenLastCalledWith("circular");

    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    expect(mocks.push).toHaveBeenCalledTimes(2);
  });

  it("sends one push at a time and coalesces changes made while one is in flight", async () => {
    const resolvers: Array<() => void> = [];
    mocks.push.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const sent = () => mocks.push.mock.calls.map(([style]) => style);

    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    mocks.prefs = { pillLoadingIndicator: "circular" };
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    mocks.prefs = { pillLoadingIndicator: "line-only" };
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });

    // Only the first push is in flight. The two later choices wait, and only
    // the newest of them is kept.
    expect(sent()).toEqual(["text-only"]);

    resolvers[0]();
    await flush();
    expect(sent()).toEqual(["text-only", "line-only"]);

    resolvers[1]();
    await flush();
    expect(sent()).toEqual(["text-only", "line-only"]);
  });

  it("keeps the queue moving while one native push is stalled", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finish: () => void = () => {};
    try {
      // The first push remains unresolved while the timeout and next choice run.
      mocks.push.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );

      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      expect(mocks.push).toHaveBeenCalledTimes(1);

      mocks.prefs = { pillLoadingIndicator: "circular" };
      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      // Still waiting on the hung push: the newer choice is queued, not lost.
      expect(mocks.push).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.push).toHaveBeenCalledTimes(2);
      expect(mocks.push).toHaveBeenLastCalledWith("circular");
      expect(mocks.warning).toHaveBeenCalledTimes(1);
      expect(mocks.warning.mock.calls[0][0]).toContain("timed out");
    } finally {
      // The production queue retains a slot until the work really settles.
      await act(async () => {
        finish();
        await vi.advanceTimersByTimeAsync(0);
      });
      vi.useRealTimers();
    }
  });

  it("sends the current choice again when a timed-out push lands late", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // The first push stalls, then settles after a newer choice was sent.
      let landStalled: () => void = () => {};
      mocks.push.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            landStalled = resolve;
          }),
      );

      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      mocks.prefs = { pillLoadingIndicator: "circular" };
      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.push.mock.calls.map(([style]) => style)).toEqual([
        "text-only",
        "circular",
      ]);

      // The stalled call now lands and would leave the pill on "text-only".
      await act(async () => {
        landStalled();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mocks.push).toHaveBeenLastCalledWith("circular");
      expect(mocks.push).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not resend when a timed-out push lands on the current choice", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let landStalled: () => void = () => {};
      mocks.push.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            landStalled = resolve;
          }),
      );
      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      await act(async () => {
        landStalled();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mocks.push.mock.calls.map(([style]) => style)).toEqual([
        "text-only",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pushes the saved style when the overlay becomes available after mount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mocks.push.mockRejectedValueOnce(new Error("native pill unavailable"));
      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      expect(mocks.push.mock.calls.map(([style]) => style)).toEqual([
        "text-only",
      ]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(mocks.push.mock.calls.map(([style]) => style)).toEqual([
        "text-only",
        "text-only",
      ]);
      expect(mocks.warning).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("logs once and keeps going when a native push fails", async () => {
    mocks.push
      .mockRejectedValueOnce(new Error("native pill unavailable"))
      .mockResolvedValue(undefined);

    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    await flush();
    expect(mocks.warning).toHaveBeenCalledTimes(1);
    expect(mocks.warning.mock.calls[0][0]).toContain(
      "Failed to push pill loading indicator to native pill",
    );

    mocks.prefs = { pillLoadingIndicator: "circular" };
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    await flush();
    expect(mocks.push).toHaveBeenLastCalledWith("circular");
  });
});
