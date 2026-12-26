import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn().mockResolvedValue(undefined),
  warningMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../i18n/intl", () => ({
  getIntl: () => ({ formatMessage: () => "" }),
}));
vi.mock("./log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: mocks.warningMock,
    error: vi.fn(),
    verbose: vi.fn(),
    stopwatch: vi.fn(),
  }),
}));

import { showToast } from "../actions/toast.actions";

import {
  getPillVisibilitySentToNative,
  PILL_OUTCOME_DEFAULT_MS,
  PILL_OUTCOME_MAX_MS,
  PILL_OUTCOME_MIN_MS,
  resetPillOutcomeSequenceForTest,
  resetPillVisibilityForTest,
  sendPillFlashMessage,
  sendPillOutcome,
  sendPillPhase,
  sendPillStageText,
  syncPillVisibility,
} from "./overlay.utils";

/** Lets the pill command queue reach the IPC call it chains onto. */
const flushPillQueue = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

const lastPayload = (): Record<string, unknown> => {
  const call = mocks.invoke.mock.calls.at(-1);
  expect(call?.[0]).toBe("deliver_pill_outcome");
  return JSON.parse(String(call?.[1]?.payload)) as Record<string, unknown>;
};

describe("sendPillFlashMessage", () => {
  beforeEach(() => {
    mocks.invoke.mockClear();
    mocks.invoke.mockResolvedValue(undefined);
  });

  it("sends flash severity and duration through the serialized native toast queue", async () => {
    sendPillFlashMessage("Unconfirmed", {
      toastType: "error",
      duration: 8000,
    });
    // A later queued command resolves only once the flash has run.
    await showToast({ message: "Next" });
    const payloads = mocks.invoke.mock.calls.map(([, args]) =>
      JSON.parse(args.payload),
    );
    expect(payloads).toHaveLength(2);
    expect(payloads[0]).toMatchObject({
      type: "toast",
      message: "Unconfirmed",
      toast_type: "error",
      duration: 8,
    });
    expect(payloads[1]).toMatchObject({
      type: "toast",
      message: "Next",
      toast_type: "info",
    });
  });
});

