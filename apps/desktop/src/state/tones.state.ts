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
};

export const INITIAL_TONES_STATE: TonesState = {
  selectedToneId: null,
  isCreating: false,
  viewingToneId: null,
  viewingToneOpen: false,
  status: "idle",
  appTargetsStatus: "idle",
};
