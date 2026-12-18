import type { Theme } from "@mui/material/styles";
import type { SystemStyleObject } from "@mui/system";
import { cssTransition } from "../../styles/motion";
import { highlight, ink, surfaceAlpha, surfaces } from "../../styles/palette";

const hoverGradient = (surfaceHex: string) =>
  `linear-gradient(180deg, ${surfaceAlpha(surfaceHex, 0)} 0%, ${surfaceAlpha(surfaceHex, 1)} 62%, ${surfaceHex} 100%)`;

const dividerFadeGradient = (solidColor: string, fadeColor: string) =>
  `linear-gradient(90deg, ${fadeColor} 0%, ${solidColor} 22%, ${solidColor} 78%, ${fadeColor} 100%)`;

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

/**
 * Narrow, edge-faded hairline separator between transcription cards.
 *
 * Clears MUI's default bottom border and paints a 1px horizontal gradient so
 * the divider stays centered beneath the card without running full-bleed
 * across the reading column.
 */
export const transcriptionDividerSx = (
  theme: Theme,
): SystemStyleObject<Theme> => ({
  "&.MuiDivider-root": {
    margin: "4px auto",
    width: "64%",
    height: "1px",
    borderWidth: 0,
    borderBottomWidth: 0,
    background: dividerFadeGradient(ink(0.1), ink(0)),
    ...theme.applyStyles("dark", {
      background: dividerFadeGradient(highlight(0.1), highlight(0)),
    }),
  },
});
