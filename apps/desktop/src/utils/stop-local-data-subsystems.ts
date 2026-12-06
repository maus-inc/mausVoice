import { invoke } from "@tauri-apps/api/core";
import { stopVoiceActivation } from "../actions/voice-activation.actions";
import { stopNativeRecordingForTeardown } from "./native-recording-session";

/** Stop the listener before the recorder, while attempting both on failure. */
export const stopLocalDataSubsystems = async (): Promise<void> => {
  let listenerFailure: unknown;
  let listenerFailed = false;
  try {
    await invoke("stop_key_listener");
  } catch (error) {
    listenerFailed = true;
    listenerFailure = error;
  }

  // Stop the activation worker too. It holds the microphone through its warm
  // stream and a sidecar lease, and its tap must be detached before the wipe so
  // it cannot keep capturing or re-seed audio afterwards.
  try {
    await stopVoiceActivation();
  } catch (error) {
    if (!listenerFailed) {
      listenerFailed = true;
      listenerFailure = error;
    }
  }

  try {
    await stopNativeRecordingForTeardown();
  } catch (error) {
    if (!listenerFailed) throw error;
  }
  if (listenerFailed) throw listenerFailure;
};
