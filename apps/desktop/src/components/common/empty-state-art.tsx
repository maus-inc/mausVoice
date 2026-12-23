import {
  Box,
  keyframes,
  useMediaQuery,
  type SxProps,
  type Theme,
} from "@mui/material";
import {
  cssEase,
  duration,
  easeOutCubic,
  reducedMotionQuery,
} from "../../styles/motion";

const VIEW_BOX = "0 0 160 120";
const STROKE_WIDTH = 1.5;

/**
 * The figure draws itself once, then stops. It never loops, because WCAG 2.2.2
 * applies to any moving content that runs longer than five seconds, decorative
 * or not, and would then require a pause control beside the message.
 */
export const EMPTY_STATE_ART_TIMING = {
  drawMs: Math.round(duration.draw * 1000),
  staggerMs: 22,
  settleMs: Math.round(duration.fast * 1000),
  iterations: 1,
} as const;

const { drawMs, staggerMs, settleMs } = EMPTY_STATE_ART_TIMING;

const drawOn = keyframes`
  from {
    stroke-dashoffset: 1;
  }
  to {
    stroke-dashoffset: 0;
  }
`;

const settle = keyframes`
  from {
    opacity: 0;
    transform: translateY(2px);
  }
  to {
    opacity: 1;
    transform: none;
  }
`;

const roundedRect = (
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) => {
  const right = x + width;
  const bottom = y + height;
  return [
    `M${x + radius} ${y}`,
    `H${right - radius}`,
    `A${radius} ${radius} 0 0 1 ${right} ${y + radius}`,
    `V${bottom - radius}`,
    `A${radius} ${radius} 0 0 1 ${right - radius} ${bottom}`,
    `H${x + radius}`,
    `A${radius} ${radius} 0 0 1 ${x} ${bottom - radius}`,
    `V${y + radius}`,
    `A${radius} ${radius} 0 0 1 ${x + radius} ${y}`,
    "Z",
  ].join("");
};

const circle = (cx: number, cy: number, radius: number) =>
  `M${cx - radius} ${cy}a${radius} ${radius} 0 1 0 ${radius * 2} 0a${radius} ${radius} 0 1 0 ${-radius * 2} 0`;

type ArtPart = {
  d: string;
  /** A filled mark rather than a stroke, used for a masked key's dots. */
  dot?: boolean;
};

export type EmptyStateArtVariant =
  "history" | "dictionary" | "styles" | "apps" | "keys" | "chat";

const HISTORY_BARS = [6, 14, 22, 30, 24, 16, 26, 12, 18, 8, 5];

const FIGURES: Record<EmptyStateArtVariant, readonly ArtPart[]> = {
  history: [
    { d: roundedRect(16, 34, 128, 52, 8) },
    { d: circle(44, 60, 12) },
    { d: "M41 53.5L50 60L41 66.5Z" },
    ...HISTORY_BARS.map((height, index) => {
      const x = 64 + index * 7;
      return { d: `M${x} ${60 - height / 2}V${60 + height / 2}` };
    }),
  ],
  dictionary: [
    { d: roundedRect(10, 40, 56, 40, 8) },
    { d: "M20 54H52" },
    { d: "M20 66H40" },
    { d: "M72 60H86" },
    { d: "M82 55L87 60L82 65" },
    { d: roundedRect(94, 40, 56, 40, 8) },
    { d: "M104 54H140" },
    { d: "M104 66H124" },
  ],
  styles: [
    { d: roundedRect(14, 22, 84, 76, 8) },
    { d: "M26 40H82" },
    { d: "M26 50H74" },
    { d: "M26 60H82" },
    { d: "M26 70H62" },
    { d: "M108 44H146" },
    { d: circle(122, 44, 4) },
    { d: roundedRect(108, 60, 38, 18, 9) },
    { d: circle(137, 69, 5) },
  ],
  apps: [
    { d: roundedRect(12, 38, 44, 44, 9) },
    { d: roundedRect(24, 50, 20, 20, 5) },
    { d: "M62 60H70" },
    { d: "M76 60H84" },
    { d: "M90 60H98" },
    { d: roundedRect(104, 38, 44, 44, 9) },
    { d: "M114 50H138" },
    { d: "M114 58H138" },
    { d: "M114 66H128" },
  ],
  keys: [
    { d: roundedRect(14, 36, 132, 52, 9) },
    ...[30, 40, 50, 60, 70].map((x) => ({
      d: circle(x, 58, 2),
      dot: true,
    })),
    { d: circle(104, 58, 7) },
    { d: "M111 58H130" },
    { d: "M124 58V66" },
    { d: "M30 72H70" },
  ],
  chat: [
    { d: roundedRect(12, 20, 84, 34, 10) },
    { d: "M30 54L26 64L42 54" },
    { d: "M26 34H72" },
    { d: "M26 44H56" },
    { d: roundedRect(56, 68, 92, 34, 10) },
    { d: "M126 102L130 112L112 102" },
    { d: "M70 82H136" },
    { d: "M70 92H104" },
  ],
};

export type EmptyStateArtProps = {
  /** Which surface the figure previews. One figure per empty surface. */
  variant: EmptyStateArtVariant;
  sx?: SxProps<Theme>;
};

/**
 * Line art for a settled empty state: a hairline preview of the surface the
 * person is about to fill, in the app's own ink. It is decorative, so it is
 * hidden from assistive technology, and the message beside it carries the
 * meaning. Reduced motion renders it already drawn.
 */
export const EmptyStateArt = ({ variant, sx }: EmptyStateArtProps) => {
  const prefersReducedMotion = useMediaQuery(reducedMotionQuery);
  const parts = FIGURES[variant];

  return (
    <Box
      component="svg"
      aria-hidden="true"
      focusable="false"
      viewBox={VIEW_BOX}
      data-empty-art={variant}
      data-motion={prefersReducedMotion ? "reduced" : "draw"}
      sx={[
        {
          display: "block",
          width: 160,
          height: 120,
          flexShrink: 0,
          color: "text.secondary",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: STROKE_WIDTH,
          strokeLinecap: "round",
          strokeLinejoin: "round",
        },
        !prefersReducedMotion && {
          animation: `${settle} ${settleMs}ms ${cssEase(easeOutCubic)} both`,
          "& path": {
            strokeDasharray: 1,
            strokeDashoffset: 1,
            animation: `${drawOn} ${drawMs}ms ${cssEase(easeOutCubic)} forwards`,
          },
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {parts.map((part, index) => (
        <path
          key={`${variant}-${index}`}
          d={part.d}
          pathLength={1}
          fill={part.dot ? "currentColor" : undefined}
          stroke={part.dot ? "none" : undefined}
          style={
            prefersReducedMotion
              ? undefined
              : { animationDelay: `${index * staggerMs}ms` }
          }
        />
      ))}
    </Box>
  );
};
