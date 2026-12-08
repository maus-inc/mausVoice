// @vitest-environment jsdom
import type { Hotkey } from "@maus-inc/types";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import { expectShortcutRetryTouchTarget } from "../../../test/helpers/shortcut-retry";
import en from "../../i18n/locales/en.json";
import { INITIAL_APP_STATE } from "../../state/app.state";
import { getAppState, produceAppState, setAppState } from "../../store";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "../../utils/local-data-write-gate";
import { DictationInstruction } from "../common/DictationInstruction";

const mocks = vi.hoisted(() => ({
  list: vi.fn<() => Promise<Hotkey[]>>(),
  sync: vi.fn<() => Promise<void>>(),
  error: vi.fn(),
  routerMounted: vi.fn(),
  routerUnmounted: vi.fn(),
  dictationMounted: vi.fn(),
  dictationUnmounted: vi.fn(),
  prewarm: vi.fn(),
  isMainWindow: vi.fn(() => true),
}));

vi.mock("../../repos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../repos")>()),
  getHotkeyRepo: () => ({ listHotkeys: mocks.list }),
}));
vi.mock("../../utils/keyboard.utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));
vi.mock("../../utils/local-data-write-gate", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/local-data-write-gate")
  >()),
  isMainLocalDataWindow: mocks.isMainWindow,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "macos" }));
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});
vi.mock("../../actions/app.actions", () => ({
  showErrorSnackbar: mocks.error,
}));
vi.mock("../common/Keycap3d", () => ({ Keycap3d: () => <span /> }));
vi.mock("../common/keycap3d.prewarm", () => ({
  usePrewarmDashboardKeycap: mocks.prewarm,
}));
vi.mock("./AppSideEffects", () => ({ AppSideEffects: () => null }));
vi.mock("./PillLoadingIndicatorSideEffects", () => ({
  PillLoadingIndicatorSideEffects: () => null,
}));
vi.mock("./ElevationDeclinedDialog", () => ({
  ElevationDeclinedDialog: () => null,
}));
vi.mock("./KeyPressSideEffects", () => ({ KeyPressSideEffects: () => null }));
vi.mock("./LocateGestureSideEffects", () => ({
  LocateGestureSideEffects: () => null,
}));
vi.mock("./UpdateDialog", () => ({ UpdateDialog: () => null }));
vi.mock("./MigratorSideEffects", () => ({ MigratorSideEffects: () => null }));
vi.mock("./DictationSideEffects", () => ({
  DictationSideEffects: () => {
    useEffect(() => {
      mocks.dictationMounted();
      return () => mocks.dictationUnmounted();
    }, []);
    return null;
  },
}));
vi.mock("./EditWatchSideEffects", () => ({ EditWatchSideEffects: () => null }));
vi.mock("./SessionSideEffects", () => ({ SessionSideEffects: () => null }));
vi.mock("../../router", () => ({ default: TestRouter }));

import { loadHotkeys } from "../../actions/hotkey.actions";
import { AppWithLoading } from "./AppWithLoading";

ensureUiHarness();

function TestRouter() {
  useEffect(() => {
    mocks.routerMounted();
    return () => mocks.routerUnmounted();
  }, []);
  return (
    <MemoryRouter
      initialEntries={[
        window.location.pathname === "/composer" ? "/composer" : "/dashboard",
      ]}
    >
      <nav>
        <Link to="/dashboard">Home</Link>
        <Link to="/settings">Settings</Link>
      </nav>
      <Routes>
        <Route path="/dashboard" element={<DictationInstruction />} />
        <Route path="/settings" element={<div>Settings route</div>} />
        <Route path="/composer" element={<div>Composer route</div>} />
      </Routes>
    </MemoryRouter>
  );
}

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {
    throw new Error("Promise was not initialized");
  };
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
};

