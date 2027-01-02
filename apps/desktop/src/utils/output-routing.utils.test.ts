import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  insertLocalTranscriptOutputViaPaste,
  insertLocalTranscriptOutputViaTyping,
  drainDictationBacklog,
  OutputDeliveryError,
  resolveInsertionMethod,
  routeTranscriptOutput,
  TypingDeliveryError,
} from "./output-routing.utils";

const {
  invokeMock,
  reviewTranscriptBeforeInsertMock,
  beginClipboardFallbackOutputMock,
  completeClipboardFallbackOutputMock,
  showClipboardFallbackNotificationMock,
} = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  reviewTranscriptBeforeInsertMock: vi.fn(),
  beginClipboardFallbackOutputMock: vi.fn(),
  completeClipboardFallbackOutputMock: vi.fn(() => true),
  showClipboardFallbackNotificationMock: vi.fn(
    (_text: string, _outputGeneration: number) => Promise.resolve(),
  ),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});

const { getAppStateMock, getPrefsMock, produceAppStateMock } = vi.hoisted(
  () => ({
    getAppStateMock: vi.fn(),
    getPrefsMock: vi.fn(),
    produceAppStateMock: vi.fn(),
  }),
);
vi.mock("../store", () => ({
  getAppState: getAppStateMock,
  // beginEditWatch clears any pending auto-learn proposal through the store.
  produceAppState: produceAppStateMock,
}));
const { beginEditWatchMock, supersedeEditWatchMock } = vi.hoisted(() => ({
  beginEditWatchMock: vi.fn(),
  supersedeEditWatchMock: vi.fn(),
}));

vi.mock("../actions/edit-watch.actions", () => ({
  beginEditWatch: beginEditWatchMock,
  supersedeEditWatch: supersedeEditWatchMock,
}));

vi.mock("./user.utils", () => ({
  getMyUserPreferences: getPrefsMock,
}));

vi.mock("./log.utils", () => ({
  getLogger: () => ({
    info: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    verbose: vi.fn(),
  }),
}));

vi.mock("../actions/clipboard-fallback.actions", () => ({
  beginClipboardFallbackOutput: beginClipboardFallbackOutputMock,
  completeClipboardFallbackOutput: completeClipboardFallbackOutputMock,
  showClipboardFallbackNotification: showClipboardFallbackNotificationMock,
}));
vi.mock("./overlay.utils", () => ({
  sendPillStageText: vi.fn(),
}));
vi.mock("../actions/pill-review.actions", () => ({
  reviewTranscriptBeforeInsert: reviewTranscriptBeforeInsertMock,
}));

vi.mock("../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: (descriptor: { defaultMessage: string }) =>
      descriptor.defaultMessage,
  }),
}));

describe("resolveInsertionMethod", () => {
  it("prefers app override, then user preference, then paste", () => {
    expect(
      resolveInsertionMethod(
        { insertionMethod: "type" },
        { insertionMethod: "paste" },
      ),
    ).toBe("type");
    expect(resolveInsertionMethod(null, { insertionMethod: "type" })).toBe(
      "type",
    );
    expect(resolveInsertionMethod(null, null)).toBe("paste");
  });
});

