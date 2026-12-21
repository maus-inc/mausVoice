import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeComposerRect,
  ensurePillGeometry,
  getComposerWindowPosition,
  setPillGeometry,
  type Rect,
  type Size,
} from "./composer.utils";

const size: Size = { width: 560, height: 420 };

const monitor = (overrides: Partial<Rect> = {}): Rect => ({
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  ...overrides,
});

describe("computeComposerRect", () => {
  it("places the composer below the pill for normal positive coordinates", () => {
    const pill: Rect = { x: 1200, y: 600, width: 120, height: 40 };
    const result = computeComposerRect(pill, size, monitor());
    expect(result).toEqual({ x: 1200, y: 648 });
  });

  it("keeps the composer on-screen on a negative multi-monitor layout", () => {
    const negativeMonitor = monitor({
      x: -1920,
      y: 0,
      width: 1920,
      height: 1080,
    });
    const pill: Rect = { x: -800, y: 500, width: 120, height: 40 };
    const result = computeComposerRect(pill, size, negativeMonitor);

    expect(result.x).toBeGreaterThanOrEqual(-1920);
    expect(result.x + size.width).toBeLessThanOrEqual(0);
    expect(result.y).toBeGreaterThanOrEqual(0);
    expect(result.y + size.height).toBeLessThanOrEqual(1080);
    expect(result).toEqual({ x: -800, y: 548 });
  });

  it("places the composer to the left of the pill when hugging the right edge", () => {
    const pill: Rect = { x: 1850, y: 500, width: 120, height: 40 };
    const result = computeComposerRect(pill, size, monitor());

    // Right edge would overflow, so it anchors to the left of the pill.
    expect(result.x + size.width).toBeLessThanOrEqual(1920);
    expect(result.x).toBeGreaterThanOrEqual(0);
    expect(result).toEqual({ x: 1282, y: 500 });
  });

  it("clamps into the monitor bounds when no side fully fits", () => {
    const pill: Rect = { x: 1700, y: 700, width: 120, height: 40 };
    const result = computeComposerRect(pill, size, monitor());

    expect(result.x).toBeGreaterThanOrEqual(0);
    expect(result.y).toBeGreaterThanOrEqual(0);
    expect(result.x + size.width).toBeLessThanOrEqual(1920);
    expect(result.y + size.height).toBeLessThanOrEqual(1080);
    expect(result).toEqual({ x: 1360, y: 660 });
  });

  it("places the composer below and left-aligned to the pill at the left edge", () => {
    const pill: Rect = { x: 10, y: 500, width: 120, height: 40 };
    const result = computeComposerRect(pill, size, monitor());

    expect(result.x).toBe(pill.x);
    expect(result.y).toBe(pill.y + pill.height + 8);
    expect(result).toEqual({ x: 10, y: 548 });
  });

  it("stays within bounds for a negative monitor near its bottom edge", () => {
    const negativeMonitor = monitor({
      x: -1920,
      y: 0,
      width: 1920,
      height: 1080,
    });
    const pill: Rect = { x: -300, y: 1000, width: 120, height: 40 };
    const result = computeComposerRect(pill, size, negativeMonitor);

    expect(result.x).toBeGreaterThanOrEqual(-1920);
    expect(result.x + size.width).toBeLessThanOrEqual(0);
    expect(result.y).toBeGreaterThanOrEqual(0);
    expect(result.y + size.height).toBeLessThanOrEqual(1080);
  });

  it("keeps the composer origin inside the monitor even when it is larger than the monitor", () => {
    const tinyMonitor = monitor({ x: 0, y: 0, width: 300, height: 200 });
    const pill: Rect = { x: 10, y: 10, width: 50, height: 20 };
    const huge: Size = { width: 800, height: 600 };
    const result = computeComposerRect(pill, huge, tinyMonitor);

    // The origin must never leave the monitor, even if the window overflows it.
    expect(result.x).toBeGreaterThanOrEqual(0);
    expect(result.x).toBeLessThanOrEqual(300);
    expect(result.y).toBeGreaterThanOrEqual(0);
    expect(result.y).toBeLessThanOrEqual(200);
  });
});

