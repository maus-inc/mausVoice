import { invoke } from "@tauri-apps/api/core";
import { getAppState } from "../store";

export const sendPillFlashMessage = (message: string): void => {
  invoke("sync_native_pill_assistant", {
    payload: JSON.stringify({
      type: "toast",
      message,
      toast_type: "info",
      duration: null,
      action: null,
      action_label: null,
      reject_action: null,
      reject_action_label: null,
    }),
  }).catch(console.error);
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

/**
 * Stage text for a pill that no recording owns.
 *
 * A finished utterance can outlive the pill it belongs to: the stop releases
 * the pill as soon as the microphone is free, so the user may already be
 * speaking again while that utterance is still transcribed and inserted. Its
 * progress labels ("Transcribing", "Inserting", "Polishing") are still useful
 * on the idle pill, but they must not overwrite the label of a live recording.
 * The phase itself is owned by the stop gate and is never written here.
 */
export const sendIdlePillStageText = (text: string | null): void => {
  if (getAppState().activeRecordingMode !== null) return;
  sendPillStageText(text);
};
