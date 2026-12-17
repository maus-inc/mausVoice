import { invoke } from "@tauri-apps/api/core";
import { runToast, showToast } from "../actions/toast.actions";
import type { ToastType } from "../types/toast.types";

export const sendPillFlashMessage = (
  message: string,
  options?: { duration?: number; toastType?: ToastType },
): void => {
  // Share the toast queue so a flash cannot race an actionable toast and appear
  // in the wrong order on the native pill.
  runToast(showToast({ message, ...options }));
};

export const sendPillFireworks = (message: string): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "fireworks", message }),
  }).catch(console.error);
};

export const sendPillFlame = (message: string): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "flame", message }),
  }).catch(console.error);
};

export const sendPillStageText = (text: string | null): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "stage_text", text }),
  }).catch(console.error);
};