describe("sendPillOutcome", () => {
  beforeEach(() => {
    mocks.invoke.mockClear();
    mocks.warningMock.mockClear();
    mocks.invoke.mockResolvedValue(undefined);
    resetPillOutcomeSequenceForTest();
  });

  it("rejects when the pill cannot take the outcome, so the caller can fall back", async () => {
    mocks.invoke.mockRejectedValue(new Error("no pill window"));

    await expect(
      sendPillOutcome({ text: "Saved for retry", tone: "success" }),
    ).rejects.toThrow("no pill window");
  });

  it("sends an outcome message the native pill parses", async () => {
    sendPillOutcome({ text: "Saved for retry", tone: "success" });
    await flushPillQueue();

    expect(lastPayload()).toEqual({
      type: "outcome",
      text: "Saved for retry",
      tone: "success",
      duration_ms: PILL_OUTCOME_DEFAULT_MS,
      seq: expect.any(Number),
    });
  });

  it("defaults the tone to info so a caller can omit it", async () => {
    sendPillOutcome({ text: "Connection unavailable" });
    await flushPillQueue();
    expect(lastPayload().tone).toBe("info");
  });

  it("caps the duration at the window the pill enforces", async () => {
    sendPillOutcome({
      text: "Audio not saved",
      tone: "error",
      durationMs: 60_000,
    });
    await flushPillQueue();
    expect(lastPayload().duration_ms).toBe(PILL_OUTCOME_MAX_MS);
  });

  it("floors the duration at the window the pill enforces", async () => {
    sendPillOutcome({ text: "Saved for retry", durationMs: 10 });
    await flushPillQueue();
    expect(lastPayload().duration_ms).toBe(PILL_OUTCOME_MIN_MS);
  });

  it("falls back to the default duration when the value is not finite", async () => {
    sendPillOutcome({ text: "Audio not saved", durationMs: Number.NaN });
    await flushPillQueue();
    expect(lastPayload().duration_ms).toBe(PILL_OUTCOME_DEFAULT_MS);
  });

  it("numbers each outcome so a late one can be dropped", async () => {
    sendPillOutcome({ text: "first" });
    await flushPillQueue();
    const first = lastPayload().seq as number;
    sendPillOutcome({ text: "second" });
    await flushPillQueue();
    expect(lastPayload().seq as number).toBeGreaterThan(first);
  });

  it("keeps numbering past a page reload, so the pill accepts the next outcome", async () => {
    sendPillOutcome({ text: "before reload" });
    await flushPillQueue();
    const before = lastPayload().seq as number;

    // A backup restore reloads the page. The pill keeps the number it applied,
    // so the fresh page must not start below it.
    vi.resetModules();
    const reloaded = await import("./overlay.utils");
    reloaded.sendPillOutcome({ text: "after reload" });
    await flushPillQueue();
    expect(lastPayload().seq as number).toBeGreaterThanOrEqual(before);
  });

  it("numbers past a mark the clock has stepped back under", async () => {
    // A reload after a clock correction, a suspend or a manual change: the pill
    // holds a number from the earlier reading, and the fresh page must not hand
    // it something lower.
    const future = Date.now() + 60_000;
    globalThis.localStorage.setItem(
      "mausvoice.pill-outcome-sequence",
      String(future),
    );
    vi.resetModules();
    const reloaded = await import("./overlay.utils");
    reloaded.sendPillOutcome({ text: "after a clock change" });
    await flushPillQueue();
    expect(lastPayload().seq as number).toBeGreaterThan(future);
  });

  it("drops an outcome whose recording no longer owns the pill", async () => {
    sendPillOutcome({ text: "Saved for retry" }, () => false);
    await flushPillQueue();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("shows an outcome while its recording still owns the pill", async () => {
    sendPillOutcome({ text: "Saved for retry" }, () => true);
    await flushPillQueue();
    expect(lastPayload().text).toBe("Saved for retry");
  });

  it("reports a dropped outcome so the caller can use another surface", async () => {
    const sent = sendPillOutcome({ text: "Saved for retry" }, () => false);
    await flushPillQueue();

    await expect(sent).resolves.toBe(false);
  });

  it("reports a delivered outcome as delivered", async () => {
    const sent = sendPillOutcome({ text: "Saved for retry" }, () => true);

    await expect(sent).resolves.toBe(true);
  });

  it("hands a failed IPC to the caller instead of swallowing it", async () => {
    mocks.invoke.mockRejectedValueOnce(new Error("no pill window"));
    const sent = sendPillOutcome({ text: "Saved for retry" });

    await expect(sent).rejects.toThrow("no pill window");
  });
});

describe("syncPillVisibility", () => {
  beforeEach(() => {
    mocks.invoke.mockClear();
    mocks.invoke.mockResolvedValue(undefined);
    resetPillVisibilityForTest();
  });

  it("starts at the renderers' own default before anything is sent", () => {
    expect(getPillVisibilitySentToNative()).toBe("while_active");
  });

  it("remembers the value the pill accepted", async () => {
    await syncPillVisibility("hidden");
    expect(mocks.invoke).toHaveBeenCalledWith("set_pill_visibility", {
      visibility: "hidden",
    });
    expect(getPillVisibilitySentToNative()).toBe("hidden");
  });

  it("records the value before the write lands, so routing sees the new one", async () => {
    let resolveWrite: () => void = () => undefined;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    const writing = syncPillVisibility("hidden");
    expect(getPillVisibilitySentToNative()).toBe("hidden");

    resolveWrite();
    await writing;
    expect(getPillVisibilitySentToNative()).toBe("hidden");
  });

  it("keeps the last accepted value when the write fails", async () => {
    await syncPillVisibility("hidden");
    mocks.invoke.mockRejectedValueOnce(new Error("no overlay"));

    await expect(syncPillVisibility("persistent")).rejects.toThrow(
      "no overlay",
    );
    expect(getPillVisibilitySentToNative()).toBe("hidden");
  });

  it("does not undo a newer accepted value when an older write fails", async () => {
    let failOlder: (error: Error) => void = () => undefined;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          failOlder = reject;
        }),
    );

    const older = syncPillVisibility("persistent");
    await syncPillVisibility("hidden");
    failOlder(new Error("no overlay"));

    await expect(older).rejects.toThrow("no overlay");
    expect(getPillVisibilitySentToNative()).toBe("hidden");
  });

  it("keeps the newest accepted value when an older write resolves late", async () => {
    let resolveOlder: () => void = () => undefined;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveOlder = resolve;
        }),
    );

    const older = syncPillVisibility("persistent");
    await syncPillVisibility("hidden");
    resolveOlder();
    await older;

    mocks.invoke.mockRejectedValueOnce(new Error("no overlay"));
    await expect(syncPillVisibility("while_active")).rejects.toThrow(
      "no overlay",
    );
    expect(getPillVisibilitySentToNative()).toBe("hidden");
  });

  it("restores an older success that lands after the newest write fails", async () => {
    let resolveOlder: () => void = () => undefined;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveOlder = resolve;
        }),
    );

    const older = syncPillVisibility("persistent");
    mocks.invoke.mockRejectedValueOnce(new Error("no overlay"));
    await expect(syncPillVisibility("hidden")).rejects.toThrow("no overlay");

    resolveOlder();
    await older;
    expect(getPillVisibilitySentToNative()).toBe("persistent");
  });

  it("follows a mid-flight success after the newest write already failed", async () => {
    let resolveOldest: () => void = () => undefined;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveOldest = resolve;
        }),
    );
    const oldest = syncPillVisibility("persistent");

    let resolveMiddle: () => void = () => undefined;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveMiddle = resolve;
        }),
    );
    const middle = syncPillVisibility("hidden");

    mocks.invoke.mockRejectedValueOnce(new Error("no overlay"));
    await expect(syncPillVisibility("while_active")).rejects.toThrow(
      "no overlay",
    );

    resolveMiddle();
    await middle;
    expect(getPillVisibilitySentToNative()).toBe("hidden");

    resolveOldest();
    await oldest;
    expect(getPillVisibilitySentToNative()).toBe("hidden");
  });

  it("restores the accepted value as soon as the newest write fails", async () => {
    await syncPillVisibility("hidden");
    let resolveOlder: () => void = () => undefined;
    mocks.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveOlder = resolve;
        }),
    );

    const older = syncPillVisibility("persistent");
    mocks.invoke.mockRejectedValueOnce(new Error("no overlay"));
    await expect(syncPillVisibility("while_active")).rejects.toThrow(
      "no overlay",
    );
    expect(getPillVisibilitySentToNative()).toBe("hidden");

    resolveOlder();
    await older;
    expect(getPillVisibilitySentToNative()).toBe("persistent");
  });
});