describe("pill geometry integration", () => {
  it("positions the composer from real pill geometry when available", () => {
    setPillGeometry(
      { x: 1200, y: 600, width: 120, height: 40 },
      { x: 0, y: 0, width: 1920, height: 1080 },
    );
    const pos = getComposerWindowPosition({ width: 560, height: 420 });
    expect(pos).toEqual({ x: 1200, y: 648 });
  });

  it("returns null when no pill geometry is known, falling back to OS placement", () => {
    setPillGeometry(null, null);
    expect(getComposerWindowPosition({ width: 560, height: 420 })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// reviewTextInComposer failure / duplicate-window behaviour.
// The Tauri and webview-window surfaces are mocked so these run in node.
// ---------------------------------------------------------------------------
const mocks = vi.hoisted(() => {
  const invoke = vi.fn();
  const getByLabel = vi.fn();
  const listen = vi.fn();
  // Resolves so `runToast` receives a real promise to attach its handler to.
  const showToast = vi.fn((): Promise<void> => Promise.resolve());
  const requestPillPosition = vi.fn((): Promise<void> => Promise.resolve());
  return { invoke, getByLabel, listen, showToast, requestPillPosition };
});

/**
 * Install a `listen` mock that records every listener by event name. Tests
 * then trigger the desired listener by name. The real Tauri `listen`
 * returns an unlisten handle; the mock does too.
 */
const installPerEventListener = () => {
  const byEvent = new Map<
    string,
    Array<(event: { payload: unknown }) => void>
  >();
  mocks.listen.mockImplementation(
    (event: string, cb: (event: { payload: unknown }) => void) => {
      const list = byEvent.get(event) ?? [];
      list.push(cb);
      byEvent.set(event, list);
      return Promise.resolve(vi.fn());
    },
  );
  return byEvent;
};

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mocks.invoke(...args),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => mocks.listen(...args),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: {
    getByLabel: (...args: unknown[]) => mocks.getByLabel(...args),
  },
}));
vi.mock("../i18n/intl", () => {
  return {
    getIntl: () => ({
      formatMessage: (descriptor: unknown) => {
        const message = descriptor as { defaultMessage?: string };
        return message.defaultMessage ?? "";
      },
    }),
  };
});
vi.mock("../actions/toast.actions", async () => ({
  runToast: (await import("../../test/helpers/toast-mock")).runToastMock,
  showToast: (...args: Parameters<typeof mocks.showToast>) =>
    mocks.showToast(...args),
}));
// The pill probes go through the native repo, so the geometry request is
// asserted here rather than on the IPC call it used to make.
vi.mock("../repos/native.repo", () => ({
  getNativeRepo: () => ({
    requestPillPosition: () => mocks.requestPillPosition(),
  }),
}));
vi.mock("./log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
  }),
}));

import { reviewTextInComposer } from "./composer.utils";

/**
 * Reset every composer mock and restore the async toast implementation.
 * `mockReset` strips implementations, so `showToast` must be re-stubbed or it
 * returns undefined where the code under test awaits a promise.
 */
const resetComposerMocks = () => {
  mocks.invoke.mockReset();
  mocks.getByLabel.mockReset();
  mocks.listen.mockReset();
  mocks.showToast.mockReset();
  mocks.showToast.mockImplementation(() => Promise.resolve());
  mocks.requestPillPosition.mockReset();
  mocks.requestPillPosition.mockImplementation(() => Promise.resolve());
};

/** Happy-path defaults: nothing fails and no window already exists. */
const stubComposerDefaults = () => {
  mocks.invoke.mockImplementation(() => Promise.resolve());
  mocks.getByLabel.mockResolvedValue(null);
  mocks.listen.mockResolvedValue(vi.fn());
};

