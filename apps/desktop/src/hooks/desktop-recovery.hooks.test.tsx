// @vitest-environment jsdom
// The recovery listener used to sit in `AppSideEffects`, which pushed that
// component past the size the changed-code audit allows. The behaviour it owns
// is small but load-bearing: two store repairs keyed to step outcomes, and the
// log line a diagnostic report is built from, so each branch is asserted here.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDesktopRecovery } from "./desktop-recovery.hooks";
import { INITIAL_APP_STATE } from "../state/app.state";
import { produceAppState, useAppStore } from "../store";
import type { DesktopRecoveryPayload } from "../utils/desktop-lifecycle";
const mocks = vi.hoisted(() => ({
  handler: null as ((event: { payload: unknown }) => unknown) | null,
  info: vi.fn(),
  warning: vi.fn(),
  forgetAvailability: vi.fn(),
  lostSurface: vi.fn(() => false),
  replacedProcess: vi.fn(() => false),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (
    _name: string,
    handler: (event: { payload: unknown }) => unknown,
  ) => {
    mocks.handler = handler;
    return () => {
      mocks.handler = null;
    };
  },
}));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ info: mocks.info, warning: mocks.warning }),
}));
vi.mock("../utils/native-pill.utils", () => ({
  forgetNativePillAvailability: mocks.forgetAvailability,
  pillRecoveryLostSurface: mocks.lostSurface,
  pillRecoveryReplacedProcess: mocks.replacedProcess,
}));
const payload = (
  overrides: Partial<DesktopRecoveryPayload> = {},
): DesktopRecoveryPayload => ({
  episode: 1,
  status: "recovered",
  duration_ms: 693,
  signals: ["apm_resume"],
  steps: [
    {
      subsystem: "keyboard",
      outcome: "ok",
      detail: "restarted, health healthy_grab",
      duration_ms: 640,
    },
  ],
  ...overrides,
});
/** Mounts the hook the same way the app does, and returns the unmount. */
const mount = () => {
  const Probe = () => {
    useDesktopRecovery();
    return null;
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(<Probe />);
  });
  return () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };
};
const emit = async (body: DesktopRecoveryPayload) => {
  expect(mocks.handler).not.toBeNull();
  await mocks.handler?.({ payload: body });
};
let unmount: (() => void) | null = null;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.lostSurface.mockReturnValue(false);
  mocks.replacedProcess.mockReturnValue(false);
  useAppStore.setState(INITIAL_APP_STATE, true);
});
afterEach(() => {
  unmount?.();
  unmount = null;
  mocks.handler = null;
});
describe("useDesktopRecovery", () => {
  it("logs a recovered episode at info with each step", async () => {
    unmount = mount();
    await emit(payload());
    expect(mocks.info).toHaveBeenCalledWith(
      "Desktop recovery episode 1 recovered in 693ms: keyboard=ok (restarted, health healthy_grab, 640ms)",
    );
    expect(mocks.warning).not.toHaveBeenCalled();
  });
  it("logs any other status at warning", async () => {
    unmount = mount();
    await emit(payload({ status: "degraded" }));
    expect(mocks.warning).toHaveBeenCalledWith(
      "Desktop recovery episode 1 ended degraded in 693ms: keyboard=ok (restarted, health healthy_grab, 640ms)",
    );
    expect(mocks.info).not.toHaveBeenCalled();
  });
  it("re-asks the pill for its availability when the surface was lost", async () => {
    mocks.lostSurface.mockReturnValue(true);
    unmount = mount();
    await emit(payload());
    expect(mocks.forgetAvailability).toHaveBeenCalledTimes(1);
  });
  it("keeps the cached pill availability when the surface survived", async () => {
    unmount = mount();
    await emit(payload());
    expect(mocks.forgetAvailability).not.toHaveBeenCalled();
  });
  it("bumps the pill resync revision when the process was replaced", async () => {
    mocks.replacedProcess.mockReturnValue(true);
    unmount = mount();
    const before = useAppStore.getState().pillResyncRevision;
    await emit(payload());
    expect(useAppStore.getState().pillResyncRevision).toBe(before + 1);
  });
  it("leaves the revision alone when the process survived", async () => {
    unmount = mount();
    produceAppState((draft) => {
      draft.pillResyncRevision = 4;
    });
    await emit(payload());
    expect(useAppStore.getState().pillResyncRevision).toBe(4);
  });
});
