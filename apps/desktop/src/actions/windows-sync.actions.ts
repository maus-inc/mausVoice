import { invoke } from "@tauri-apps/api/core";
import type { PillLoadingIndicator, PillPlacement } from "@maus-inc/types";

/**
 * Push the persisted loading indicator style (`verbatim`, `circular`,
 * `circular-only`, `text-only`, or `line-only`) to the native pill on all three
 * platforms. The pill applies it on its next frame, so a change needs no
 * restart and does not reset transcription.
 */
export const pushPillLoadingIndicatorToNative = async (
  style: PillLoadingIndicator,
): Promise<void> => {
  await invoke("set_pill_loading_indicator", { style });
};

/**
 * Push the persisted pill anchor preference to the native pill process.
 *
 * The Windows pill starts bottom-anchored (`PILL_PLACEMENT_BOTTOM`) in its
 * static cell, so without this the "top" preference survives in the database
 * but is silently ignored after every app restart until the user toggles the
 * setting again. Windows-only: the macOS overlay ignores placement and the
 * GTK pill protocol has no placement message.
 */
export const pushPillPlacementToNative = async (
  placement: PillPlacement,
): Promise<void> => {
  await invoke("set_pill_placement", { placement });
};