const useFakeWindowTimers = (): (() => void) => {
  vi.useFakeTimers();
  const globalRef = globalThis as { window?: unknown };
  const previousWindow = globalRef.window;
  globalRef.window = {
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) =>
      clearTimeout(...args),
  };
  return () => {
    globalRef.window = previousWindow;
    vi.useRealTimers();
  };
};

describe("reviewTextInComposer", () => {
  beforeEach(() => {
    resetComposerMocks();
    // Default: register/discard/destroy succeed; creation returns a window.
    mocks.invoke.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "floating_window_create" ? { id: "floating-1" } : undefined,
      ),
    );
    mocks.getByLabel.mockResolvedValue(null);
    mocks.listen.mockResolvedValue(vi.fn());
  });

  it("does not send an agent Paste composer failure to transcription History", async () => {
    mocks.invoke.mockImplementation((cmd: string) =>
      cmd === "floating_window_create"
        ? Promise.reject(new Error("window unavailable"))
        : Promise.resolve(),
    );
    const onFailure = vi.fn();

    await expect(
      reviewTextInComposer("agent text", {
        source: "assistant-tool",
        onFailure,
      }),
    ).resolves.toBeNull();

    expect(onFailure).toHaveBeenCalledOnce();
    expect(mocks.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Could not open the Paste review. Nothing was inserted. Run Paste again to retry.",
        toastType: "error",
        duration: 8000,
      }),
    );
  });

  it("returns null and surfaces a recovery toast when window creation fails", async () => {
    mocks.invoke.mockImplementation((cmd: string) =>
      // Reject rather than throw: the code under test calls `invoke` inside its
      // own try/catch, but rejecting keeps this mock's failure mode a rejected
      // promise exactly as a real IPC call would be.
      cmd === "floating_window_create"
        ? Promise.reject(new Error("0x8007139F"))
        : Promise.resolve(),
    );
    const result = await reviewTextInComposer("hello");
    expect(result).toBeNull();
    expect(mocks.showToast).toHaveBeenCalledWith(
      expect.objectContaining({
        toastType: "error",
        action: "open_transcriptions",
      }),
    );
  });

  it("does not open a second window while one is already live", async () => {
    let created = 0;
    const listeners = installPerEventListener();
    mocks.invoke.mockImplementation((cmd: string) => {
      if (cmd === "floating_window_create") {
        created += 1;
        return Promise.resolve({ id: `floating-${created}` });
      }
      return Promise.resolve();
    });

    // Start the first review but do NOT await it. The synchronous entry
    // guard reserves the slot before any microtask runs, so the second
    // call is rejected without creating another window.
    const firstPromise = reviewTextInComposer("one");
    // Flush the first await microtask boundary, then keep flushing until
    // the inner block has issued the floating_window_create call. The
    // first call awaits composer_register_text before floating_window_create,
    // so one Promise.resolve is not enough.
    for (let i = 0; i < 10 && created === 0; i += 1) {
      await Promise.resolve();
    }
    const second = await reviewTextInComposer("two");

    expect(second).toBeNull();
    // Only one window was created (by the first, in-flight review).
    expect(created).toBe(1);

    // Resolve the first call via its composer-result listener so it does
    // not leak the five-minute timeout. Drain microtasks first so the
    // listener is registered.
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
      if (listeners.get("composer-result")?.[0]) break;
    }
    const firstRequestId = mocks.invoke.mock.calls.find(
      (c: unknown[]) => c[0] === "composer_register_text",
    )?.[1]?.requestId as string;
    const resultListener = listeners.get("composer-result")?.[0];
    resultListener?.({
      payload: { requestId: firstRequestId, accepted: false, text: "" },
    });
    await firstPromise;
  });
});

