import { Box } from "@mui/material";

/**
 * Window-control glyph geometry, authored in CSS pixels inside a
 * `CAPTION_GLYPH_SIZE` box.
 *
 * Three rules decide every number here, and all three come from the approved
 * Windows caption reference rather than from taste:
 *
 * - The box is 16 CSS pixels, the size the caption icons have always shipped
 *   at. The reference draws them no larger, so nothing here grows the icons to
 *   make them read better.
 * - The stroke is a whole CSS pixel of 2. A 1.33px stroke (what a 2-unit stroke
 *   on a 24-unit icon paints at 16px) lands between device pixels at 100%
 *   display scaling, so the renderer blurs it, and the glyph reads soft at
 *   exactly the size where it needs to read sharp. Measured against the
 *   reference, the painted stroke is 0.05 to 0.06 of the bar height, which is
 *   this value at `TITLE_BAR_HEIGHT`.
 * - Glyph edges sit on whole CSS pixels so the stroke covers whole pixels too.
 *   That is why the reference's fractional measurements (a 10.9px minus, an
 *   8.5px painted cross) land on the nearest whole spans that stay centred in
 *   the 16px box: 12px and a 10px diagonal, which paints 11.4px with its 2px
 *   stroke.
 *
 * The reference also fixes the proportions between the three: the cross stays
 * smaller than the maximize outline, and the minus is a short thick bar rather
 * than a full-width rule. Drawing all three at the box edge is what made the
 * cluster read as three equal, unlabelled targets. The cross sits at the upper
 * end of that smaller band because the packaged Windows close read as too small
 * against the native Fluent close, whose Dismiss glyph fills about three
 * quarters of its box; the maximize grew two pixels in height so the cross
 * stays the smaller of the two.
 */
export const CAPTION_GLYPH_SIZE = 16;
export const CAPTION_GLYPH_STROKE = 2;

type CaptionGlyphShape =
  | { kind: "path"; d: string }
  | {
      kind: "rect";
      x: number;
      y: number;
      width: number;
      height: number;
      rx: number;
    };

export type CaptionGlyphName = "minimize" | "maximize" | "close";

export const CAPTION_GLYPHS: Record<CaptionGlyphName, CaptionGlyphShape> = {
  minimize: { kind: "path", d: "M2 8H14" },
  maximize: { kind: "rect", x: 1, y: 2, width: 14, height: 12, rx: 1 },
  close: { kind: "path", d: "M3 3L13 13M13 3L3 13" },
};

/**
 * One caption glyph. Drawn as a real SVG path instead of an animated icon node
 * so the stroke width and the pixel grid stay under this component's control;
 * `currentColor` carries the button's hover, press and focus colours.
 */
export const CaptionGlyph = ({ name }: { name: CaptionGlyphName }) => {
  const shape = CAPTION_GLYPHS[name];
  return (
    <Box
      component="svg"
      aria-hidden="true"
      focusable="false"
      viewBox={`0 0 ${CAPTION_GLYPH_SIZE} ${CAPTION_GLYPH_SIZE}`}
      width={CAPTION_GLYPH_SIZE}
      height={CAPTION_GLYPH_SIZE}
      fill="none"
      stroke="currentColor"
      strokeWidth={CAPTION_GLYPH_STROKE}
      sx={{ display: "block", flexShrink: 0 }}
    >
      {shape.kind === "path" ? (
        <path d={shape.d} />
      ) : (
        <rect
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
        />
      )}
    </Box>
  );
};
