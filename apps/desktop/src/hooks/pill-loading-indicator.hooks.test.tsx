// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../test/helpers/jsdom-ui-harness";

const mocks = vi.hoisted(() => ({
  prefs: { pillLoadingIndicator: "text-only" } as
    { pillLoadingIndicator: string } | undefined,
  push: vi.fn(() => Promise.resolve()),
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
  getLogger: () => ({ warning: vi.fn() }),
}));

import { usePushPillLoadingIndicator } from "./pill-loading-indicator.hooks";

ensureUiHarness();

const Probe = ({ isMainWindow }: { isMainWindow: boolean }) => {
  usePushPillLoadingIndicator(isMainWindow);
  return null;
};

describe("usePushPillLoadingIndicator", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.push.mockClear();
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
});
