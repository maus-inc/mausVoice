import { invoke } from "@tauri-apps/api/core";
import { clearNativeHotkeyGrabs } from "./keyboard.utils";
import { stopNativeRecordingForTeardown } from "./native-recording-session";

/** Clear grabs and stop both subsystems, reporting the first failure. */
export const stopLocalDataSubsystems = async (): Promise<void> => {
  let failure: unknown;
  let failed = false;
  const attemptStop = async (stop: () => Promise<unknown>) => {
    try {
      await stop();
    } catch (error) {
      if (!failed) failure = error;
      failed = true;
    }
  };

  // Empty queued grabs first; stop both subsystems even when an earlier step fails.
  await attemptStop(clearNativeHotkeyGrabs);
  await attemptStop(() => invoke("stop_key_listener"));
  await attemptStop(stopNativeRecordingForTeardown);
  if (failed) throw failure;
};
