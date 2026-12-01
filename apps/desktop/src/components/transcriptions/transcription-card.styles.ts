import type { SxProps, Theme } from "@mui/material";
import { hairline } from "../../styles/shadows";

/**
 * Shared shell for a transcription record card (Recent + History). In-flow
 * flat face: level1 surface, 1px translucent hairline, the standard card
 * radius, no cast. `DESIGN.md` keeps in-flow faces free of drop shadows.
 * The loading skeleton and the real row must use the same shell so the swap
 * does not pop.
 */
export const transcriptionCardSx: SxProps<Theme> = (theme) => ({
  p: 1.5,
  borderRadius: `${theme.shape.borderRadius}px`,
  border: hairline.light(),
  bgcolor: theme.vars?.palette.level1 ?? theme.palette.background.paper,
  ...theme.applyStyles("dark", {
    border: hairline.dark(),
  }),
});
