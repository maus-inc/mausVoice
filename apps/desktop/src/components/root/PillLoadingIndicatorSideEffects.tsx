import { getCurrentWindow } from "@tauri-apps/api/window";
import { usePushPillLoadingIndicator } from "../../hooks/pill-loading-indicator.hooks";

// Mounted beside AppSideEffects rather than inside it, so that component's
// complexity budget is unchanged. Renders nothing.
export const PillLoadingIndicatorSideEffects = () => {
  usePushPillLoadingIndicator(getCurrentWindow().label === "main");
  return null;
};
