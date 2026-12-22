import { invoke } from "@tauri-apps/api/core";
import { defineMessage, type MessageDescriptor } from "react-intl";
import { getIntl } from "../i18n/intl";
import {
  encodeToastActionToken,
  type ToastAction,
  type ToastType,
} from "../types/toast.types";
import {
  advanceNativeToastGeneration,
  getNativeToastGeneration,
} from "../utils/native-toast-generation";

const UPGRADE_TOAST_ACTION_LABEL = defineMessage({ defaultMessage: "Upgrade" });
const FIX_TOAST_ACTION_LABEL = defineMessage({ defaultMessage: "Fix" });
const OPEN_TOAST_ACTION_LABEL = defineMessage({ defaultMessage: "Open" });
const OPEN_HISTORY_TOAST_ACTION_LABEL = defineMessage({
  defaultMessage: "Open history",
});
const CONFIRM_CANCEL_TOAST_ACTION_LABEL = defineMessage({
  defaultMessage: "Yes, cancel",
});
const ADD_TOAST_ACTION_LABEL = defineMessage({ defaultMessage: "Add" });
const IGNORE_TOAST_ACTION_LABEL = defineMessage({ defaultMessage: "Ignore" });
const TRY_VOICE_TYPING_TOAST_ACTION_LABEL = defineMessage({
  defaultMessage: "Try voice typing",
});
const SET_UP_VOICE_TYPING_TOAST_ACTION_LABEL = defineMessage({
  defaultMessage: "Set up voice typing",
});
const NO_THANKS_TOAST_ACTION_LABEL = defineMessage({
  defaultMessage: "No thanks",
});
const COPY_TOAST_ACTION_LABEL = defineMessage({ defaultMessage: "Copy" });

/** Every action's button wording, keyed so no path can fall off the end. */
const TOAST_ACTION_LABELS: Record<ToastAction, MessageDescriptor> = {
  upgrade: UPGRADE_TOAST_ACTION_LABEL,
  open_agent_settings: FIX_TOAST_ACTION_LABEL,
  open_post_processing_settings: FIX_TOAST_ACTION_LABEL,
  surface_window: OPEN_TOAST_ACTION_LABEL,
  open_transcriptions: OPEN_HISTORY_TOAST_ACTION_LABEL,
  confirm_cancel_transcription: CONFIRM_CANCEL_TOAST_ACTION_LABEL,
  auto_learn_accept: ADD_TOAST_ACTION_LABEL,
  auto_learn_reject: IGNORE_TOAST_ACTION_LABEL,
  voice_typing_tip_try: TRY_VOICE_TYPING_TOAST_ACTION_LABEL,
  voice_typing_tip_setup: SET_UP_VOICE_TYPING_TOAST_ACTION_LABEL,
  voice_typing_tip_no_thanks: NO_THANKS_TOAST_ACTION_LABEL,
  copy_transcript_to_clipboard: COPY_TOAST_ACTION_LABEL,
  copied_checkmark: { defaultMessage: "Copied" },
};

export const getToastActionLabel = (action: ToastAction): string =>
  getIntl().formatMessage(TOAST_ACTION_LABELS[action]);

export type ShowToastOptions = {
  message: string;
  toastType?: ToastType;
  duration?: number;
  action?: ToastAction;
  /** Optional second (reject) action, rendered beside the primary action. */
  rejectAction?: ToastAction;
  /**
   * The proposal this prompt belongs to, echoed back on both buttons so the
   * handler can reject a click for a prompt the app has already moved past.
   */
  proposalId?: string;
  /** Correlation id for a short-lived action payload, if needed. */
  actionId?: string;
};

/**
 * Serializes native pill IPC. Every call is a separate round trip, so
 * concurrent show, dismiss and outcome calls can arrive at the pill out of
 * order and leave a dismissed toast on screen for its full duration. Chaining
 * keeps the pill's view of the sequence identical to call order.
 */
let toastQueue: Promise<void> = Promise.resolve();

type PillCommand = "sync_native_pill_assistant" | "deliver_pill_outcome";

/**
 * Queues one pill command.
 *
 * Resolves `true` when the command ran and `false` when `shouldRun` dropped it
 * at the head of the queue, so a caller with another surface can show the
 * message when the pill did not receive it.
 */
