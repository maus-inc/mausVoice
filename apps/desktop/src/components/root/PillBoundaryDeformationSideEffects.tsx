import { getCurrentWindow } from "@tauri-apps/api/window";
import { usePushPillBoundaryDeformation } from "../../hooks/pill-boundary-deformation.hooks";

// Mounted beside PillLoadingIndicatorSideEffects for the same reason that one is
// separate from AppSideEffects: it keeps each component's complexity budget at one
// push. Renders nothing.
export const PillBoundaryDeformationSideEffects = () => {
  usePushPillBoundaryDeformation(getCurrentWindow().label === "main");
  return null;
};
