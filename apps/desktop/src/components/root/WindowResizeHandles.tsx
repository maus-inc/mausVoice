import { Box } from "@mui/material";
import {
  getCurrentWindow,
  type Window as TauriWindow,
} from "@tauri-apps/api/window";
import { useCallback } from "react";
import { hasNativeWindow } from "../../utils/env.utils";
import { getPlatform } from "../../utils/platform.utils";
import { LAYERS } from "../../styles/layers";
import { CORNER, EDGE, titleBarChrome } from "./titleBarGeometry";

/**
 * `@tauri-apps/api` declares the direction union but does not re-export it, so
 * derive it from the method signature rather than hand-copying the literals.
 */
type ResizeDirection = Parameters<TauriWindow["startResizeDragging"]>[0];

type Grip = {
  direction: ResizeDirection;
  cursor: string;
  position: Record<string, number>;
};

/**
 * Grip layout for a frameless window.
 *
 * Every edge is a thin strip with a square corner on top of it. That is
 * deliberately the same shape the OS uses, on every platform, because the bars
 * this covers all put their window controls in the top-right corner and the
 * native frames they replace behave this way:
 * - The East strip starts at the top rather than below the title bar, so the
 *   whole right edge resizes, including alongside the caption cells.
 * - The NorthEast corner is a square, so a diagonal drag from the corner works
 *   instead of sliding along a 4px strip.
 * - The window controls sit underneath the strip and the corner. A click on the
 *   close cell travels through the gap between the two, and the pixel or two the
 *   strip covers is the same trade a native frame makes.
 *
 * The whole set only renders on a frameless host. A window with native
 * decorations already has each of these edges, and painting another hit target
 * over them would report two conflicting cursors at the same pixel.
 */
export const getGrips = (): readonly Grip[] => [
  {
    direction: "North",
    cursor: "ns-resize",
    position: { top: 0, left: CORNER, right: CORNER, height: EDGE },
  },
  {
    direction: "South",
    cursor: "ns-resize",
    position: { bottom: 0, left: CORNER, right: CORNER, height: EDGE },
  },
  {
    direction: "West",
    cursor: "ew-resize",
    position: { left: 0, top: CORNER, bottom: CORNER, width: EDGE },
  },
  {
    direction: "East",
    cursor: "ew-resize",
    position: { right: 0, top: CORNER, bottom: CORNER, width: EDGE },
  },
  {
    direction: "NorthWest",
    cursor: "nwse-resize",
    position: { top: 0, left: 0, width: CORNER, height: CORNER },
  },
  {
    direction: "NorthEast",
    cursor: "nesw-resize",
    position: { top: 0, right: 0, width: CORNER, height: CORNER },
  },
  {
    direction: "SouthWest",
    cursor: "nesw-resize",
    position: { bottom: 0, left: 0, width: CORNER, height: CORNER },
  },
  {
    direction: "SouthEast",
    cursor: "nwse-resize",
    position: { bottom: 0, right: 0, width: CORNER, height: CORNER },
  },
];

/**
 * Invisible resize grips for the frameless window.
 *
 * `decorations: false` removes the OS frame, and with it the native resize
 * border, so the window can only be resized through explicitly hit-tested
 * regions. These sit above every other surface and hand the gesture straight
 * back to the window manager via `startResizeDragging`, which keeps the resize
 * running on the native side (no per-frame IPC, no cursor drift).
 */
export const WindowResizeHandles = ({
  disabled = false,
}: {
  disabled?: boolean;
} = {}) => {
  const startResize = useCallback(
    (direction: ResizeDirection) => (event: React.PointerEvent) => {
      // Primary button only: a right-click near an edge must still open menus.
      if (event.button !== 0) return;
      event.preventDefault();
      void getCurrentWindow()
        .startResizeDragging(direction)
        .catch(() => undefined);
    },
    [],
  );

  // Maximized windows cannot be edge-resized, and leaving the z-index 2000
  // top/corner grips mounted steals the top strip of the title bar from drag
  // and double-click gestures while showing resize cursors at the screen edges.
  if (disabled || !hasNativeWindow()) return null;
  if (!titleBarChrome(getPlatform()).resizeGrips) return null;

  const grips = getGrips();

  return (
    <>
      {grips.map((grip) => (
        <Box
          key={grip.direction}
          role="presentation"
          onPointerDown={startResize(grip.direction)}
          sx={{
            position: "fixed",
            ...grip.position,
            cursor: grip.cursor,
            // Above the title bar and any floating surface, but purely a hit
            // target: nothing is painted here.
            zIndex: LAYERS.windowChrome,
            backgroundColor: "transparent",
          }}
        />
      ))}
    </>
  );
};
