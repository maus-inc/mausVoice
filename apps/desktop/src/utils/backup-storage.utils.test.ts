// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyRestoredBrowserState,
  BROWSER_STATE_RECOVERY_STORAGE_KEY,
  BrowserStateRollbackError,
  clearBrowserStateRecoverySnapshot,
  hasPendingBrowserStateRecovery,
  isBrowserStateRollbackError,
  markBrowserStateRecoveryCommitted,
  markBrowserStateRecoveryPending,
  readApplicationStorage,
  readPersistedLocalState,
  restoreBrowserStateFromRecoverySnapshot,
} from "./backup-storage.utils";
import {
  LEGACY_LOCAL_STATE_STORAGE_KEY,
  LOCAL_STATE_STORAGE_KEY,
  PREVIEW_LOCAL_STATE_STORAGE_KEY,
} from "./local-storage.utils";
import { LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY } from "./local-data-write-gate";

describe("backup browser storage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the persisted store separately from the rest of the app state", () => {
    localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      '{"state":{"local":{"theme":"dark"}}}',
    );
    localStorage.setItem("mui-mode", "dark");
    localStorage.setItem("maus-settings-last-page", "privacy-data");
    localStorage.setItem("tool_always_allow:shell", "1");

    expect(readPersistedLocalState()).toBe(
      '{"state":{"local":{"theme":"dark"}}}',
    );
    const storage = readApplicationStorage();
    expect(storage).not.toBeNull();
    const parsed: unknown = JSON.parse(storage ?? "{}");
    expect(parsed).toEqual({
      "mui-mode": "dark",
      "maus-settings-last-page": "privacy-data",
      "tool_always_allow:shell": "1",
    });
  });

  it("leaves the store, the clear latch and analytics out of the portable copy", () => {
    localStorage.setItem(LOCAL_STATE_STORAGE_KEY, "{}");
    localStorage.setItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, "1");
    localStorage.setItem("mp_session", "analytics");
    localStorage.setItem("__mpq_1", "queue");
    localStorage.setItem("mausvoice.pending-transcription-deletes", "[]");

    expect(readApplicationStorage()).toBeNull();
  });

  it("applies the restored store and named preferences", () => {
    applyRestoredBrowserState({
      localState: '{"state":{"local":{"onboarded":true}}}',
      applicationStorage: JSON.stringify({
        "mui-mode": "light",
        "maus-settings-last-page": "system",
      }),
    });

    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBe(
      '{"state":{"local":{"onboarded":true}}}',
    );
    expect(localStorage.getItem("mui-mode")).toBe("light");
    expect(localStorage.getItem("maus-settings-last-page")).toBe("system");
  });

  it("removes app-owned settings the backup does not carry", () => {
    localStorage.setItem("mui-mode", "dark");
    localStorage.setItem("tool_always_allow:shell", "1");
    localStorage.setItem("mp_session", "analytics");

    applyRestoredBrowserState({
      localState: '{"state":{"local":{"onboarded":true}}}',
      applicationStorage: JSON.stringify({ "mui-mode": "light" }),
    });

    expect(localStorage.getItem("mui-mode")).toBe("light");
    expect(localStorage.getItem("tool_always_allow:shell")).toBeNull();
    expect(localStorage.getItem("mp_session")).toBe("analytics");
  });

  it("puts the previous state back when the native commit is rolled back", () => {
    localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      '{"state":{"local":{"old":true}}}',
    );
    localStorage.setItem("mui-mode", "dark");

    const rollback = applyRestoredBrowserState({
      localState: '{"state":{"local":{"new":true}}}',
      applicationStorage: JSON.stringify({ "mui-mode": "light" }),
    });

    rollback();

    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBe(
      '{"state":{"local":{"old":true}}}',
    );
    expect(localStorage.getItem("mui-mode")).toBe("dark");
    expect(localStorage.getItem(BROWSER_STATE_RECOVERY_STORAGE_KEY)).toBeNull();
  });

  it("keeps a durable previous-state snapshot until the restore commits", () => {
    localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      '{"state":{"local":{"old":true}}}',
    );
    localStorage.setItem("mui-mode", "dark");

    applyRestoredBrowserState({
      localState: '{"state":{"local":{"new":true}}}',
      applicationStorage: JSON.stringify({ "mui-mode": "light" }),
    });

    expect(
      localStorage.getItem(BROWSER_STATE_RECOVERY_STORAGE_KEY),
    ).not.toBeNull();
    expect(restoreBrowserStateFromRecoverySnapshot()).toBe(true);
    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBe(
      '{"state":{"local":{"old":true}}}',
    );
    expect(localStorage.getItem("mui-mode")).toBe("dark");
    expect(localStorage.getItem(BROWSER_STATE_RECOVERY_STORAGE_KEY)).toBeNull();
  });

  it("marks a failed rollback for recovery on the next launch", () => {
    localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      '{"state":{"local":{"old":true}}}',
    );
    applyRestoredBrowserState({
      localState: '{"state":{"local":{"new":true}}}',
      applicationStorage: null,
    });

    expect(hasPendingBrowserStateRecovery()).toBe(true);
    expect(markBrowserStateRecoveryPending()).toBe(true);
    expect(hasPendingBrowserStateRecovery()).toBe(true);
    expect(restoreBrowserStateFromRecoverySnapshot()).toBe(true);
    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBe(
      '{"state":{"local":{"old":true}}}',
    );
  });

  it("records the commit point without discarding the previous state", () => {
    localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      '{"state":{"local":{"old":true}}}',
    );
    applyRestoredBrowserState({
      localState: '{"state":{"local":{"new":true}}}',
      applicationStorage: null,
    });

    expect(hasPendingBrowserStateRecovery()).toBe(true);
    expect(markBrowserStateRecoveryCommitted()).toBe(true);
    expect(hasPendingBrowserStateRecovery()).toBe(false);
    expect(
      localStorage.getItem(BROWSER_STATE_RECOVERY_STORAGE_KEY),
    ).not.toBeNull();
    expect(restoreBrowserStateFromRecoverySnapshot()).toBe(true);
    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBe(
      '{"state":{"local":{"old":true}}}',
    );
  });

  it("puts back the preview and legacy store keys on rollback", () => {
    localStorage.setItem(PREVIEW_LOCAL_STATE_STORAGE_KEY, '{"preview":true}');
    localStorage.setItem(LEGACY_LOCAL_STATE_STORAGE_KEY, '{"legacy":true}');

    const rollback = applyRestoredBrowserState({
      localState: '{"state":{"local":{"new":true}}}',
      applicationStorage: null,
    });

    expect(localStorage.getItem(PREVIEW_LOCAL_STATE_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_LOCAL_STATE_STORAGE_KEY)).toBeNull();
    rollback();
    expect(localStorage.getItem(PREVIEW_LOCAL_STATE_STORAGE_KEY)).toBe(
      '{"preview":true}',
    );
    expect(localStorage.getItem(LEGACY_LOCAL_STATE_STORAGE_KEY)).toBe(
      '{"legacy":true}',
    );
  });

  it("drops the recovery snapshot once the restored profile commits", () => {
    applyRestoredBrowserState({
      localState: '{"state":{"local":{"new":true}}}',
      applicationStorage: null,
    });
    clearBrowserStateRecoverySnapshot();
    expect(localStorage.getItem(BROWSER_STATE_RECOVERY_STORAGE_KEY)).toBeNull();
  });

  it("reports when the previous browser state cannot be put back", () => {
    localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      '{"state":{"local":{"old":true}}}',
    );
    const storage = localStorage;
    let writes = 0;
    vi.stubGlobal("localStorage", {
      get length() {
        return storage.length;
      },
      key: (index: number) => storage.key(index),
      getItem: (key: string) => storage.getItem(key),
      setItem: (key: string, value: string) => {
        writes += 1;
        if (writes === 1) {
          storage.setItem(key, value);
          return;
        }
        throw new Error("storage denied");
      },
      removeItem: (key: string) => storage.removeItem(key),
      clear: () => storage.clear(),
    });

    try {
      applyRestoredBrowserState({
        localState: '{"state":{"local":{"new":true}}}',
        applicationStorage: null,
      });
      expect.unreachable("the apply should fail");
    } catch (error) {
      expect(isBrowserStateRollbackError(error)).toBe(true);
      expect(error).toBeInstanceOf(BrowserStateRollbackError);
    }
    expect(
      localStorage.getItem(BROWSER_STATE_RECOVERY_STORAGE_KEY),
    ).not.toBeNull();
  });

  it("fails the backup read instead of dropping preferences silently", () => {
    vi.stubGlobal("localStorage", {
      length: 1,
      key: (index: number) => (index === 0 ? "mausvoice:test" : null),
      getItem: () => {
        throw new Error("storage denied");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
      clear: () => undefined,
    });
    expect(() => readPersistedLocalState()).toThrow(
      "Unable to read the saved preferences",
    );
    expect(() => readApplicationStorage()).toThrow(
      "Unable to read the saved settings",
    );
  });

  it("clears a pending clear latch once the restored profile is in place", () => {
    localStorage.setItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY, "1");

    applyRestoredBrowserState({ localState: null, applicationStorage: null });

    expect(
      localStorage.getItem(LOCAL_DATA_CLEAR_PENDING_STORAGE_KEY),
    ).toBeNull();
  });

  it("clears the previous profile's pending delete queue", () => {
    localStorage.setItem(
      "mausvoice.pending-transcription-deletes",
      JSON.stringify(["old-id"]),
    );

    applyRestoredBrowserState({ localState: null, applicationStorage: null });

    expect(
      localStorage.getItem("mausvoice.pending-transcription-deletes"),
    ).toBeNull();
  });

  it("removes the previous store when the backup has none", () => {
    localStorage.setItem(
      LOCAL_STATE_STORAGE_KEY,
      '{"state":{"local":{"stale":true}}}',
    );

    applyRestoredBrowserState({ localState: null, applicationStorage: null });

    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBeNull();
  });

  it("refuses a key the app does not own", () => {
    expect(() =>
      applyRestoredBrowserState({
        localState: null,
        applicationStorage: JSON.stringify({ "attacker-key": "value" }),
      }),
    ).toThrow();
    expect(localStorage.getItem("attacker-key")).toBeNull();
  });

  it("refuses a prototype key in the restored settings", () => {
    expect(() =>
      applyRestoredBrowserState({
        localState: null,
        applicationStorage: '{"__proto__":"value"}',
      }),
    ).toThrow();
    expect(localStorage.getItem("__proto__")).toBeNull();
  });

  it("refuses a non-text preference value", () => {
    expect(() =>
      applyRestoredBrowserState({
        localState: null,
        applicationStorage: JSON.stringify({ "mui-mode": 1 }),
      }),
    ).toThrow();
  });

  it("refuses a store payload with a non-local slice before writing anything", () => {
    expect(() =>
      applyRestoredBrowserState({
        localState: '{"state":{"local":{},"settings":null}}',
        applicationStorage: null,
      }),
    ).toThrow();
    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBeNull();
  });

  it("refuses an invalid store payload before writing anything", () => {
    expect(() =>
      applyRestoredBrowserState({
        localState: "not json",
        applicationStorage: null,
      }),
    ).toThrow();
    expect(localStorage.getItem(LOCAL_STATE_STORAGE_KEY)).toBeNull();
  });
});
