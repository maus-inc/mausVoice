import { Box } from "@mui/material";

/**
 * A spacebar drawn as a wide key outline with a gap in the middle of its top
 * edge, so it reads as the space bar rather than as a three letter word.
 *
 * The stroke is `currentColor`, so the cap's legend colour paints it in the 3D
 * face, on the flat fallback and in the classic chip alike. It is sized in
 * `em`, so it follows the legend size the cap computes for its face. The
 * accessible name stays "Space" and is supplied by the surrounding badge.
 */
export const SpacebarGlyph = () => (
  <Box
    component="svg"
    aria-hidden="true"
    focusable="false"
    viewBox="0 0 28 10"
    sx={{
      display: "block",
      width: "1.15em",
      height: "0.42em",
      overflow: "visible",
    }}
  >
    <path
      d="M16.5 1H25A2 2 0 0 1 27 3V7A2 2 0 0 1 25 9H3A2 2 0 0 1 1 7V3A2 2 0 0 1 3 1H11.5"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Box>
);
