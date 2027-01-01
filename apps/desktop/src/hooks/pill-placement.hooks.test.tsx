// @vitest-environment jsdom
// The native pill starts bottom-anchored, so a "top" user only keeps that
// placement when the renderer pushes it again after the process is replaced.
// The replacement is announced as a `pillResyncRevision` bump, so the effect has
// to run on mount, on a placement change, and on that bump.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePillPlacementSync } from "./pill-placement.hooks";
import { createDefaultPreferences } from "../actions/user.actions";
import { INITIAL_APP_STATE } from "../state/app.state";
import { produceAppState, useAppStore } from "../store";

const mocks = vi.hoisted(() => ({
  push: vi.fn(async (_placement: string) => {}),
  windows: true,
  warning: vi.fn(),
}));

vi.mock("../actions/windows-sync.actions", () => ({
  pushPillPlacementToNative: mocks.push,
}));
vi.mock("../utils/env.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/env.utils")>()),
  isWindows: () => mocks.windows,
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ warning: mocks.warning }),
}));

let container: HTMLDivElement;
let root: Root | null = null;

const mount = (isMainWindow = true) => {
  const Probe = () => {
    usePillPlacementSync(isMainWindow);
    return null;
  };
  act(() => {
    root = createRoot(container);
    root.render(<Probe />);
  });
};

beforeEach(() => {
  mocks.push.mockClear();
  mocks.warning.mockClear();
  mocks.windows = true;
  useAppStore.setState(
    {
      ...INITIAL_APP_STATE,
      userPrefs: { ...createDefaultPreferences(), pillPlacement: "top" },
    },
    true,
  );
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

describe("usePillPlacementSync", () => {
  it("pushes the saved placement on mount", () => {
    mount();
    expect(mocks.push).toHaveBeenCalledWith("top");
  });

  it("pushes again when the placement changes", () => {
    mount();
    act(() => {
      produceAppState((draft) => {
        draft.userPrefs = {
          ...createDefaultPreferences(),
          pillPlacement: "bottom",
        };
      });
    });
    expect(mocks.push).toHaveBeenLastCalledWith("bottom");
    expect(mocks.push).toHaveBeenCalledTimes(2);
  });

  it("pushes the saved placement again after a replacement pill", () => {
    mount();
    act(() => {
      produceAppState((draft) => {
        draft.pillResyncRevision += 1;
      });
    });
    expect(mocks.push).toHaveBeenLastCalledWith("top");
    expect(mocks.push).toHaveBeenCalledTimes(2);
  });

  it("does not push from a window that is not the main window", () => {
    mount(false);
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("does not push on a platform whose pill has no placement message", () => {
    mocks.windows = false;
    mount();
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
