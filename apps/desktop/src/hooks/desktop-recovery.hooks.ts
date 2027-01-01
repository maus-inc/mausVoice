import { useTauriListen } from "./tauri.hooks";
import { produceAppState } from "../store";
import {
  DESKTOP_RECOVERY_EVENT,
  type DesktopRecoveryPayload,
} from "../utils/desktop-lifecycle";
import {
  forgetNativePillAvailability,
  pillRecoveryLostSurface,
  pillRecoveryReplacedProcess,
} from "../utils/native-pill.utils";
import { getLogger } from "../utils/log.utils";

/**
 * Records what the Rust resume coordinator reported for one episode.
 *
 * The recovery itself belongs to `platform::resume`, because the renderer may
 * not be mounted when a wake arrives and because driving the recovery from here
 * produced several teardown-and-spawn cycles of the keyboard listener per wake.
 * What is left for the renderer is the two facts the coordinator cannot apply to
 * the store, plus the log line a diagnostic report is built from.
 */
export const useDesktopRecovery = () => {
  useTauriListen<DesktopRecoveryPayload>(DESKTOP_RECOVERY_EVENT, (payload) => {
    if (pillRecoveryLostSurface(payload.steps)) {
      forgetNativePillAvailability();
    }
    if (pillRecoveryReplacedProcess(payload.steps)) {
      // The replacement process started without the assistant state the old one
      // held, and the overlay sync only sends on a slice change.
      produceAppState((draft) => {
        draft.pillResyncRevision += 1;
      });
    }
    const steps = payload.steps
      .map(
        (step) =>
          `${step.subsystem}=${step.outcome} (${step.detail}, ${step.duration_ms}ms)`,
      )
      .join("; ");
    if (payload.status === "recovered") {
      getLogger().info(
        `Desktop recovery episode ${payload.episode} recovered in ${payload.duration_ms}ms: ${steps}`,
      );
      return;
    }
    getLogger().warning(
      `Desktop recovery episode ${payload.episode} ended ${payload.status} in ${payload.duration_ms}ms: ${steps}`,
    );
  });
};