describe("reviewTextInComposer cleanup", () => {
  beforeEach(() => {
    resetComposerMocks();
    stubComposerDefaults();
  });

  it("waits for native window destruction before returning accepted text", async () => {
    const listeners = installPerEventListener();
    let finishDestroy: (() => void) | undefined;
    let createdId = "";
    mocks.invoke.mockImplementation((cmd: string) => {
      if (cmd === "floating_window_create") {
        createdId = "floating-1";
        return Promise.resolve({ id: createdId });
      }
      if (cmd === "floating_window_destroy") {
        return new Promise<void>((resolve) => {
          finishDestroy = resolve;
        });
      }
      return Promise.resolve();
    });

    const resultPromise = reviewTextInComposer("draft");
    for (let i = 0; i < 20 && !createdId; i += 1) {
      await Promise.resolve();
    }
    const firstRequestId = mocks.invoke.mock.calls.find(
      (c: unknown[]) => c[0] === "composer_register_text",
    )?.[1]?.requestId as string;
    const resultListener = listeners.get("composer-result")?.[0];
    resultListener?.({
      payload: { requestId: firstRequestId, accepted: true, text: "edited" },
    });

    let resolved = false;
    const observedResult = resultPromise.then((result) => {
      resolved = true;
      return result;
    });
    for (let i = 0; i < 10 && !finishDestroy; i += 1) {
      await Promise.resolve();
    }
    await Promise.resolve();
    expect(resolved).toBe(false);

    finishDestroy?.();
    await expect(observedResult).resolves.toBe("edited");
  });

  it("destroys the window and discards its text when the user accepts", async () => {
    const listeners = installPerEventListener();
    let createdId = "";
    mocks.invoke.mockImplementation((cmd: string) => {
      if (cmd === "floating_window_create") {
        createdId = "floating-1";
        return Promise.resolve({ id: createdId });
      }
      // Every branch must return a promise: `composer.utils.ts` chains
      // `.catch()` directly onto the `invoke` result.
      return Promise.resolve();
    });

    const promise = reviewTextInComposer("draft");
    // Accept only after native creation has started. Emitting a result before
    // creation now correctly skips creating a window rather than destroying
    // an empty label (the old fixture also relied on `window` being absent).
    for (let i = 0; i < 20 && !createdId; i += 1) {
      await Promise.resolve();
    }
    expect(createdId).toBe("floating-1");
    const firstRequestId = mocks.invoke.mock.calls.find(
      (c: unknown[]) => c[0] === "composer_register_text",
    )?.[1]?.requestId as string;
    const resultListener = listeners.get("composer-result")?.[0];
    expect(resultListener).toBeDefined();
    resultListener?.({
      payload: { requestId: firstRequestId, accepted: true, text: "edited" },
    });
    const result = await promise;

    expect(result).toBe("edited");
    expect(mocks.showToast).not.toHaveBeenCalled();
    const destroyCall = mocks.invoke.mock.calls.find(
      (c: unknown[]) => c[0] === "floating_window_destroy",
    );
    expect(destroyCall?.[1]).toEqual({ id: createdId });
    const discardCall = mocks.invoke.mock.calls.find(
      (c: unknown[]) => c[0] === "composer_discard_text",
    );
    // The discard must target THIS review's registered request, not just
    // any — a stale id would leak the text buffer for the next review.
    expect(discardCall?.[1]).toMatchObject({ requestId: firstRequestId });
  });
});

