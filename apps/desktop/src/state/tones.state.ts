import type { Nullable } from "@maus-inc/types";

export type TonesLoadStatus = "idle" | "loading" | "success" | "error";

export type TonesState = {
  selectedToneId: Nullable<string>;
  isCreating: boolean;
  viewingToneId: Nullable<string>;
  viewingToneOpen: boolean;
  status: TonesLoadStatus;
  appTargetsStatus: TonesLoadStatus;
  /**
   * False when the last read fell back to built-in styles because the
   * user-defined read failed. A missing style is only evidence of removal when
   * this is not false, so the sweep leaves assignments alone after a partial
   * read. Unset means no read has reported a partial result.
   */
  userTonesComplete?: boolean;
  /**
   * Local profiles whose removal is in flight. The settings slice drops a
   * profile as soon as the person deletes it, so a sweep inside that window
   * would clear an assignment for a style that is still stored, and a failed
   * save would bring the profile back with the app on the fallback style.
   */
  pendingLocalProfileDeletions?: string[];
  /**
   * Local profiles whose creation is in flight. A save response can be behind a
   * profile this session just added, and a reload inside that window holds a
   * payload without it, so the sweep must not read the missing tone as a
   * deletion and clear the app assignment the person just made.
   */
  pendingLocalProfileCreations?: string[];
};

export const INITIAL_TONES_STATE: TonesState = {
  selectedToneId: null,
  isCreating: false,
  viewingToneId: null,
  viewingToneOpen: false,
  status: "idle",
  appTargetsStatus: "idle",
};
