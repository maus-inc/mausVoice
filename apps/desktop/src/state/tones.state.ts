import type { Nullable } from "@maus-inc/types";

export type TonesLoadStatus = "idle" | "loading" | "success" | "error";

export type TonesState = {
  selectedToneId: Nullable<string>;
  isCreating: boolean;
  viewingToneId: Nullable<string>;
  viewingToneOpen: boolean;
  status: TonesLoadStatus;
  appTargetsStatus: TonesLoadStatus;
};

export const INITIAL_TONES_STATE: TonesState = {
  selectedToneId: null,
  isCreating: false,
  viewingToneId: null,
  viewingToneOpen: false,
  status: "idle",
  appTargetsStatus: "idle",
};