describe("reviewTextInComposer ready-timeout safety net", () => {
  beforeEach(() => {
    resetComposerMocks();
    stubComposerDefaults();
  });

  it("destroys a blank composer window and toasts recovery when composer-ready never arrives", async () => {
    // Production guards the blank-page failure class with a 15s
    // `composer-ready` timer armed only after the floating window exists.
    // A window timer shim lets fake timers cover the readiness timeout too.
    const restoreTimers = useFakeWindowTimers();

    try {
      installPerEventListener();
      let createdId = "";
      mocks.invoke.mockImplementation((cmd: string) => {
        if (cmd === "floating_window_create") {
          createdId = "floating-blank";
          return Promise.resolve({ id: createdId });
        }
        // `composer.utils.ts` chains `.catch()` onto the `invoke` result, so
        // every branch has to return a promise.
        return Promise.resolve();
      });

      // Fresh module instance: reviewTextInComposer guards on a
      // module-level activeComposer slot that earlier tests in this file
      // release asynchronously (their finally drains after the awaited
      // promise settles), so a synchronous re-entry here can race and see
      // the slot still occupied. A reset module has a pristine slot.
      vi.resetModules();
      const { reviewTextInComposer: freshReview } =
        await import("./composer.utils");
      const promise = freshReview("ghost");
      // Drive the fake clock while flushing until the window exists (the
      // point where the ready guard arms). The pre-create chain includes
      // timer-backed awaits, so pure microtask flushes stall under
      // vi.useFakeTimers. Never emit `composer-ready`.
      for (let i = 0; i < 40 && !createdId; i += 1) {
        await vi.advanceTimersByTimeAsync(5);
      }
      expect(createdId).toBe("floating-blank");
      expect(mocks.showToast).not.toHaveBeenCalled();

      // Cross the 15s safety net. The production constant is private;
      // 15_000 mirrors COMPOSER_READY_TIMEOUT_MS in composer.utils.ts.
      await vi.advanceTimersByTimeAsync(15_000);
      const result = await promise;

      expect(result).toBeNull();
      expect(mocks.showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          toastType: "error",
          action: "open_transcriptions",
        }),
      );
      // The blank surface is destroyed immediately by the timeout
      // callback, not left behind for the user to close manually.
      const destroyCall = mocks.invoke.mock.calls.find(
        (c: unknown[]) => c[0] === "floating_window_destroy",
      );
      expect(destroyCall?.[1]).toEqual({ id: "floating-blank" });
    } finally {
      restoreTimers();
    }
  }, 20_000);

  it.each([
    [
      "assistant-tool",
      "Paste review expired. Nothing was inserted. Run Paste again to retry.",
    ],
    ["dictation", "Review expired. The transcript is kept in your history."],
  ] as const)(
    "reports an unanswered %s composer review as expired",
    async (source, message) => {
      const restoreTimers = useFakeWindowTimers();
      try {
        const listeners = installPerEventListener();
        mocks.invoke.mockImplementation((cmd: string) => {
          if (cmd === "floating_window_create") {
            return Promise.resolve({ id: "floating-review" });
          }
          if (
            cmd === "composer_discard_text" ||
            cmd === "floating_window_destroy"
          ) {
            return new Promise<void>(() => {});
          }
          return Promise.resolve();
        });

        vi.resetModules();
        const { reviewTextInComposer: freshReview } =
          await import("./composer.utils");
        const onExpire = vi.fn();
        const promise = freshReview("agent text", { source, onExpire });
        const createWindowWasCalled = () =>
          mocks.invoke.mock.calls.some(
            ([command]: unknown[]) => command === "floating_window_create",
          );
        for (let i = 0; i < 40 && !createWindowWasCalled(); i += 1) {
          await vi.advanceTimersByTimeAsync(5);
        }
        expect(createWindowWasCalled()).toBe(true);
        const requestId = mocks.invoke.mock.calls.find(
          (call: unknown[]) => call[0] === "composer_register_text",
        )?.[1]?.requestId as string;
        listeners.get("composer-ready")?.[0]?.({
          payload: { requestId },
        });

        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

        await expect(promise).resolves.toBeNull();
        expect(onExpire).toHaveBeenCalledOnce();
        expect(mocks.showToast).toHaveBeenCalledWith(
          expect.objectContaining({
            message,
            toastType: "info",
            duration: 8000,
          }),
        );
        expect(mocks.invoke).toHaveBeenCalledWith("floating_window_destroy", {
          id: "floating-review",
        });
        if (source === "dictation") {
          expect(mocks.showToast).toHaveBeenCalledWith(
            expect.objectContaining({ action: "open_transcriptions" }),
          );
        }
      } finally {
        restoreTimers();
      }
    },
    20_000,
  );

  it("settles and shows recovery when window creation hangs beyond setup deadline", async () => {
    const restoreTimers = useFakeWindowTimers();
    try {
      installPerEventListener();
      // floating_window_create never resolves (stalled native IPC call)
      mocks.invoke.mockImplementation((cmd: string) => {
        if (cmd === "floating_window_create") {
          return new Promise(() => undefined);
        }
        return Promise.resolve();
      });

      vi.resetModules();
      const { reviewTextInComposer: freshReview } =
        await import("./composer.utils");
      const promise = freshReview("stalled text");

      // Advance past setup timeout (15_000ms)
      await vi.advanceTimersByTimeAsync(15_001);
      const result = await promise;

      expect(result).toBeNull();
      expect(mocks.showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          toastType: "error",
          action: "open_transcriptions",
        }),
      );
    } finally {
      restoreTimers();
    }
  }, 20_000);
});

