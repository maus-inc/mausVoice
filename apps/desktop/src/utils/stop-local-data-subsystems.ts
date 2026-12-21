import { invoke } from "@tauri-apps/api/core";
import { stopVoiceActivation } from "../actions/voice-activation.actions";
import { stopNativeRecordingForTeardown } from "./native-recording-session";
import { withTimeout } from "./timeout.utils";

/**
 * Deadline for each stop on the wipe path.
 *
 * Both stops reach the capture worker, which can wedge on a device call, and the
 * native wipe behind them has its own deadlines. Without this bound a stop that
 * never returns holds the wipe, so the microphone stays open and no data is
 * deleted. Longer than the native retire grace so a healthy stop still finishes
 * and reports its real result.
 */
const SUBSYSTEM_STOP_TIMEOUT_MS = 8_000;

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
  // it cannot keep capturing or re-seed audio afterwards. The stop keeps running
  // after the deadline; only the wait is bounded.
  try {
    await withTimeout(
      stopVoiceActivation(),
      SUBSYSTEM_STOP_TIMEOUT_MS,
      "Voice activation stop",
    );
  } catch (error) {
    if (!listenerFailed) {
      listenerFailed = true;
      listenerFailure = error;
    }
  }

  try {
    await withTimeout(
      stopNativeRecordingForTeardown(),
      SUBSYSTEM_STOP_TIMEOUT_MS,
      "Recording teardown stop",
    );
  } catch (error) {
    if (!listenerFailed) throw error;
  }
  if (listenerFailed) throw listenerFailure;
};
