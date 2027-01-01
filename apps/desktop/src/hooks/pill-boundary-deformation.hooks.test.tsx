// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../test/helpers/jsdom-ui-harness";

const mocks = vi.hoisted(() => ({
  prefs: { pillBoundaryDeformation: true } as
    { pillBoundaryDeformation?: boolean } | undefined,
  push: vi.fn((_enabled: boolean) => Promise.resolve()),
  warning: vi.fn(),
}));

vi.mock("../actions/windows-sync.actions", () => ({
  pushPillBoundaryDeformationToNative: mocks.push,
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

import { usePushPillBoundaryDeformation } from "./pill-boundary-deformation.hooks";

ensureUiHarness();

const Probe = ({ isMainWindow }: { isMainWindow: boolean }) => {
  usePushPillBoundaryDeformation(isMainWindow);
  return null;
};

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

describe("pushing the boundary deformation preference to the pill", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.prefs = { pillBoundaryDeformation: true };
    mocks.push.mockClear();
    mocks.warning.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("pushes the saved value on mount so it survives a restart", async () => {
    mocks.prefs = { pillBoundaryDeformation: false };
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    await flush();
    expect(mocks.push).toHaveBeenCalledWith(false);
  });

  it("pushes the saved value when the overlay becomes available after mount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mocks.prefs = { pillBoundaryDeformation: false };
      mocks.push.mockRejectedValueOnce(new Error("native pill unavailable"));
      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      expect(mocks.push.mock.calls.map(([value]) => value)).toEqual([false]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(mocks.push.mock.calls.map(([value]) => value)).toEqual([
        false,
        false,
      ]);
      expect(mocks.warning).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a preference that predates the setting as on", async () => {
    // A stored row written before the column existed, or a payload from an older
    // desktop, must not silently hide the feature.
    mocks.prefs = {};
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    await flush();
    expect(mocks.push).toHaveBeenCalledWith(true);
  });

  it("waits for saved preferences before pushing", async () => {
    mocks.prefs = undefined;
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    await flush();
    expect(mocks.push).not.toHaveBeenCalled();

    mocks.prefs = { pillBoundaryDeformation: false };
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    await flush();
    expect(mocks.push).toHaveBeenCalledWith(false);
  });

  it("does not push from a secondary window", async () => {
    await act(async () => {
      root.render(<Probe isMainWindow={false} />);
    });
    await flush();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("sends the latest choice after an earlier push finishes", async () => {
    const resolvers: Array<() => void> = [];
    mocks.push.mockImplementation(
      () => new Promise<void>((resolve) => resolvers.push(resolve)),
    );
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    mocks.prefs = { pillBoundaryDeformation: false };
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    expect(mocks.push.mock.calls.map(([value]) => value)).toEqual([true]);
    resolvers[0]();
    await flush();
    expect(mocks.push.mock.calls.map(([value]) => value)).toEqual([
      true,
      false,
    ]);
    resolvers[1]();
    await flush();
    mocks.push.mockImplementation(() => Promise.resolve());
  });

  it("repairs a stale push that lands after its timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let finish: () => void = () => {};
      mocks.push.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      mocks.prefs = { pillBoundaryDeformation: false };
      await act(async () => {
        root.render(<Probe isMainWindow />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(mocks.push.mock.calls.map(([value]) => value)).toEqual([
        true,
        false,
      ]);
      await act(async () => {
        finish();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mocks.push.mock.calls.map(([value]) => value)).toEqual([
        true,
        false,
        false,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a failed push instead of rejecting into the effect", async () => {
    mocks.push.mockRejectedValueOnce(new Error("ipc down"));
    await act(async () => {
      root.render(<Probe isMainWindow />);
    });
    await flush();
    expect(mocks.warning).toHaveBeenCalledWith(
      expect.stringContaining("boundary deformation"),
    );
  });
});