// ---------------------------------------------------------------------------
// ensurePillGeometry: the composer must be able to anchor to the pill on the
// first review of a session, before the user has ever dragged the pill.
// ---------------------------------------------------------------------------
describe("ensurePillGeometry", () => {
  beforeEach(() => {
    resetComposerMocks();
    setPillGeometry(null, null);
  });

  const flush = async (predicate: () => boolean) => {
    for (let i = 0; i < 20 && !predicate(); i += 1) {
      await Promise.resolve();
    }
  };

  it("asks the pill for its geometry and caches the reply", async () => {
    const listeners = installPerEventListener();

    const pending = ensurePillGeometry();
    await flush(() => Boolean(listeners.get("pill-position-changed")?.[0]));

    expect(mocks.requestPillPosition).toHaveBeenCalledTimes(1);
    listeners.get("pill-position-changed")?.[0]?.({
      payload: {
        hasSavedPosition: false,
        rect: { x: 1200, y: 600, width: 120, height: 40 },
        monitor: { x: 0, y: 0, width: 1920, height: 1080 },
      },
    });

    await expect(pending).resolves.toBe(true);
    expect(getComposerWindowPosition({ width: 560, height: 420 })).toEqual({
      x: 1200,
      y: 648,
    });
  });

  it("registers the listener before requesting the geometry", async () => {
    const listeners = installPerEventListener();
    let listenerAtRequest = false;
    mocks.requestPillPosition.mockImplementation(() => {
      listenerAtRequest = Boolean(listeners.get("pill-position-changed")?.[0]);
      return Promise.resolve();
    });

    const pending = ensurePillGeometry();
    await flush(() => listenerAtRequest);
    listeners.get("pill-position-changed")?.[0]?.({
      payload: {
        hasSavedPosition: true,
        rect: { x: 10, y: 10, width: 120, height: 40 },
        monitor: { x: 0, y: 0, width: 1920, height: 1080 },
      },
    });
    await pending;

    // A reply emitted before the listener exists is dropped by Tauri, which
    // is exactly how the first composer lost its anchor.
    expect(listenerAtRequest).toBe(true);
  });

  it("keeps the OS placement when the pill cannot answer", async () => {
    mocks.listen.mockResolvedValue(vi.fn());
    mocks.invoke.mockRejectedValue(new Error("no managed pill process"));

    await expect(ensurePillGeometry()).resolves.toBe(false);
    expect(getComposerWindowPosition({ width: 560, height: 420 })).toBeNull();
  });

  it("reuses the cached geometry without a second request", async () => {
    setPillGeometry(
      { x: 300, y: 200, width: 120, height: 40 },
      { x: 0, y: 0, width: 1920, height: 1080 },
    );
    mocks.invoke.mockImplementation(() => Promise.resolve());

    await expect(ensurePillGeometry()).resolves.toBe(true);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("gives up on the anchor when the pill never replies", async () => {
    vi.useFakeTimers();
    try {
      installPerEventListener();
      mocks.invoke.mockImplementation(() => Promise.resolve());

      const pending = ensurePillGeometry();
      for (let i = 0; i < 10; i += 1) {
        await vi.advanceTimersByTimeAsync(200);
      }

      await expect(pending).resolves.toBe(false);
      expect(getComposerWindowPosition({ width: 560, height: 420 })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
