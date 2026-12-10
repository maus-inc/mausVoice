import { Box } from "@mui/material";

/**
 * The pill at rest beside the same pill meeting a window edge.
 *
 * A sentence cannot show a squeeze, and the row's own copy can only say what
 * happens. This draws it: the left shape is the pill at rest, the right is what
 * the pill becomes against the 1px line that stands for the window edge —
 * narrower and slightly taller, which is what the renderers actually paint.
 *
 * The two shapes are drawn at the proportions measured from the captured paint
 * frames rather than chosen for looks, and `PillEdgePicture.test.tsx` holds them
 * to those ratios. A diagram that exaggerates is worse than no diagram: someone
 * would then turn the control off expecting a bigger change than they get.
 *
 * Geometry, not illustration: outline only, one weight, the palette's own
 * muted ink, no fill, no gradient, no shadow. It is static and responses
 * nothing, because the control changes a future event rather than playing one
 * now, and it is `aria-hidden` because the row's label already says the meaning
 * in words.
 */

/** The pill's silhouette at rest, as the capture measured it. */
export const REST_SILHOUETTE = { width: 120, height: 32 } as const;

/** The same pill held against a window edge, from the same capture. */
export const EDGE_SILHOUETTE = { width: 109, height: 34 } as const;

/** The tallest shape the drawing renders at, in CSS pixels. */
const EDGE_HEIGHT = 30;

const scale = EDGE_HEIGHT / EDGE_SILHOUETTE.height;

const restWidth = REST_SILHOUETTE.width * scale;
const restHeight = REST_SILHOUETTE.height * scale;
const edgeWidth = EDGE_SILHOUETTE.width * scale;
const edgeHeight = EDGE_HEIGHT;

/** Space between the two shapes, so they read as a pair rather than one shape. */
const gap = 7;
/**
 * How far past the held capsule the edge line sits.
 *
 * The line is the thing the pill is pressed against, so it has to read as its
 * own boundary. Drawn at the capsule's own edge, the two strokes land on top of
 * each other and the result looks like one thicker border rather than a pill
 * meeting a window.
 */
const lineGap = 2;

/** The room the edge line needs, including its own stroke. */
const lineRoom = 3;
const padding = 2;

const lineX = padding + restWidth + gap + edgeWidth + lineGap;
const canvasWidth = lineX + lineRoom;
const canvasHeight = edgeHeight + padding * 2;

const strokeWidth = 1.25;

/**
 * The geometry the drawing renders, exposed so a test can check the claim the
 * picture makes — both shapes drawn to one scale — against the numbers actually
 * painted rather than against a second derivation of them.
 */
export const PILL_EDGE_PICTURE_LAYOUT = {
  canvasWidth,
  canvasHeight,
  rest: { width: restWidth, height: restHeight },
  edge: { width: edgeWidth, height: edgeHeight },
} as const;

export const PillEdgePicture = () => (
  <Box
    component="span"
    aria-hidden
    sx={{ display: "block", color: "text.secondary", mt: 0.75 }}
  >
    <svg
      width={canvasWidth}
      height={canvasHeight}
      viewBox={`0 0 ${canvasWidth} ${canvasHeight}`}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      role="presentation"
      focusable="false"
    >
      <rect
        x={padding}
        y={(canvasHeight - restHeight) / 2}
        width={restWidth}
        height={restHeight}
        rx={restHeight / 2}
      />
      {/* Held at the edge: the one dimension that changes, and why. The rest is
          in `PILL_EDGE_PICTURE_LAYOUT` above. */}
      <rect
        x={padding + restWidth + gap}
        y={padding}
        width={edgeWidth}
        height={edgeHeight}
        rx={edgeHeight / 2}
      />
      {/* The window edge itself, drawn as the one hairline it is.
          Butt caps rather than round: a round cap reaches half the stroke
          beyond the line's ends, and those ends sit on the canvas edge, so the
          cap would be clipped to a flat that is not what it claims to be. A
          window edge is also a square-ended thing. */}
      <line
        x1={lineX}
        y1={0}
        x2={lineX}
        y2={canvasHeight}
        strokeLinecap="butt"
      />
    </svg>
  </Box>
);