describe("routeTranscriptOutput hands-free delay", () => {
  const baseState = {
    appTargetById: {},
    supportsPasteKeybinds: "none",
  };

  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    reviewTranscriptBeforeInsertMock.mockReset();
    beginEditWatchMock.mockReset();
    supersedeEditWatchMock.mockReset();
    beginClipboardFallbackOutputMock.mockReset();
    completeClipboardFallbackOutputMock.mockReset().mockReturnValue(true);
    let outputGeneration = 0;
    beginClipboardFallbackOutputMock.mockImplementation(
      () => ++outputGeneration,
    );
    showClipboardFallbackNotificationMock.mockReset();
    showClipboardFallbackNotificationMock.mockResolvedValue(undefined);
    invokeMock.mockResolvedValue("pasted");
    getAppStateMock.mockReturnValue(baseState);
    getPrefsMock.mockReturnValue({
      insertionMethod: "paste",
      typingSpeedMs: 5,
      handsFreeDelayMs: 3000,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("waits for the configured delay before pasting a final transcript", async () => {
    const routing = routeTranscriptOutput({
      text: "final words",
      mode: "dictation",
      currentAppId: null,
    });

    await vi.advanceTimersByTimeAsync(2999);
    expect(invokeMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await routing;
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock.mock.calls[0][0]).toBe("paste");
    expect(invokeMock.mock.calls[0][1]).toMatchObject({
      text: expect.stringContaining("final words"),
      keybind: null,
    });
  });

  it("pastes realtime interim segments immediately, bypassing the delay", async () => {
    const routing = routeTranscriptOutput({
      text: "interim ",
      mode: "dictation",
      currentAppId: null,
      isInterim: true,
    });

    // Not a single timer tick is needed: interim delivery must not wait.
    await routing;
    expect(vi.getTimerCount()).toBe(0);
    expect(invokeMock).toHaveBeenCalledWith("paste", {
      text: "interim ",
      keybind: null,
    });
    expect(showClipboardFallbackNotificationMock).not.toHaveBeenCalled();
  });

  it("drops a final transcript cancelled during the hands-free delay", async () => {
    // The caller checks cancellation before it routes; the delay is the widest
    // window after that check. Typing here would deliver text the user
    // cancelled, and the native cancel had nothing to stop because typing had
    // not begun.
    let cancelled = false;
    const routing = routeTranscriptOutput({
      text: "final words",
      mode: "dictation",
      currentAppId: null,
      isCancelled: () => cancelled,
    });

    await vi.advanceTimersByTimeAsync(1000);
    cancelled = true;
    await vi.advanceTimersByTimeAsync(2000);

    await expect(routing).resolves.toEqual({
      delivered: false,
      remote: false,
      deliveredText: null,
    });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("still delivers a delayed transcript that was never cancelled", async () => {
    const routing = routeTranscriptOutput({
      text: "final words",
      mode: "dictation",
      currentAppId: null,
      isCancelled: () => false,
    });

    await vi.advanceTimersByTimeAsync(3000);
    await routing;

    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("delivers nothing when the review is cancelled", async () => {
    getPrefsMock.mockReturnValue({
      insertionMethod: "paste",
      reviewBeforeInsert: true,
    });
    reviewTranscriptBeforeInsertMock.mockResolvedValue(null);

    await expect(
      routeTranscriptOutput({
        text: "post-processed transcript ",
        mode: "dictation",
        currentAppId: null,
      }),
    ).resolves.toEqual({
      delivered: false,
      remote: false,
      deliveredText: null,
    });
    expect(invokeMock).not.toHaveBeenCalled();
    expect(completeClipboardFallbackOutputMock).not.toHaveBeenCalled();
  });

  it("returns the edited review text after it reaches the target", async () => {
    getPrefsMock.mockReturnValue({
      insertionMethod: "paste",
      reviewBeforeInsert: true,
    });
    reviewTranscriptBeforeInsertMock.mockResolvedValue("edited transcript");

    await expect(
      routeTranscriptOutput({
        text: "post-processed transcript ",
        mode: "dictation",
        currentAppId: null,
      }),
    ).resolves.toEqual({
      delivered: true,
      remote: false,
      deliveredText: "edited transcript",
    });
    expect(invokeMock).toHaveBeenCalledWith("paste", {
      text: "edited transcript",
      keybind: null,
    });
  });

  it("drops an older delayed transcript when a newer transcript completes", async () => {
    const olderRouting = routeTranscriptOutput({
      text: "older words",
      mode: "dictation",
      currentAppId: null,
    });
    const newerRouting = routeTranscriptOutput({
      text: "newer words",
      mode: "dictation",
      currentAppId: null,
    });

    await vi.advanceTimersByTimeAsync(3000);

    await expect(olderRouting).resolves.toEqual({
      delivered: false,
      remote: false,
      deliveredText: null,
    });
    await expect(newerRouting).resolves.toEqual({
      delivered: true,
      remote: false,
      deliveredText: "newer words",
    });
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("paste", {
      text: "newer words",
      keybind: null,
    });
  });

  it("lets a newer remote delivery cancel an older delayed local transcript", async () => {
    const olderRouting = routeTranscriptOutput({
      text: "older local words",
      mode: "dictation",
      currentAppId: null,
    });

    getPrefsMock.mockReturnValue({
      remoteOutputEnabled: true,
      remoteTargetDeviceId: "remote-device",
    });
    const newerRouting = routeTranscriptOutput({
      text: "newer remote words",
      mode: "dictation",
      currentAppId: null,
    });

    await newerRouting;
    await vi.advanceTimersByTimeAsync(3000);

    await expect(olderRouting).resolves.toEqual({
      delivered: false,
      remote: false,
      deliveredText: null,
    });
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith(
      "remote_sender_deliver_final_text",
      {
        args: {
          targetDeviceId: "remote-device",
          text: "newer remote words",
          mode: "dictation",
        },
      },
    );
    expect(showClipboardFallbackNotificationMock).not.toHaveBeenCalled();
  });
});

describe("paste clipboard fallback notification", () => {
  const baseState = {
    appTargetById: {},
    supportsPasteKeybinds: "none",
    dictationBacklog: [],
    dictationBacklogNonce: 0,
  };

  beforeEach(() => {
    invokeMock.mockReset();
    beginClipboardFallbackOutputMock.mockReset();
    completeClipboardFallbackOutputMock.mockReset().mockReturnValue(true);
    let outputGeneration = 0;
    beginClipboardFallbackOutputMock.mockImplementation(
      () => ++outputGeneration,
    );
    showClipboardFallbackNotificationMock.mockReset();
    showClipboardFallbackNotificationMock.mockResolvedValue(undefined);
    invokeMock.mockResolvedValue("pasted");
    getAppStateMock.mockReturnValue(baseState);
    getPrefsMock.mockReturnValue({
      insertionMethod: "paste",
      handsFreeDelayMs: 0,
      remoteOutputEnabled: false,
      remoteTargetDeviceId: null,
    });
  });

  it("shows Copy only after the native non-editable fallback succeeded", async () => {
    invokeMock.mockResolvedValueOnce("copied_to_clipboard");

    await expect(
      insertLocalTranscriptOutputViaPaste(
        "  exact text\n  second line  ",
        null,
      ),
    ).resolves.toBe("copied_to_clipboard");

    expect(invokeMock).toHaveBeenCalledWith("paste", {
      text: "exact text\nsecond line  ",
      keybind: null,
    });
    expect(showClipboardFallbackNotificationMock).toHaveBeenCalledWith(
      "exact text\nsecond line  ",
      1,
    );
  });

  it("serializes overlapping paste commands in request order", async () => {
    let releaseFirst!: (outcome: string) => void;
    invokeMock.mockImplementation((command: string, args: { text: string }) => {
      expect(command).toBe("paste");
      if (args.text === "older output") {
        return new Promise<string>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve("pasted");
    });

    const first = insertLocalTranscriptOutputViaPaste("older output", null);
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    const second = insertLocalTranscriptOutputViaPaste("newer output", null);
    await Promise.resolve();
    expect(invokeMock).toHaveBeenCalledTimes(1);

    releaseFirst("pasted");
    await Promise.all([first, second]);
    expect(invokeMock.mock.calls.map(([, args]) => args)).toEqual([
      { text: "older output", keybind: null },
      { text: "newer output", keybind: null },
    ]);
  });

  it("skips a paste cancelled while it waited in the clipboard queue", async () => {
    // The router's checks run before this write joins the shared clipboard
    // queue. A cancel that lands behind an earlier write is not seen by them,
    // and without the recheck the cancelled text reaches the field.
    let releaseFirst!: (outcome: string) => void;
    invokeMock.mockImplementation((command: string, args: { text: string }) => {
      expect(command).toBe("paste");
      if (args.text === "the earlier paste") {
        return new Promise<string>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve("pasted");
    });
    let cancelled = false;

    const first = insertLocalTranscriptOutputViaPaste(
      "the earlier paste",
      null,
    );
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    const second = insertLocalTranscriptOutputViaPaste(
      "words the user withdrew",
      null,
      false,
      undefined,
      () => cancelled,
    );
    await Promise.resolve();
    cancelled = true;

    releaseFirst("pasted");
    await first;

    await expect(second).resolves.toBe("cancelled_before_start");
    expect(invokeMock.mock.calls.map(([, args]) => args)).toEqual([
      { text: "the earlier paste", keybind: null },
    ]);
  });

  it("pastes normally when the queued write is not cancelled", async () => {
    // The control: the same wait, without a cancel, still reaches the field.
    let releaseFirst!: (outcome: string) => void;
    invokeMock.mockImplementation((command: string, args: { text: string }) => {
      expect(command).toBe("paste");
      if (args.text === "the first paste") {
        return new Promise<string>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return Promise.resolve("pasted");
    });

    const first = insertLocalTranscriptOutputViaPaste("the first paste", null);
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));
    const second = insertLocalTranscriptOutputViaPaste(
      "the second paste",
      null,
      false,
      undefined,
      () => false,
    );

    releaseFirst("pasted");
    await first;

    await expect(second).resolves.toBe("pasted");
  });

  it("keeps editable and unknown-target native paste outcomes notification-free", async () => {
    // The native paste command treats an Unknown target as the ordinary paste
    // path; only a successful NotEditable clipboard write has its own outcome.
    await expect(
      insertLocalTranscriptOutputViaPaste("editable or unknown target", null),
    ).resolves.toBe("pasted");

    expect(invokeMock).toHaveBeenCalledWith("paste", {
      text: "editable or unknown target",
      keybind: null,
    });
    expect(showClipboardFallbackNotificationMock).not.toHaveBeenCalled();
  });

  it("does not claim success if the native clipboard write fails", async () => {
    invokeMock.mockRejectedValueOnce(new Error("clipboard unavailable"));

    await expect(
      insertLocalTranscriptOutputViaPaste("not copied", null),
    ).rejects.toThrow("clipboard unavailable");

    expect(showClipboardFallbackNotificationMock).not.toHaveBeenCalled();
  });

  it("does not show a fallback toast for interim output", async () => {
    invokeMock.mockResolvedValueOnce("copied_to_clipboard");

    await expect(
      insertLocalTranscriptOutputViaPaste("interim words", null, true),
    ).resolves.toBe("copied_to_clipboard");

    expect(showClipboardFallbackNotificationMock).not.toHaveBeenCalled();
  });

  it("notifies once when a streamed backlog is copied at finalization", async () => {
    const state = {
      ...baseState,
      dictationBacklog: ["streamed segment"],
      dictationBacklogNonce: 3,
    };
    getAppStateMock.mockReturnValue(state);
    produceAppStateMock.mockImplementation((fn) => fn(state));
    invokeMock.mockResolvedValueOnce("copied_to_clipboard");

    await expect(drainDictationBacklog()).resolves.toEqual({
      delivered: true,
      copiedToClipboard: true,
    });

    expect(invokeMock).toHaveBeenCalledWith("paste", {
      text: "streamed segment ",
      keybind: null,
    });
    expect(showClipboardFallbackNotificationMock).toHaveBeenCalledOnce();
    expect(showClipboardFallbackNotificationMock).toHaveBeenCalledWith(
      "streamed segment ",
      1,
    );
    expect(state.dictationBacklog).toEqual([]);
  });
});

type Listener = (event?: { key?: string }) => void;

function installWindowMock() {
  const listeners = new Map<string, Set<Listener>>();
  const windowMock = {
    addEventListener: (type: string, listener: Listener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: Listener) => {
      listeners.get(type)?.delete(listener);
    },
    dispatch: (type: string, event?: { key?: string }) => {
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: windowMock,
  });
  return windowMock;
}

/** Holds `simulate_type` open so a test can cancel it mid-session. */
function stallSimulatedTyping() {
  let resolveType: () => void = () => {};
  invokeMock.mockImplementation((cmd: string) => {
    if (cmd !== "simulate_type") return Promise.resolve(undefined);
    return new Promise<void>((resolve) => {
      resolveType = resolve;
    });
  });
  return () => resolveType();
}

describe("insertLocalTranscriptOutputViaTyping", () => {
  let windowMock: ReturnType<typeof installWindowMock>;

  beforeEach(() => {
    invokeMock.mockReset();
    windowMock = installWindowMock();
  });

  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("cancels the live session on blur without a typing id", async () => {
    const finishTyping = stallSimulatedTyping();

    const typing = insertLocalTranscriptOutputViaTyping("hello", 5);
    await Promise.resolve();

    windowMock.dispatch("blur");

    expect(invokeMock).toHaveBeenCalledWith("cancel_typing");
    const cancelCall = invokeMock.mock.calls.find(
      ([cmd]) => cmd === "cancel_typing",
    );
    expect(cancelCall).toEqual(["cancel_typing"]);

    finishTyping();
    await typing;
  });

  it("cancels on Escape and does not pass a session id", async () => {
    const finishTyping = stallSimulatedTyping();

    const typing = insertLocalTranscriptOutputViaTyping("hello", 5);
    await Promise.resolve();

    windowMock.dispatch("keydown", { key: "Escape" });

    expect(invokeMock).toHaveBeenCalledWith("cancel_typing");
    finishTyping();
    await typing;
  });

  it("wraps a failed simulate_type in a typed delivery error", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "simulate_type") {
        return Promise.reject("could not type character at position 1");
      }
      return Promise.resolve(undefined);
    });

    await expect(
      insertLocalTranscriptOutputViaTyping("AB", 5),
    ).rejects.toBeInstanceOf(TypingDeliveryError);
  });
});

describe("paste failures that a retry would duplicate", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("reports a partial typing paste as a typed delivery error", async () => {
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "paste") {
        return Promise.reject({
          kind: "partial_typing",
          detail: "clipboard paste failed (denied) and typing it did not",
        });
      }
      return Promise.resolve(undefined);
    });

    // The command typed a prefix before it stopped, so the caller must treat
    // the segment as partly delivered and not send it again.
    await expect(
      insertLocalTranscriptOutputViaPaste("AB", null),
    ).rejects.toBeInstanceOf(TypingDeliveryError);
  });

  it("leaves a paste that delivered nothing as a retryable failure", async () => {
    const refusal = { kind: "nothing_delivered", detail: "paste blocked" };
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "paste") return Promise.reject(refusal);
      return Promise.resolve(undefined);
    });

    // Nothing reached the field, so the text stays in the backlog for the next
    // drain and the error must not look like a partial delivery.
    await expect(insertLocalTranscriptOutputViaPaste("AB", null)).rejects.toBe(
      refusal,
    );
  });
});

