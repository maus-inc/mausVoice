import { invoke } from "@tauri-apps/api/core";
import { clearNativeHotkeyGrabs } from "./keyboard.utils";
import { stopNativeRecordingForTeardown } from "./native-recording-session";
import { withTimeout } from "./timeout.utils";

// A timeout settles only the caller, not an already-dispatched native IPC.
// Keep that operation on the shared hotkey queue and join it on retry; never
// let a later clear complete ahead of an older compositor update.
const GRAB_CLEANUP_TIMEOUT_MS = 10_000;
let pendingGrabCleanup: Promise<void> | null = null;

const clearOrJoinNativeGrabs = (): Promise<void> => {
  if (pendingGrabCleanup) return pendingGrabCleanup;
  const pending = clearNativeHotkeyGrabs();
  pendingGrabCleanup = pending;
  const retire = () => {
    if (pendingGrabCleanup === pending) pendingGrabCleanup = null;
  };
  void pending.then(retire, retire);
  return pending;
};

/** Stop both subsystems and clear grabs, reporting the first failure. */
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

  // Once teardown begins, do not hold capture open behind a slow native grab
  // or compositor command. The clear gate prevents new recording starts; the
  // queued empty sync still has to settle before the caller can finish the clear.
  await attemptStop(() => invoke("stop_key_listener"));
  await attemptStop(stopNativeRecordingForTeardown);
  await attemptStop(() =>
    withTimeout(
      clearOrJoinNativeGrabs(),
      GRAB_CLEANUP_TIMEOUT_MS,
      "Hotkey cleanup",
    ),
  );
  if (failed) throw failure;
};
