// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureUiHarness } from "../../test/helpers/jsdom-ui-harness";
import { INITIAL_APP_STATE } from "../state/app.state";
import { setAppState } from "../store";
import {
  beginLocalDataClear,
  LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY,
} from "./local-data-write-gate";
import { LOCAL_USER_ID } from "./user.utils";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "linux" }));

import { createLoadedHotkeySyncScope } from "./hotkey-sync-readiness";
import { syncHotkeyCombosToNative } from "./keyboard.utils";
import { stopLocalDataSubsystems } from "./stop-local-data-subsystems";

ensureUiHarness();

beforeEach(() => {
  invoke.mockReset();
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyStrategy = "bridge";
  state.settings.hotkeysStatus = "success";
  state.onboarding.dictationOverrideEnabled = true;
  state.userById[LOCAL_USER_ID] = {
    id: LOCAL_USER_ID,
    name: "Tester",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    onboarded: true,
    playInteractionChime: false,
    hasFinishedTutorial: true,
    wordsThisMonth: 0,
    wordsTotal: 0,
  };
  state.hotkeyById.primary = {
    id: "primary",
    actionName: "dictate",
    keys: ["KeyZ"],
  };
  setAppState(state, true);
});

afterEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it.each(["sync_hotkey_combos", "sync_compositor_hotkeys"] as const)(
  "stops the listener while an in-flight %s drains, then clears native grabs",
  async (blockedCommand) => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const applied: Record<string, unknown> = {};
    invoke.mockImplementation(async (command: string, args?: unknown) => {
      if (command === blockedCommand) {
        // Only the first pre-clear push is held; the empty teardown can finish.
        invoke.mockImplementation(async (next: string, payload?: unknown) => {
          applied[next] = payload;
        });
        await blocked;
      }
      applied[command] = args;
    });

    const scope = createLoadedHotkeySyncScope();
    const syncing = syncHotkeyCombosToNative(
      scope.shouldSync,
      scope.canContinueLoaded,
    );
    await vi.waitFor(() =>
      expect(
        invoke.mock.calls.some(([command]) => command === blockedCommand),
      ).toBe(true),
    );
    const releaseClear = await beginLocalDataClear();
    let stopped = false;
    const stopping = stopLocalDataSubsystems().then(() => {
      stopped = true;
    });
    try {
      await vi.waitFor(() =>
        expect(
          invoke.mock.calls.some(
            ([command]) => command === "stop_key_listener",
          ),
        ).toBe(true),
      );
      // A dispatched push still has to drain before the destructive caller can
      // proceed, but it must not delay stopping the listener.
      expect(stopped).toBe(false);
      release();
      await syncing;
      await stopping;
      expect(applied.sync_hotkey_combos).toEqual({ combos: [] });
      expect(applied.sync_compositor_hotkeys).toEqual({ bindings: [] });
      if (blockedCommand === "sync_hotkey_combos") {
        // The new partial-completion exception must not install an old bridge
        // payload after the clear generation has changed.
        expect(
          invoke.mock.calls
            .filter(([command]) => command === "sync_compositor_hotkeys")
            .map(([, payload]) => payload),
        ).toEqual([{ bindings: [] }]);
      }
      const names = invoke.mock.calls.map(([command]) => command);
      expect(names.lastIndexOf("stop_key_listener")).toBeLessThan(
        names.lastIndexOf("sync_compositor_hotkeys"),
      );
    } finally {
      release();
      await Promise.allSettled([syncing, stopping]);
      localStorage.removeItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY);
      releaseClear();
    }
  },
);
