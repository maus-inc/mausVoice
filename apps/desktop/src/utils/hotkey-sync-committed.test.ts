// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import { getAppState, produceAppState, setAppState } from "../store";

const mocks = vi.hoisted(() => ({ sync: vi.fn() }));
vi.mock("./keyboard.utils", async (original) => ({
  ...(await original<typeof import("./keyboard.utils")>()),
  syncHotkeyCombosToNative: mocks.sync,
}));

import { syncCommittedHotkeys } from "./hotkey-sync-committed";
import { getLocalDataClearGeneration } from "./local-data-write-gate";

const scope = () => ({
  generation: getLocalDataClearGeneration(),
  hasAuthority: () => true,
  shouldSync: () => getAppState().settings.hotkeysStatus === "success",
  canContinueLoaded: () => false,
});

beforeEach(() => {
  mocks.sync.mockReset();
  const state = structuredClone(INITIAL_APP_STATE);
  state.settings.hotkeysStatus = "success";
  setAppState(state, true);
});
afterEach(() => {
  setAppState(structuredClone(INITIAL_APP_STATE), true);
});

it("does not retry a failure of the snapshot actually read when the queue starts", async () => {
  mocks.sync
    .mockImplementationOnce(async (_ready, _retained, onStart) => {
      produceAppState((state) => {
        state.activeRecordingMode = "dictate";
      });
      onStart?.();
      throw new Error("current activation failed");
    })
    .mockResolvedValueOnce(true);
  await expect(syncCommittedHotkeys(scope())).rejects.toThrow(
    "current activation failed",
  );
  expect(mocks.sync).toHaveBeenCalledOnce();
});

it("retries an obsolete result at most once", async () => {
  mocks.sync
    .mockImplementationOnce(async (_ready, _retained, onStart) => {
      onStart();
      produceAppState((state) => {
        state.activeRecordingMode = "dictate";
      });
      return false;
    })
    .mockImplementationOnce(async () => {
      produceAppState((state) => {
        state.activeRecordingMode = null;
      });
      return false;
    });
  expect(await syncCommittedHotkeys(scope())).toBe(false);
  expect(mocks.sync).toHaveBeenCalledTimes(2);
});

it("does not retry an obsolete result while a shortcut refresh is unready", async () => {
  mocks.sync.mockImplementationOnce(async (_ready, _retained, onStart) => {
    onStart();
    produceAppState((state) => {
      state.settings.hotkeysStatus = "loading";
    });
    return false;
  });
  expect(await syncCommittedHotkeys(scope())).toBe(false);
  expect(mocks.sync).toHaveBeenCalledOnce();
});

it("does not hide a failure from the single retry", async () => {
  mocks.sync
    .mockImplementationOnce(async (_ready, _retained, onStart) => {
      onStart();
      produceAppState((state) => {
        state.activeRecordingMode = "dictate";
      });
      return false;
    })
    .mockRejectedValueOnce(new Error("retry failed"));
  await expect(syncCommittedHotkeys(scope())).rejects.toThrow("retry failed");
  expect(mocks.sync).toHaveBeenCalledTimes(2);
});
