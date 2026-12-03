import { invoke } from "@tauri-apps/api/core";
import { getIntl } from "../i18n/intl";
import { dismissToast, runToast, showToast } from "./toast.actions";
import { getNativeToastGeneration } from "../utils/native-toast-generation";
import { createId } from "../utils/id.utils";
import { getLogger } from "../utils/log.utils";
import type { ToastActionPayload } from "../types/toast.types";

export const CLIPBOARD_FALLBACK_TOAST_DURATION_MS = 4500;

const COPY_ACTION = "copy_transcript_to_clipboard" as const;

type ActiveClipboardCopy = {
  actionId: string;
  nativeToastGeneration: number;
  outputGeneration: number;
  expiresAt: number;
  text: string;
  timer: ReturnType<typeof setTimeout> | null;
};

let activeClipboardCopy: ActiveClipboardCopy | null = null;
let nextClipboardFallbackOutputGeneration = 0;
let completedClipboardFallbackOutputGeneration = 0;

const clearActiveClipboardCopy = (
  expected: ActiveClipboardCopy | null = activeClipboardCopy,
): void => {
  if (!expected || activeClipboardCopy !== expected) return;
  if (expected.timer !== null) clearTimeout(expected.timer);
  activeClipboardCopy = null;
};

/**
 * Show the actionable completion toast after the native paste command has
 * already copied `text` to the system clipboard. The exact payload sent to that
 * command is retained in memory for this toast's short lifetime; no History row
 * or persistence operation is involved.
 */
const publishClipboardCopyNotification = async (
  text: string,
  message: string,
  toastType: "info" | "error",
  outputGeneration: number,
): Promise<void> => {
  if (outputGeneration !== completedClipboardFallbackOutputGeneration) return;

  clearActiveClipboardCopy();
  const actionId = createId();
  const duration = CLIPBOARD_FALLBACK_TOAST_DURATION_MS;
  const notification = showToast({
    message,
    toastType,
    duration,
    action: COPY_ACTION,
    actionId,
  });
  const nativeToastGeneration = getNativeToastGeneration();
  const current: ActiveClipboardCopy = {
    actionId,
    nativeToastGeneration,
    outputGeneration,
    // Until native IPC confirms the toast was delivered, keep the payload
    // available. The visible lifetime starts once that command has completed.
    expiresAt: Number.POSITIVE_INFINITY,
    text,
    timer: null,
  };
  activeClipboardCopy = current;

  try {
    await notification;
    if (
      activeClipboardCopy !== current ||
      outputGeneration !== completedClipboardFallbackOutputGeneration ||
      nativeToastGeneration !== getNativeToastGeneration()
    ) {
      clearActiveClipboardCopy(current);
      return;
    }

    current.expiresAt = Date.now() + duration;
    current.timer = setTimeout(() => {
      clearActiveClipboardCopy(current);
    }, duration);
  } catch (error) {
    clearActiveClipboardCopy(current);
    throw error;
  }
};

export const showClipboardFallbackNotification = async (
  text: string,
  outputGeneration: number,
): Promise<void> => {
  if (!text.trim()) return;
  await publishClipboardCopyNotification(
    text,
    getIntl().formatMessage({ defaultMessage: "Copied to clipboard" }),
    "info",
    outputGeneration,
  );
};

/**
 * Consume a native pill Copy click only while its notification is still the
 * current one. The id and generation prevent an old click from copying an
 * earlier transcript after a replacement toast has appeared.
 */
export const copyClipboardFallbackTranscript = async (
  actionId: string | undefined,
): Promise<void> => {
  const active = activeClipboardCopy;
  if (!active || actionId !== active.actionId) return;
  if (
    active.nativeToastGeneration !== getNativeToastGeneration() ||
    active.outputGeneration !== completedClipboardFallbackOutputGeneration ||
    Date.now() >= active.expiresAt
  ) {
    clearActiveClipboardCopy(active);
    return;
  }

  // The native pill dismisses an actionable toast when its button is clicked.
  // Consume the backing transcript at the same time, so a duplicate or late
  // event cannot use the now-dismissed notification.
  clearActiveClipboardCopy(active);
  try {
    await invoke<void>("copy_to_clipboard", { text: active.text });
  } catch (error) {
    getLogger().error(
      `Failed to copy transcript from pill notification: ${error}`,
    );
    if (
      active.nativeToastGeneration !== getNativeToastGeneration() ||
      active.outputGeneration !== completedClipboardFallbackOutputGeneration
    ) {
      return;
    }
    try {
      await publishClipboardCopyNotification(
        active.text,
        getIntl().formatMessage({
          defaultMessage: "Could not copy transcript. Try again?",
        }),
        "error",
        active.outputGeneration,
      );
    } catch (toastError) {
      getLogger().error(
        `Failed to show clipboard error notification: ${toastError}`,
      );
    }
  }
};

/** Handle the Copy action after useToastAction decodes the native pill token. */
export const handleClipboardFallbackToastAction = async (
  payload: ToastActionPayload,
  isMainWindow: boolean,
): Promise<boolean> => {
  if (!isMainWindow || payload.action !== COPY_ACTION) return false;
  await copyClipboardFallbackTranscript(payload.actionId);
  return true;
};

/** Begin an output attempt without invalidating a still-valid Copy action. */
export const beginClipboardFallbackOutput = (): number =>
  ++nextClipboardFallbackOutputGeneration;

/**
 * Commit a successfully delivered output. Starting an attempt alone leaves the
 * current Copy action usable. A later successful completion replaces it, while
 * an older completion cannot displace a newer one that finished first.
 */
export const completeClipboardFallbackOutput = (
  outputGeneration: number,
): boolean => {
  if (outputGeneration <= completedClipboardFallbackOutputGeneration) {
    return false;
  }

  completedClipboardFallbackOutputGeneration = outputGeneration;
  const active = activeClipboardCopy;
  if (active) {
    const stillVisible =
      active.nativeToastGeneration === getNativeToastGeneration() &&
      Date.now() < active.expiresAt;
    clearActiveClipboardCopy(active);
    if (stillVisible) runToast(dismissToast());
  }
  return true;
};

/** Test-only state reset without triggering native IPC. */
export const resetClipboardFallbackNotificationForTests = (): void => {
  clearActiveClipboardCopy();
  // Keep generations monotonic so an outstanding async operation cannot match
  // a token reused by the next test.
  completedClipboardFallbackOutputGeneration =
    ++nextClipboardFallbackOutputGeneration;
};
