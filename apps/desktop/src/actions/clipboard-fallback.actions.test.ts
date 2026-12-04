import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeToastActionToken } from "../types/toast.types";

const { createIdMock, errorMock, invokeMock } = vi.hoisted(() => ({
  createIdMock: vi.fn(),
  errorMock: vi.fn(),
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});
vi.mock("../utils/id.utils", () => ({ createId: createIdMock }));
vi.mock("../utils/log.utils", () => ({
  getLogger: () => ({ error: errorMock }),
}));
vi.mock("../i18n/intl", () => ({
  getIntl: () => ({
    formatMessage: (descriptor: { defaultMessage: string }) =>
      descriptor.defaultMessage,
  }),
}));

const {
  CLIPBOARD_FALLBACK_TOAST_DURATION_MS,
  copyClipboardFallbackTranscript,
  handleClipboardFallbackToastAction,
  beginClipboardFallbackOutput,
  completeClipboardFallbackOutput,
  resetClipboardFallbackNotificationForTests,
  showClipboardFallbackNotification,
} = await import("./clipboard-fallback.actions");
const { runClipboardWriteInOrder } =
  await import("../utils/clipboard-write-queue");
const { showToast } = await import("./toast.actions");

type NativeToastPayload = {
  type: string;
  message?: string;
  action?: string | null;
  action_label?: string | null;
  duration?: number;
};

const nativeToastPayloads = (): NativeToastPayload[] =>
  invokeMock.mock.calls
    .filter(([command]) => command === "sync_native_pill_assistant")
    .map(
      ([, args]) =>
        JSON.parse((args as { payload: string }).payload) as NativeToastPayload,
    );

/**
 * The `copy_to_clipboard` invocations, in order.
 *
 * A successful click also shows the "Copied" confirmation toast, so the *last*
 * invoke is that toast rather than the clipboard write. Comparing this list's
 * last entry keeps "the most recent clipboard write" as strict as a
 * `toHaveBeenLastCalledWith` while ignoring the confirmation that follows it.
 */
const clipboardWrites = (): { text: string }[] =>
  invokeMock.mock.calls
    .filter(([command]) => command === "copy_to_clipboard")
    .map(([, args]) => args as { text: string });

const showFallbackNotification = async (text: string): Promise<void> => {
  const outputGeneration = beginClipboardFallbackOutput();
  completeClipboardFallbackOutput(outputGeneration);
  await showClipboardFallbackNotification(text, outputGeneration);
};

describe("clipboard fallback pill action", () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    resetClipboardFallbackNotificationForTests();
    let id = 0;
    createIdMock.mockReset().mockImplementation(() => `clipboard-${++id}`);
    invokeMock.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetClipboardFallbackNotificationForTests();
    vi.useRealTimers();
  });

  it("shows a short Copy toast and copies the exact in-memory transcript", async () => {
    const transcript = "  keep exact spaces\nsecond line  ";
    await showFallbackNotification(transcript);

    expect(nativeToastPayloads()).toContainEqual({
      type: "toast",
      message: "Copied to clipboard",
      toast_type: "info",
      duration: 4.5,
      action: "copy_transcript_to_clipboard#clipboard-1",
      action_label: "Copy",
      reject_action: null,
      reject_action_label: null,
    });

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).toHaveBeenCalledWith("copy_to_clipboard", {
      text: transcript,
    });
    // The action uses the text held for the toast; it does not query History.
    expect(
      invokeMock.mock.calls.filter(([command]) =>
        String(command).toLowerCase().includes("history"),
      ),
    ).toEqual([]);
  });

  it("dispatches a decoded native Copy action through the TypeScript handler", async () => {
    await showFallbackNotification("transcript from the pill");
    const payload = decodeToastActionToken(
      "copy_transcript_to_clipboard#clipboard-1",
    );

    await expect(
      handleClipboardFallbackToastAction(payload, true),
    ).resolves.toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("copy_to_clipboard", {
      text: "transcript from the pill",
    });
    await expect(
      handleClipboardFallbackToastAction(payload, false),
    ).resolves.toBe(false);
  });

  it("keeps the current Copy action usable while a newer output is pending", async () => {
    await showFallbackNotification("completed transcript");
    beginClipboardFallbackOutput();

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).toHaveBeenCalledWith("copy_to_clipboard", {
      text: "completed transcript",
    });
  });

  it("keeps the current Copy action when a replacement toast fails to arrive", async () => {
    const outputGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(outputGeneration);
    await showClipboardFallbackNotification(
      "current transcript",
      outputGeneration,
    );

    invokeMock.mockRejectedValueOnce(new Error("pill offline"));
    await expect(
      showClipboardFallbackNotification(
        "replacement transcript",
        outputGeneration,
      ),
    ).rejects.toThrow("pill offline");

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(clipboardWrites().at(-1)).toEqual({ text: "current transcript" });
  });

  it("invalidates an older action when a newer fallback replaces its toast", async () => {
    await showFallbackNotification("older transcript");
    await showFallbackNotification("newer transcript");

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "copy_to_clipboard",
      expect.anything(),
    );

    await copyClipboardFallbackTranscript("clipboard-2");
    expect(clipboardWrites().at(-1)).toEqual({ text: "newer transcript" });
  });

  it("invalidates the action when a generic pill flash replaces the toast", async () => {
    await showFallbackNotification("old transcript");
    const { sendPillFlashMessage } = await import("../utils/overlay.utils");
    sendPillFlashMessage("A newer native notice");

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "copy_to_clipboard",
      expect.anything(),
    );
  });

  it("rejects a late action after a replacement toast or explicit dismissal", async () => {
    await showFallbackNotification("old transcript");
    await showToast({ message: "A newer notification" });

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "copy_to_clipboard",
      expect.anything(),
    );

    await showFallbackNotification("dismissed transcript");
    const replacementGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(replacementGeneration);
    await vi.waitFor(() => {
      expect(
        nativeToastPayloads().some(
          (payload) => payload.type === "dismiss_toast",
        ),
      ).toBe(true);
    });
    await copyClipboardFallbackTranscript("clipboard-2");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "copy_to_clipboard",
      expect.anything(),
    );
  });

  it("expires its action with the visible notification", async () => {
    vi.useFakeTimers();
    await showFallbackNotification("expired transcript");
    await vi.advanceTimersByTimeAsync(CLIPBOARD_FALLBACK_TOAST_DURATION_MS);

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "copy_to_clipboard",
      expect.anything(),
    );
  });

  it("starts the short action lifetime after delayed native delivery", async () => {
    vi.useFakeTimers();
    let releaseDelivery!: () => void;
    invokeMock.mockImplementationOnce(
      (command: string) =>
        new Promise<void>((resolve) => {
          expect(command).toBe("sync_native_pill_assistant");
          releaseDelivery = resolve;
        }),
    );

    const outputGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(outputGeneration);
    const showing = showClipboardFallbackNotification(
      "delayed transcript",
      outputGeneration,
    );
    await Promise.resolve();
    expect(nativeToastPayloads()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(
      CLIPBOARD_FALLBACK_TOAST_DURATION_MS + 1000,
    );
    releaseDelivery();
    await showing;
    await vi.advanceTimersByTimeAsync(CLIPBOARD_FALLBACK_TOAST_DURATION_MS - 1);

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).toHaveBeenCalledWith("copy_to_clipboard", {
      text: "delayed transcript",
    });
  });

  it("serializes clipboard writes so a later output wins over a delayed Copy", async () => {
    let releaseCopy!: () => void;
    const writes: string[] = [];
    const copy = runClipboardWriteInOrder(async () => {
      writes.push("copy-start");
      await new Promise<void>((resolve) => {
        releaseCopy = resolve;
      });
      writes.push("copy-finish");
    });
    const paste = runClipboardWriteInOrder(async () => {
      await Promise.resolve();
      writes.push("new-output");
    });

    await Promise.resolve();
    expect(writes).toEqual(["copy-start"]);
    releaseCopy();
    await Promise.all([copy, paste]);
    expect(writes).toEqual(["copy-start", "copy-finish", "new-output"]);
  });

  it("keeps the clipboard queue usable after a write fails", async () => {
    await expect(
      runClipboardWriteInOrder(() => Promise.reject(new Error("offline"))),
    ).rejects.toThrow("offline");
    await expect(
      runClipboardWriteInOrder(() => Promise.resolve("next write")),
    ).resolves.toBe("next write");
  });

  it("keeps the Copy action while a paste waits behind it on the clipboard queue", async () => {
    // A paste queued behind the Copy runs after the clipboard has already been
    // written, so the outcome the user sees must be the newer transcript, not
    // the one the Copy held.
    await showFallbackNotification("copy transcript");
    const writes: string[] = [];
    let releaseCopy!: () => void;
    invokeMock.mockImplementation((command: string) => {
      if (command === "copy_to_clipboard") {
        writes.push("copy");
        return new Promise<void>((resolve) => {
          releaseCopy = resolve;
        });
      }
      if (command === "paste") writes.push("paste");
      return Promise.resolve(undefined);
    });

    const copying = copyClipboardFallbackTranscript("clipboard-1");
    await Promise.resolve();
    const pasting = runClipboardWriteInOrder(async () => {
      writes.push("paste-start");
    });
    await Promise.resolve();
    // The paste cannot overtake the Copy that is already writing.
    expect(writes).toEqual(["copy"]);

    releaseCopy();
    await Promise.all([copying, pasting]);
    expect(writes).toEqual(["copy", "paste-start"]);
    expect(clipboardWrites()).toHaveLength(1);
  });

  it("finishes the copy it started even when a newer output completes mid-write", async () => {
    // Output persistence has its own timing: it can commit while the chip's
    // clipboard write is still in flight. The write was requested against a
    // transcript the user had in front of them, so it completes; what must not
    // happen is the action surviving afterwards as a clickable payload.
    await showFallbackNotification("copy transcript");
    let releaseCopy!: () => void;
    invokeMock.mockImplementation((command: string) => {
      if (command === "copy_to_clipboard") {
        return new Promise<void>((resolve) => {
          releaseCopy = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    const copying = copyClipboardFallbackTranscript("clipboard-1");
    await vi.waitFor(() => expect(releaseCopy).toBeTypeOf("function"));

    const newerGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(newerGeneration);
    releaseCopy();
    await copying;

    // The write the user asked for still lands, and it lands once.
    expect(clipboardWrites()).toEqual([{ text: "copy transcript" }]);
  });

  it("keeps the newer Copy action when an older output finishes late", async () => {
    await showFallbackNotification("first transcript");
    const olderPendingGeneration = beginClipboardFallbackOutput();
    const newerGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(newerGeneration);
    await showClipboardFallbackNotification(
      "newer transcript",
      newerGeneration,
    );

    expect(completeClipboardFallbackOutput(olderPendingGeneration)).toBe(false);
    await showClipboardFallbackNotification(
      "late older transcript",
      olderPendingGeneration,
    );

    await copyClipboardFallbackTranscript("clipboard-2");
    expect(clipboardWrites().at(-1)).toEqual({ text: "newer transcript" });
  });

  it("dismisses a fallback toast delivered after a newer output completed", async () => {
    let releaseDelivery!: () => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseDelivery = resolve;
        }),
    );
    const olderGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(olderGeneration);
    const showing = showClipboardFallbackNotification(
      "stale transcript",
      olderGeneration,
    );
    await Promise.resolve();

    const newerGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(newerGeneration);
    releaseDelivery();
    await showing;
    await vi.waitFor(() => {
      expect(
        nativeToastPayloads().some(
          (payload) => payload.type === "dismiss_toast",
        ),
      ).toBe(true);
    });

    await copyClipboardFallbackTranscript("clipboard-1");
    expect(invokeMock).not.toHaveBeenCalledWith(
      "copy_to_clipboard",
      expect.anything(),
    );
  });

  it("does not dismiss a newer toast when a stale delivery resolves behind it", async () => {
    let releaseDelivery!: () => void;
    invokeMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseDelivery = resolve;
        }),
    );
    const olderGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(olderGeneration);
    const showingOlder = showClipboardFallbackNotification(
      "stale transcript",
      olderGeneration,
    );
    await Promise.resolve();

    // A newer output completes and queues its own toast behind the older one.
    const newerGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(newerGeneration);
    const showingNewer = showClipboardFallbackNotification(
      "newer transcript",
      newerGeneration,
    );
    await Promise.resolve();

    // The older (stale) delivery resolves. Its cleanup must not dismiss the
    // newer toast queued behind it.
    releaseDelivery();
    await showingOlder;
    await showingNewer;

    expect(
      nativeToastPayloads().filter(
        (payload) => payload.type === "dismiss_toast",
      ),
    ).toEqual([]);

    // The newer toast's Copy action is still valid.
    await copyClipboardFallbackTranscript("clipboard-2");
    expect(clipboardWrites().at(-1)).toEqual({ text: "newer transcript" });
  });

  it("does not resurrect a fallback after a newer output has completed", async () => {
    const olderOutputGeneration = beginClipboardFallbackOutput();
    const newerOutputGeneration = beginClipboardFallbackOutput();
    completeClipboardFallbackOutput(newerOutputGeneration);

    await showClipboardFallbackNotification(
      "older transcript",
      olderOutputGeneration,
    );

    expect(nativeToastPayloads()).toEqual([]);
  });

  it("keeps the retry when a newer output attempt has not completed", async () => {
    await showFallbackNotification("older transcript");
    let rejectCopy!: (error: Error) => void;
    invokeMock.mockImplementation((command: string) => {
      if (command === "copy_to_clipboard") {
        return new Promise<void>((_resolve, reject) => {
          rejectCopy = reject;
        });
      }
      return Promise.resolve(undefined);
    });

    const copying = copyClipboardFallbackTranscript("clipboard-1");
    await Promise.resolve();
    await Promise.resolve();
    expect(rejectCopy).toBeTypeOf("function");

    // Starting a newer output attempt does not invalidate the earlier Copy
    // action until that output is successfully delivered.
    beginClipboardFallbackOutput();
    rejectCopy(new Error("clipboard unavailable"));
    await copying;

    expect(
      nativeToastPayloads().filter((payload) => payload.type === "toast"),
    ).toHaveLength(2);
    expect(nativeToastPayloads().at(-1)).toMatchObject({
      message: "Could not copy transcript. Try again?",
      action: "copy_transcript_to_clipboard#clipboard-2",
    });
    expect(errorMock).toHaveBeenCalledWith(
      "Failed to copy transcript from pill notification: Error: clipboard unavailable",
    );
  });

  it("keeps a visible, actionable retry when the Copy action fails", async () => {
    await showFallbackNotification("transcript");
    let copyAttempts = 0;
    invokeMock.mockImplementation((command: string) => {
      if (command === "copy_to_clipboard" && copyAttempts++ === 0) {
        return Promise.reject(new Error("clipboard unavailable"));
      }
      return Promise.resolve(undefined);
    });

    const copying = copyClipboardFallbackTranscript("clipboard-1");
    await Promise.resolve();
    await Promise.resolve();
    await copying;

    expect(errorMock).toHaveBeenCalledWith(
      "Failed to copy transcript from pill notification: Error: clipboard unavailable",
    );
    expect(nativeToastPayloads()).toContainEqual(
      expect.objectContaining({
        type: "toast",
        message: "Could not copy transcript. Try again?",
        toast_type: "error",
        action: "copy_transcript_to_clipboard#clipboard-2",
        action_label: "Copy",
      }),
    );

    await copyClipboardFallbackTranscript("clipboard-2");
    expect(clipboardWrites().at(-1)).toEqual({ text: "transcript" });
  });

  it("does not let a late clipboard failure replace a newer Copy toast", async () => {
    await showFallbackNotification("older transcript");
    let rejectFirstCopy!: (error: Error) => void;
    let shouldDelayCopy = true;
    invokeMock.mockImplementation((command: string) => {
      if (command === "copy_to_clipboard" && shouldDelayCopy) {
        shouldDelayCopy = false;
        return new Promise<void>((_resolve, reject) => {
          rejectFirstCopy = reject;
        });
      }
      return Promise.resolve(undefined);
    });

    const copyingOlderTranscript =
      copyClipboardFallbackTranscript("clipboard-1");
    await Promise.resolve();
    await Promise.resolve();
    expect(rejectFirstCopy).toBeTypeOf("function");

    await showFallbackNotification("newer transcript");
    rejectFirstCopy(new Error("clipboard unavailable"));
    await copyingOlderTranscript;

    const toasts = nativeToastPayloads().filter(
      (payload) => payload.type === "toast",
    );
    expect(toasts.at(-1)).toMatchObject({
      message: "Copied to clipboard",
      action: "copy_transcript_to_clipboard#clipboard-2",
    });

    await copyClipboardFallbackTranscript("clipboard-2");
    expect(clipboardWrites().at(-1)).toEqual({ text: "newer transcript" });
  });
});