const enqueueToastCommand = (
  payload: Record<string, unknown>,
  onDelivered?: () => void,
  shouldRun?: () => boolean,
  command: PillCommand = "sync_native_pill_assistant",
): Promise<boolean> => {
  const next = toastQueue.then(async () => {
    // A conditional command re-checks its precondition when it reaches the
    // head of the queue, not when it was enqueued. This lets a dismissal
    // scheduled behind a newer show become a no-op once that show lands.
    if (shouldRun && !shouldRun()) return false;
    await invoke<void>(command, { payload: JSON.stringify(payload) });
    onDelivered?.();
    return true;
  });
  // Keep the chain alive after a rejection so one failed toast cannot wedge
  // every later one, while still surfacing the error to this caller.
  toastQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};

const enqueueShowToast = async (options: ShowToastOptions): Promise<number> => {
  let generation = 0;
  const durationSec = options.duration ? options.duration / 1000 : undefined;
  const correlationId = options.actionId ?? options.proposalId;
  await enqueueToastCommand(
    {
      type: "toast",
      message: options.message,
      toast_type: options.toastType ?? "info",
      duration: durationSec,
      action: options.action
        ? encodeToastActionToken(options.action, correlationId)
        : null,
      action_label: options.action ? getToastActionLabel(options.action) : null,
      reject_action: options.rejectAction
        ? encodeToastActionToken(options.rejectAction, correlationId)
        : null,
      reject_action_label: options.rejectAction
        ? getToastActionLabel(options.rejectAction)
        : null,
    },
    () => {
      generation = advanceNativeToastGeneration();
    },
  );
  return generation;
};

/**
 * Enqueue any pill message that writes the banner.
 *
 * A terminal outcome writes the same banner a toast does, so it joins this
 * queue rather than racing it: two separate round trips can arrive in either
 * order, and the pill would then show the older message.
 *
 * Replacing the banner retires the generation it belonged to, the same way a
 * toast and a dismissal do. Without that, a dismissal queued for the toast this
 * message replaced still matches and removes the newer message.
 *
 * `shouldShow` is re-checked when the message reaches the head of the queue, so
 * a message that described a recording the app has since left can be dropped
 * instead of painted over the recording that replaced it.
 */
export const enqueuePillBannerCommand = (
  payload: Record<string, unknown>,
  shouldShow?: () => boolean,
): Promise<boolean> =>
  enqueueToastCommand(
    payload,
    () => {
      advanceNativeToastGeneration();
    },
    shouldShow,
    "deliver_pill_outcome",
  );

export async function showToast(options: ShowToastOptions): Promise<void> {
  await enqueueShowToast(options);
}

/** Show a toast and return the generation assigned after native delivery. */
export const showToastWithGeneration = enqueueShowToast;

const enqueueDismissToast = (shouldRun?: () => boolean): Promise<boolean> =>
  enqueueToastCommand(
    { type: "dismiss_toast" },
    () => {
      advanceNativeToastGeneration();
    },
    shouldRun,
  );

export async function dismissToast(): Promise<void> {
  await enqueueDismissToast();
}

/**
 * Dismiss only if the toast with `expectedGeneration` is still the one
 * displayed when this reaches the head of the queue. A dismissal scheduled
 * behind a newer show must not remove that newer toast, so the generation is
 * re-checked at execution time rather than at enqueue time.
 */
export async function dismissToastIfGeneration(
  expectedGeneration: number,
): Promise<void> {
  await enqueueDismissToast(
    () => getNativeToastGeneration() === expectedGeneration,
  );
}

/**
 * Fire a toast without awaiting it. Native toast IPC can reject, and a bare
 * `void showToast(...)` would surface that as an unhandled rejection, so the
 * failure is logged and swallowed here instead.
 */
export const runToast = (work: Promise<void>): void => {
  void work.catch((error: unknown) => {
    console.error("Toast command failed", error);
  });
};

/**
 * In-flight toast. The native pill treats a missing duration as 2.5s
 * (`FLASH_DURATION`), so callers that want the toast to outlive a long job
 * must pass an explicit duration.
 */
export async function showPersistentToast(
  message: string,
  duration: number,
): Promise<void> {
  await showToast({ message, toastType: "info", duration });
}

export const showCompletionToast = async (
  message: string,
  duration = 4000,
  action?: ToastAction,
): Promise<void> => {
  await showToast({ message, toastType: "info", duration, action });
};