describe("simulated typing route hooks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    beginClipboardFallbackOutputMock.mockReset();
    completeClipboardFallbackOutputMock.mockReset().mockReturnValue(true);
    let outputGeneration = 0;
    beginClipboardFallbackOutputMock.mockImplementation(
      () => ++outputGeneration,
    );
    showClipboardFallbackNotificationMock.mockReset();
    showClipboardFallbackNotificationMock.mockResolvedValue(undefined);
    produceAppStateMock.mockReset();
    getAppStateMock.mockReturnValue({
      appTargetById: {},
      supportsPasteKeybinds: "none",
    });
    getPrefsMock.mockReturnValue({
      insertionMethod: "type",
      typingSpeedMs: 5,
      handsFreeDelayMs: 500,
      remoteOutputEnabled: false,
      remoteTargetDeviceId: null,
    });
    installWindowMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { window?: unknown }).window;
  });

  it("reports an interim cancelled before typing as undelivered", async () => {
    invokeMock.mockResolvedValue("cancelled_before_start");
    await expect(
      routeTranscriptOutput({
        text: "interim words",
        mode: "dictation",
        currentAppId: null,
        isInterim: true,
      }),
    ).resolves.toEqual({
      delivered: false,
      remote: false,
      deliveredText: null,
    });
  });

  it("does not clear the backlog when typing was cancelled before it started", async () => {
    const state = {
      appTargetById: {},
      supportsPasteKeybinds: "none",
      dictationBacklog: ["earlier"],
      dictationBacklogNonce: 7,
    };
    getAppStateMock.mockReturnValue(state);
    produceAppStateMock.mockImplementation((fn) => fn(state));
    invokeMock.mockResolvedValue("cancelled_before_start");
    const { drainDictationBacklog } = await import("./output-routing.utils");
    await expect(drainDictationBacklog("later")).resolves.toEqual({
      delivered: false,
      copiedToClipboard: false,
    });
    expect(state.dictationBacklog).toEqual(["earlier"]);
  });

  it("announces the pending typing route before delays and settles after native typing", async () => {
    let finishTyping: (() => void) | undefined;
    invokeMock.mockImplementation((command: string) => {
      if (command === "simulate_type") {
        return new Promise<void>((resolve) => {
          finishTyping = resolve;
        });
      }
      return Promise.resolve();
    });
    const onStart = vi.fn();
    const onEnd = vi.fn();

    const routing = routeTranscriptOutput(
      { text: "long transcript", mode: "dictation", currentAppId: null },
      null,
      {
        onSimulatedTypingStart: onStart,
        onSimulatedTypingEnd: onEnd,
      },
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(onStart).toHaveBeenCalledOnce();
    expect(onEnd).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(invokeMock).toHaveBeenCalledWith("simulate_type", {
      text: "long transcript",
      delayMs: 5,
    });
    expect(onEnd).not.toHaveBeenCalled();

    finishTyping?.();
    await expect(routing).resolves.toMatchObject({ delivered: true });
    expect(onEnd).toHaveBeenCalledOnce();
    expect(showClipboardFallbackNotificationMock).not.toHaveBeenCalled();
  });

  it("settles the typing hook even when native delivery rejects", async () => {
    invokeMock.mockRejectedValueOnce(new Error("native typing failed"));
    const onStart = vi.fn();
    const onEnd = vi.fn();
    const routing = routeTranscriptOutput(
      { text: "failed transcript", mode: "dictation", currentAppId: null },
      null,
      {
        onSimulatedTypingStart: onStart,
        onSimulatedTypingEnd: onEnd,
      },
    );
    const rejection = expect(routing).rejects.toThrow("native typing failed");

    await vi.advanceTimersByTimeAsync(500);
    await rejection;
    expect(onStart).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenCalledOnce();
  });
});