describe("sendPillPhase", () => {
  beforeEach(() => {
    mocks.invoke.mockClear();
    mocks.invoke.mockResolvedValue(undefined);
  });

  const stageTexts = (): string[] =>
    mocks.invoke.mock.calls
      .filter(([command]) => command === "sync_native_pill_assistant")
      .map(([, args]) => JSON.parse(String(args?.payload)) as { type: string })
      .filter((payload) => payload.type === "stage_text")
      .map((payload) => String((payload as { text?: string }).text));

  it("names the phase in the IPC it writes", async () => {
    await sendPillPhase("recording");
    expect(mocks.invoke).toHaveBeenCalledWith("set_phase", {
      phase: "recording",
    });
  });

  it("paints the stop label at once once the pill has left loading", async () => {
    sendPillStageText(null);
    mocks.invoke.mockClear();
    sendPillStageText("Starting");
    await sendPillPhase("recording");
    sendPillStageText("Finalizing audio");
    expect(stageTexts()).toEqual(["Starting", "Finalizing audio"]);
  });

  it("keeps the label window while the pill stays in loading", async () => {
    sendPillStageText(null);
    mocks.invoke.mockClear();
    sendPillStageText("Waiting for the model");
    sendPillStageText("Still waiting");
    await sendPillPhase("loading");
    expect(stageTexts()).toEqual(["Waiting for the model"]);
  });
});
