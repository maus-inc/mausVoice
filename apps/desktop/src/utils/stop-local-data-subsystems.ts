import { invoke } from "@tauri-apps/api/core";
import { clearNativeHotkeyGrabs } from "./keyboard.utils";
import { stopNativeRecordingForTeardown } from "./native-recording-session";

/** Clear grabs and stop both subsystems, reporting the first failure. */
export const stopLocalDataSubsystems = async (): Promise<void> => {
  let failure: unknown;
  let failed = false;
  for (const stop of [
    clearNativeHotkeyGrabs,
    () => invoke("stop_key_listener"),
    stopNativeRecordingForTeardown,
  ]) {
    try {
      await stop();
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  }
  if (failed) throw failure;
};