/**
 * The prelude both final-insertion cases need: one route, cleared labels and a
 * pinned preference set, so the case itself only states what it asserts.
 */
async function prepareFinalInsertion(remote: boolean) {
  const { sendPillStageText } = await import("./overlay.utils");
  const { startPipelineTrace } = await import("./pipeline-trace");
  vi.mocked(sendPillStageText).mockClear();
  getAppStateMock.mockReturnValue({
    appTargetById: {},
    supportsPasteKeybinds: "none",
  });
  getPrefsMock.mockReturnValue({
    remoteOutputEnabled: remote,
    remoteTargetDeviceId: "target",
    handsFreeDelayMs: 0,
  });
  return { sendPillStageText, startPipelineTrace };
}

describe("final insertion stage", () => {
  beforeEach(() => {
    beginClipboardFallbackOutputMock.mockReset();
    completeClipboardFallbackOutputMock.mockReset().mockReturnValue(true);
    let outputGeneration = 0;
    beginClipboardFallbackOutputMock.mockImplementation(
      () => ++outputGeneration,
    );
  });

  it.each([false, true])(
    "announces before delivery and marks completion (remote=%s)",
    async (remote) => {
      const { sendPillStageText, startPipelineTrace } =
        await prepareFinalInsertion(remote);
      const trace = startPipelineTrace();
      invokeMock.mockImplementation(() => {
        expect(sendPillStageText).toHaveBeenCalledWith("Inserting");
        expect(trace.marks.inserted).toBeUndefined();
        return Promise.resolve("pasted");
      });
      const result = await routeTranscriptOutput(
        { text: "final", mode: "dictation", currentAppId: null },
        trace,
      );
      expect(result.delivered).toBe(true);
      expect(completeClipboardFallbackOutputMock).toHaveBeenCalledWith(1);
      expect(trace.marks.inserted).toEqual(expect.any(Number));
    },
  );
  it.each([false, true])(
    "does not announce/mark interim output or mark a failed delivery (remote=%s)",
    async (remote) => {
      const { sendPillStageText, startPipelineTrace } =
        await prepareFinalInsertion(remote);
      invokeMock.mockResolvedValue("pasted");
      const trace = startPipelineTrace();
      await routeTranscriptOutput(
        {
          text: "interim",
          mode: "dictation",
          currentAppId: null,
          isInterim: true,
        },
        trace,
      );
      expect(sendPillStageText).not.toHaveBeenCalled();
      expect(trace.marks.inserted).toBeUndefined();
      invokeMock.mockRejectedValueOnce(new Error("delivery failed"));
      await expect(
        routeTranscriptOutput(
          { text: "final", mode: "dictation", currentAppId: null },
          trace,
        ),
      ).rejects.toThrow("delivery failed");
      expect(completeClipboardFallbackOutputMock).not.toHaveBeenCalled();
      expect(sendPillStageText).toHaveBeenCalledWith("Inserting");
      expect(trace.marks.inserted).toBeUndefined();
    },
  );

  it("announces Inserting before the hands-free delay and skips marking inserted if superseded", async () => {
    vi.useFakeTimers();
    try {
      const { sendPillStageText } = await import("./overlay.utils");
      const { startPipelineTrace } = await import("./pipeline-trace");
      vi.mocked(sendPillStageText).mockClear();
      getAppStateMock.mockReturnValue({
        appTargetById: {},
        supportsPasteKeybinds: "none",
      });
      getPrefsMock.mockReturnValue({
        remoteOutputEnabled: false,
        remoteTargetDeviceId: null,
        handsFreeDelayMs: 500,
      });
      invokeMock.mockResolvedValue("pasted");

      const firstTrace = startPipelineTrace();
      const firstPromise = routeTranscriptOutput(
        { text: "first", mode: "dictation", currentAppId: null },
        firstTrace,
      );

      // "Inserting" must already be on the pill while the hands-free delay is counting down.
      await vi.advanceTimersByTimeAsync(100);
      expect(sendPillStageText).toHaveBeenCalledWith("Inserting");
      expect(firstTrace.marks.inserted).toBeUndefined();

      // Supersede the first session with a second one before the delay finishes.
      const secondTrace = startPipelineTrace();
      const secondPromise = routeTranscriptOutput(
        { text: "second", mode: "dictation", currentAppId: null },
        secondTrace,
      );

      await vi.advanceTimersByTimeAsync(600);
      const [firstResult, secondResult] = await Promise.all([
        firstPromise,
        secondPromise,
      ]);

      expect(firstResult.delivered).toBe(false);
      expect(firstTrace.marks.inserted).toBeUndefined();
      expect(secondResult.delivered).toBe(true);
      expect(secondTrace.marks.inserted).toEqual(expect.any(Number));
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * The backlog is shared app state, but it is not shared between utterances: a
 * stop releases the pill while its own text may still be waiting to be pasted,
 * so a second take can start before the first has delivered. These checks pin
 * the lease that keeps one take from delivering -- or discarding -- another's.
 */
describe("dictation backlog lease", () => {
  beforeEach(() => {
    produceAppStateMock.mockReset();
    invokeMock.mockReset();
  });

  const installBacklog = (initial: string[] = []) => {
    const state: {
      appTargetById: Record<string, never>;
      supportsPasteKeybinds: string;
      dictationBacklog: string[];
      dictationBacklogNonce: number;
      dictationBacklogOwner: string | null;
    } = {
      appTargetById: {},
      supportsPasteKeybinds: "none",
      dictationBacklog: initial,
      dictationBacklogNonce: 1,
      dictationBacklogOwner: null,
    };
    // The same object for reads and writes: a claim or release mutates the
    // buffer and the nonce, and a later read has to see that.
    getAppStateMock.mockReturnValue(state);
    produceAppStateMock.mockImplementation((fn) => fn(state));
    return state;
  };

  it("discards another take's leftovers when a new take claims it", async () => {
    const state = installBacklog(["stale words"]);
    const { claimDictationBacklog } = await import("./output-routing.utils");

    claimDictationBacklog("take-2");

    expect(state.dictationBacklog).toEqual([]);
    expect(state.dictationBacklogNonce).toBe(2);
    // The lease is part of the same write as the buffer and the nonce: a reader
    // must never see one without the others.
    expect(state.dictationBacklogOwner).toBe("take-2");
  });

  it("lets only the take that holds the lease read or write the backlog", async () => {
    const state = installBacklog(["loose words"]);
    const {
      claimDictationBacklog,
      ownsDictationBacklog,
      releaseDictationBacklog,
    } = await import("./output-routing.utils");

    // Nobody holds it yet, so any take may claim it.
    expect(ownsDictationBacklog("take-1")).toBe(true);

    claimDictationBacklog("take-1");
    expect(ownsDictationBacklog("take-1")).toBe(true);
    expect(ownsDictationBacklog("take-2")).toBe(false);

    releaseDictationBacklog("take-2");
    expect(state.dictationBacklogOwner).toBe("take-1");

    releaseDictationBacklog("take-1");
    expect(state.dictationBacklogOwner).toBeNull();
    expect(ownsDictationBacklog("take-2")).toBe(true);
  });

  it("keeps the backlog when the same take claims it twice", async () => {
    const state = installBacklog([]);
    const { claimDictationBacklog } = await import("./output-routing.utils");

    claimDictationBacklog("take-1");
    state.dictationBacklog.push("mine", "and mine");
    claimDictationBacklog("take-1");

    expect(state.dictationBacklog).toEqual(["mine", "and mine"]);
  });

  it("skips a backlog paste cancelled while it waited in the clipboard queue", async () => {
    // The drain itself runs inside the take's queued work, but its write joins
    // the shared clipboard queue and can sit behind an earlier one. A cancel
    // that lands during that wait is asked about again, right before the paste.
    installBacklog(["words the user withdrew"]);
    let releaseEarlier!: (outcome: string) => void;
    invokeMock.mockImplementation((command: string, args: { text: string }) => {
      expect(command).toBe("paste");
      if (args.text === "the earlier paste") {
        return new Promise<string>((resolve) => {
          releaseEarlier = resolve;
        });
      }
      return Promise.resolve("pasted");
    });
    let cancelled = false;

    const earlier = insertLocalTranscriptOutputViaPaste(
      "the earlier paste",
      null,
    );
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledTimes(1));

    const drained = drainDictationBacklog(
      undefined,
      null,
      {},
      undefined,
      () => cancelled,
    );
    cancelled = true;
    releaseEarlier("pasted");

    await expect(drained).resolves.toEqual({
      delivered: false,
      copiedToClipboard: false,
    });
    await earlier;
    const pasted = invokeMock.mock.calls
      .filter(([command]) => command === "paste")
      .map(([, args]) => (args as { text: string }).text);
    expect(pasted).toEqual(["the earlier paste"]);
  });

  it("refuses to drain a backlog it does not own", async () => {
    installBacklog(["someone else's words"]);
    const { claimDictationBacklog, drainDictationBacklog } =
      await import("./output-routing.utils");

    claimDictationBacklog("take-1");

    await expect(
      drainDictationBacklog("mine", null, {}, "take-2"),
    ).resolves.toEqual({ delivered: false, copiedToClipboard: false });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("clears the backlog when a typing drain fails partway", async () => {
    // A typing failure can leave part of the combined text in the field, so a
    // later drain must not type the same backlog again.
    const state = installBacklog(["AB"]);
    installWindowMock();
    getPrefsMock.mockReturnValue({ insertionMethod: "type", typingSpeedMs: 0 });
    invokeMock.mockImplementation((cmd: string) =>
      cmd === "simulate_type"
        ? Promise.reject(new Error("injection failed"))
        : Promise.resolve(undefined),
    );

    try {
      await expect(
        drainDictationBacklog(undefined, null, {}, undefined),
      ).rejects.toBeInstanceOf(TypingDeliveryError);
      expect(state.dictationBacklog).toEqual([]);
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it("keeps the backlog when a non-typing drain fails", async () => {
    const state = installBacklog(["keep me"]);
    getPrefsMock.mockReturnValue({
      insertionMethod: "paste",
      typingSpeedMs: 0,
    });
    invokeMock.mockRejectedValue(new Error("paste failed"));

    const failure = drainDictationBacklog(undefined, null, {}, undefined);
    // A paste that never started is reported as an output failure, so the
    // strategy can tell it apart from typing that landed part of the text.
    await expect(failure).rejects.toBeInstanceOf(OutputDeliveryError);
    await expect(failure).rejects.toThrow("paste failed");
    expect(state.dictationBacklog).toEqual(["keep me"]);
  });

  it("lets go of the backlog without clearing a newer owner's text", async () => {
    const state = installBacklog([]);
    const { claimDictationBacklog, releaseDictationBacklog } =
      await import("./output-routing.utils");

    claimDictationBacklog("take-1");
    claimDictationBacklog("take-2");
    state.dictationBacklog.push("take 2 words");
    releaseDictationBacklog("take-1");

    expect(state.dictationBacklog).toEqual(["take 2 words"]);
  });
});

describe("a clipboard-only paste", () => {
  const baseState = {
    appTargetById: {},
    supportsPasteKeybinds: "none",
    dictationBacklog: [],
    dictationBacklogNonce: 0,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    produceAppStateMock.mockReset();
    reviewTranscriptBeforeInsertMock.mockReset();
    beginEditWatchMock.mockReset();
    supersedeEditWatchMock.mockReset();
    beginClipboardFallbackOutputMock.mockReset();
    completeClipboardFallbackOutputMock.mockReset().mockReturnValue(true);
    beginClipboardFallbackOutputMock.mockImplementation(() => 1);
    showClipboardFallbackNotificationMock.mockReset();
    showClipboardFallbackNotificationMock.mockResolvedValue(undefined);
    getAppStateMock.mockReturnValue(baseState);
    getPrefsMock.mockReturnValue({
      insertionMethod: "paste",
      typingSpeedMs: 5,
      handsFreeDelayMs: 3000,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const route = async (): Promise<void> => {
    const routing = routeTranscriptOutput({
      text: "final words",
      mode: "dictation",
      currentAppId: null,
    });
    await vi.advanceTimersByTimeAsync(3000);
    await routing;
  };

  it("does not start an edit watch, because nothing was inserted", async () => {
    invokeMock.mockResolvedValue("copied_to_clipboard");
    await route();
    expect(beginEditWatchMock).not.toHaveBeenCalled();
    // The previous dictation's proposal must not stay answerable.
    expect(supersedeEditWatchMock).toHaveBeenCalledTimes(1);
  });

  it("starts the edit watch after a real paste", async () => {
    invokeMock.mockResolvedValue("pasted");
    await route();
    expect(beginEditWatchMock).toHaveBeenCalledWith("final words");
    expect(supersedeEditWatchMock).not.toHaveBeenCalled();
  });
});
