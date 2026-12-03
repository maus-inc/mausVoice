import { invoke } from "@tauri-apps/api/core";
import { runToast, showToast } from "../actions/toast.actions";

export const sendPillFlashMessage = (message: string): void => {
  // Share the toast queue so a flash cannot race an actionable toast and appear
  // in the wrong order on the native pill.
  runToast(showToast({ message }));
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

export const sendPillFlashBlue = (): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "flash_blue" }),
  }).catch(console.error);
};

export const sendPillStageText = (text: string | null): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "stage_text", text }),
  }).catch(console.error);
};

const clipTranscriptToLastWords = (text: string, maxWords = 10): string => {
  const words = text.trim().split(/\s+/);
  if (words.length <= maxWords) return text;
  return "..." + words.slice(-maxWords).join(" ");
};

export const sendPillBroadcastTranscript = (text: string): void => {
  const clipped = clipTranscriptToLastWords(text);
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({ type: "broadcast_transcript", text: clipped }),
  }).catch(console.error);
};