const saved: Hotkey = { id: "primary", actionName: "dictate", keys: ["KeyZ"] };

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe("startup shortcut readiness", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockReset();
    mocks.sync.mockReset().mockResolvedValue(undefined);
    mocks.isMainWindow.mockReturnValue(true);
    setMatchMedia(false);
    setAppState(structuredClone(INITIAL_APP_STATE), true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    window.history.replaceState(null, "", "/");
    vi.useRealTimers();
  });

  const render = async () => {
    await act(async () => {
      root.render(
        <IntlProvider locale="en" messages={en}>
          <AppWithLoading />
        </IntlProvider>,
      );
      await flush();
    });
  };

  const setReady = (initialized: boolean, elevationPending: boolean) => {
    act(() => {
      produceAppState((draft) => {
        draft.initialized = initialized;
        draft.settings.elevationStartupPending = elevationPending;
      });
    });
  };

  const control = (label: string) => {
    const element = [
      ...document.querySelectorAll<HTMLElement>("a, button"),
    ].find((candidate) => candidate.textContent?.trim() === label);
    if (!element) throw new Error(`Missing control: ${label}`);
    return element;
  };

  const click = (label: string) => act(() => control(label).click());

  it("starts after elevation, waits for both initialization and the saved binding, and never mounts the default", async () => {
    const read = deferred<Hotkey[]>();
    mocks.list.mockReturnValue(read.promise);
    await render();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.routerMounted).not.toHaveBeenCalled();

    setReady(false, false);
    await act(flush);
    expect(mocks.list).toHaveBeenCalledOnce();
    setReady(true, false);
    expect(mocks.routerMounted).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Fn"]')).toBeNull();

    await act(async () => {
      read.resolve([saved]);
      await flush();
    });
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
    expect(host.querySelector('[aria-label="Z"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Fn"]')).toBeNull();
  });

  it("keeps waiting when shortcuts finish before user initialization, not for native sync or raster prewarming", async () => {
    mocks.list.mockResolvedValue([saved]);
    mocks.sync.mockReturnValue(new Promise<void>(() => undefined));
    mocks.prewarm.mockReturnValue(new Promise<void>(() => undefined));
    setReady(false, false);
    act(() => {
      produceAppState((draft) => {
        draft.hotkeyStrategy = "listener";
      });
    });
    await render();
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    expect(mocks.sync).toHaveBeenCalledOnce();
    expect(mocks.routerMounted).not.toHaveBeenCalled();
    expect(mocks.dictationMounted).not.toHaveBeenCalled();

    setReady(true, false);
    expect(host.querySelector('[aria-label="Z"]')).not.toBeNull();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
    expect(mocks.dictationMounted).toHaveBeenCalledOnce();
  });

  it("offers a reload when user initialization hangs, without treating the timeout as readiness", async () => {
    vi.useFakeTimers();
    mocks.list.mockResolvedValue([saved]);
    setReady(false, true);
    await render();
    act(() => vi.advanceTimersByTime(60_000));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(mocks.list).not.toHaveBeenCalled();

    setReady(false, false);
    await act(flush);
    expect(getAppState().settings.hotkeysStatus).toBe("success");
    act(() => vi.advanceTimersByTime(29_999));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(host.textContent).toContain(
      "mausVoice is taking longer than expected to start.",
    );
    expect(mocks.routerMounted).not.toHaveBeenCalled();
    expectShortcutRetryTouchTarget(control("Reload app"));

    const location = Object.getOwnPropertyDescriptor(window, "location");
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload },
    });
    try {
      click("Reload app");
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      if (location) Object.defineProperty(window, "location", location);
    }

    setReady(true, false);
    expect(host.querySelector('[aria-label="Z"]')).not.toBeNull();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
  });

  it("bounds a later reinitialization without treating a shortcut refresh failure as a startup failure", async () => {
    vi.useFakeTimers();
    mocks.list.mockResolvedValueOnce([saved]);
    setReady(true, false);
    await render();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();

    setReady(false, false);
    act(() => {
      produceAppState((draft) => {
        draft.settings.hotkeysStatus = "error";
      });
      vi.advanceTimersByTime(29_999);
    });
    expect(mocks.dictationMounted).toHaveBeenCalledOnce();
    expect(mocks.dictationUnmounted).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(host.textContent).toContain(
      "mausVoice is taking longer than expected to start.",
    );
    expect(host.textContent).not.toContain("Could not load shortcuts");
    expectShortcutRetryTouchTarget(control("Reload app"));

    setReady(true, false);
    expect(host.textContent).not.toContain(
      "mausVoice is taking longer than expected to start.",
    );
    expect(mocks.routerMounted).toHaveBeenCalledTimes(2);
    setReady(false, false);
    act(() => vi.advanceTimersByTime(29_999));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(host.textContent).toContain(
      "mausVoice is taking longer than expected to start.",
    );
  });

  it("does not let the composer's background shortcut error mask a hung initialization", async () => {
    vi.useFakeTimers();
    mocks.isMainWindow.mockReturnValue(false);
    window.history.replaceState(null, "", "/composer");
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    setReady(false, false);
    await render();
    expect(getAppState().settings.hotkeysStatus).toBe("error");
    expect(host.textContent).not.toContain("Could not load shortcuts");
    act(() => vi.advanceTimersByTime(30_000));
    expect(host.textContent).toContain(
      "mausVoice is taking longer than expected to start.",
    );
    expect(host.textContent).not.toContain("Could not load shortcuts");
  });

  it("offers an accessible retry after a load failure", async () => {
    const retry = deferred<Hotkey[]>();
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    mocks.list.mockReturnValueOnce(retry.promise);
    setReady(true, false);
    await render();
    expect(host.textContent).toContain("Could not load shortcuts");
    expect(mocks.routerMounted).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expectShortcutRetryTouchTarget(control("Try again"));

    click("Try again");
    await act(flush);
    expect(host.textContent).not.toContain("Could not load shortcuts");
    expect(mocks.routerMounted).not.toHaveBeenCalled();
    await act(async () => {
      retry.resolve([saved]);
      await flush();
    });
    expect(host.querySelector('[aria-label="Z"]')).not.toBeNull();
  });

  it("shows the shortcut error before an initialization timeout and offers reload after a successful retry", async () => {
    vi.useFakeTimers();
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    mocks.list.mockResolvedValueOnce([saved]);
    setReady(false, false);
    await render();
    expect(host.textContent).toContain("Could not load shortcuts");

    act(() => vi.advanceTimersByTime(30_000));
    expect(host.textContent).toContain("Could not load shortcuts");
    expect(host.textContent).not.toContain(
      "mausVoice is taking longer than expected to start.",
    );
    click("Try again");
    await act(flush);
    expect(host.textContent).toContain(
      "mausVoice is taking longer than expected to start.",
    );
    expect(mocks.routerMounted).not.toHaveBeenCalled();

    setReady(true, false);
    expect(host.querySelector('[aria-label="Z"]')).not.toBeNull();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
  });

  it("keeps the router and navigation alive during a later refresh, without showing stale keys", async () => {
    const refresh = deferred<Hotkey[]>();
    mocks.list
      .mockResolvedValueOnce([saved])
      .mockReturnValueOnce(refresh.promise);
    setReady(true, false);
    await render();
    expect(host.querySelector('[aria-label="Z"]')).not.toBeNull();

    await act(async () => {
      void loadHotkeys();
      await flush();
    });
    expect(host.querySelector('[aria-label="Z"]')).toBeNull();
    expect(host.textContent).toContain("Loading shortcuts");
    click("Settings");
    expect(host.textContent).toContain("Settings route");
    expect(mocks.routerUnmounted).not.toHaveBeenCalled();
    await act(async () => {
      refresh.resolve([{ ...saved, keys: ["KeyY"] }]);
      await flush();
    });
    expect(host.textContent).toContain("Settings route");
    click("Home");
    expect(host.querySelector('[aria-label="Y"]')).not.toBeNull();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
  });

  it("keeps the dashboard mounted when a later shortcut refresh fails and retries in place", async () => {
    mocks.list
      .mockResolvedValueOnce([saved])
      .mockRejectedValueOnce(new Error("database unavailable"))
      .mockResolvedValueOnce([{ ...saved, keys: ["KeyY"] }]);
    setReady(true, false);
    await render();

    await act(async () => {
      await loadHotkeys();
      await flush();
    });
    expect(host.textContent).toContain("Could not load shortcuts");
    expect(host.querySelector('[aria-label="Z"]')).toBeNull();
    expect(mocks.routerUnmounted).not.toHaveBeenCalled();
    expectShortcutRetryTouchTarget(control("Try again"));
    click("Try again");
    await act(flush);
    expect(host.querySelector('[aria-label="Y"]')).not.toBeNull();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
  });

  it("does not hold the separate composer window behind a delayed shortcut read", async () => {
    const read = deferred<Hotkey[]>();
    mocks.list.mockReturnValue(read.promise);
    mocks.isMainWindow.mockReturnValue(false);
    window.history.replaceState(null, "", "/composer");
    setReady(true, false);
    await render();

    expect(mocks.list).toHaveBeenCalledOnce();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("Composer route");
    expect(mocks.sync).not.toHaveBeenCalled();

    await act(async () => {
      read.resolve([saved]);
      await flush();
    });
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("still notifies shortcut errors in a secondary non-composer view", async () => {
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    mocks.isMainWindow.mockReturnValue(false);
    window.history.replaceState(null, "", "/dashboard");
    setReady(true, false);
    await render();

    expect(host.textContent).toContain("Could not load shortcuts");
    expect(mocks.error).toHaveBeenCalledWith(
      "Failed to load hotkeys. Please try again.",
    );
  });

  it("keeps the separate composer open if its background shortcut read fails", async () => {
    mocks.list.mockRejectedValueOnce(new Error("database unavailable"));
    mocks.isMainWindow.mockReturnValue(false);
    window.history.replaceState(null, "", "/composer");
    setReady(true, false);
    await render();

    expect(getAppState().settings.hotkeysStatus).toBe("error");
    expect(host.textContent).toContain("Composer route");
    expect(host.textContent).not.toContain("Could not load shortcuts");
    expect(mocks.error).not.toHaveBeenCalled();
    expect(mocks.routerMounted).toHaveBeenCalledOnce();
    expect(mocks.routerUnmounted).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("mounts interrupted local-data-clear recovery before the router and elevation are ready", async () => {
    const release = await beginLocalDataClear();
    try {
      await render();
      expect(mocks.routerMounted).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain(
        "A previous clear was interrupted. Retry to finish deleting local data.",
      );
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    } finally {
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      release();
    }
  });
});
