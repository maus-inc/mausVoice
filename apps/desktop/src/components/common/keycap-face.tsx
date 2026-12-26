import type { ReactNode } from "react";
import { getKeycapLegend } from "../../utils/keyboard.utils";
import { SpacebarGlyph } from "./SpacebarGlyph";

export type KeycapFace = {
  /** Glyph or word on the face. A React node only for the spacebar graphic. */
  label: ReactNode;
  /** Side of the board, stacked above the label by the 3D cap. */
  sublabel?: string;
  /**
   * Whether the face suits the rendered 3D cap. A long word cannot stay
   * legible on the small fixed face, so it takes the classic chip instead.
   */
  use3d: boolean;
};

/**
 * What one physical key shows on a keycap.
 *
 * The spacebar is the one key whose face is a drawn symbol rather than text.
 * Its accessible name stays "Space" through `getPrettyKeyName`; this only
 * chooses the picture.
 */
export const getKeycapFace = (key: string): KeycapFace => {
  if (key === "Space") {
    return { label: <SpacebarGlyph />, use3d: true };
  }
  const legend = getKeycapLegend(key);
  return {
    label: legend.label,
    sublabel: legend.sublabel,
    use3d: legend.label.length <= 4,
  };
};
