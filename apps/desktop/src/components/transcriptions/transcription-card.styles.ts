import type { Theme } from "@mui/material/styles";
import type { SystemStyleObject } from "@mui/system";
import { cssTransition } from "../../styles/motion";
import { surfaceAlpha, surfaces } from "../../styles/palette";

const hoverGradient = (surfaceHex: string) =>
  `linear-gradient(180deg, ${surfaceAlpha(surfaceHex, 0)} 0%, ${surfaceAlpha(surfaceHex, 1)} 62%, ${surfaceHex} 100%)`;

/**
 * Shared shell for a transcription record card (Recent + History).
 *
 * At rest the row sits flat and unframed on `level0` so the thin `<Divider />`
 * carries separation without boxed outlines. On hover (or while its overflow
 * menu is open) the mockup's vertical fade from canvas into `level1` glides in
 * behind the content. Negative horizontal margins align the text column with
 * the section headings and divider while letting the hover surface breathe on
 * each side. The loading skeleton shares this shell so hydration does not pop.
 */
export const transcriptionCardSx = (
  theme: Theme,
): SystemStyleObject<Theme> => ({
  position: "relative",
  mx: -1.5,
  px: 1.5,
  py: 1,
  borderRadius: `${theme.shape.borderRadius}px`,
  "& > *": {
    position: "relative",
    zIndex: 1,
  },
  "&::before": {
    content: '""',
    position: "absolute",
    inset: 0,
    borderRadius: "inherit",
    pointerEvents: "none",
    opacity: 0,
    transition: cssTransition("opacity"),
    background: hoverGradient(surfaces.light.level1),
  },
  "&:hover::before, &[data-menu-open='true']::before": {
    opacity: 1,
  },
  ...theme.applyStyles("dark", {
    "&::before": {
      background: hoverGradient(surfaces.dark.level1),
    },
  }),
});
