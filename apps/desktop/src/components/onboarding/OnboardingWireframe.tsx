import { Box, useTheme } from "@mui/material";
import { useId } from "react";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { highlight, ink } from "../../styles/palette";

type Pt2 = readonly [number, number];
type Pt3 = readonly [number, number, number];

type WireframePalette = {
  bg: string;
  primary: string;
  secondary: string;
  hairline: string;
  subtle: string;
  label: string;
  success: string;
  warning: string;
  topFill: string;
  frontFill: string;
  rightFill: string;
  plinthTop: string;
  plinthSide: string;
};

const DARK_WIREFRAME_COLORS = {
  primary: highlight(0.92),
  secondary: highlight(0.6),
  hairline: highlight(0.32),
  subtle: highlight(0.14),
  label: highlight(0.62),
  topFill: highlight(0.115),
  frontFill: highlight(0.058),
  rightFill: highlight(0.025),
  plinthTop: highlight(0.052),
  plinthSide: highlight(0.022),
};

const LIGHT_WIREFRAME_COLORS = {
  primary: ink(0.88),
  secondary: ink(0.54),
  hairline: ink(0.28),
  subtle: ink(0.12),
  label: ink(0.58),
  topFill: highlight(0.95),
  frontFill: ink(0.055),
  rightFill: ink(0.095),
  plinthTop: ink(0.03),
  plinthSide: ink(0.072),
};

const useWireframePalette = (): WireframePalette => {
  const theme = useTheme();
  const isDark = useIsDarkMode();
  const palette = theme.vars?.palette ?? theme.palette;
  const tones = isDark ? DARK_WIREFRAME_COLORS : LIGHT_WIREFRAME_COLORS;
  return {
    bg: palette.background.default,
    success: palette.success.main,
    warning: palette.warning.main,
    ...tones,
  };
};

// Trimetric gallery projection: horizontal flow along +X, shallow depth +Y, vertical lift +Z.
const ORIGIN_X = 230;
const ORIGIN_Y = 202;

const round1 = (n: number): number => Math.round(n * 10) / 10;

const proj = ([x, y, z]: Pt3): Pt2 => [
  round1(ORIGIN_X + x * 0.98 - y * 0.44),
  round1(ORIGIN_Y + x * 0.11 + y * 0.38 - z),
];

const polyPoints = (pts: readonly Pt3[]): string =>
  pts
    .map((pt) => {
      const [u, v] = proj(pt);
      return `${u},${v}`;
    })
    .join(" ");

const pathFrom3D = (pts: readonly Pt3[], closed = false): string => {
  const segments = pts.map((pt, index) => {
    const [u, v] = proj(pt);
    return `${index === 0 ? "M" : "L"}${u} ${v}`;
  });
  return closed ? `${segments.join(" ")} Z` : segments.join(" ");
};

type EllipseRingOptions = {
  cx: number;
  cy: number;
  z: number;
  rx: number;
  ry: number;
  steps?: number;
  startAngle?: number;
  endAngle?: number;
};

const ellipseRingPoints = ({
  cx,
  cy,
  z,
  rx,
  ry,
  steps = 20,
  startAngle = 0,
  endAngle = Math.PI * 2,
}: EllipseRingOptions): Pt3[] => {
  const pts: Pt3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const angle = startAngle + ((endAngle - startAngle) * i) / steps;
    pts.push([cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry, z]);
  }
  return pts;
};

const buildDelayRule = (
  selectors: readonly [string, number][],
  animationName: string,
  durationSec: number,
  easing: string,
): Record<string, { animation: string }> =>
  Object.fromEntries(
    selectors.map(([cls, delay]) => [
      `& .${cls}`,
      {
        animation: `${animationName} ${durationSec}s ${easing} ${delay}s infinite`,
      },
    ]),
  );

const CAD_ANIMATION_RULES: Record<string, { animation: string }> = {
  ...buildDelayRule(
    [
      ["cad-dot-a", 0],
      ["cad-dot-b", 0.45],
      ["cad-dot-c", 0.9],
      ["cad-dot-d", 1.35],
    ],
    "cadTwinkle",
    2.4,
    "ease-in-out",
  ),
  ...buildDelayRule(
    [
      ["cad-wave-1", 0],
      ["cad-wave-2", 0.25],
      ["cad-wave-3", 0.5],
      ["cad-wave-4", 0.75],
      ["cad-wave-5", 1],
      ["cad-wave-6", 1.25],
    ],
    "cadWave",
    2.4,
    "ease-in-out",
  ),
  ...buildDelayRule(
    [
      ["cad-acoustic-a", 0],
      ["cad-acoustic-b", 0.8],
    ],
    "cadAcoustic",
    2.4,
    "ease-out",
  ),
  ...buildDelayRule(
    [
      ["cad-line-1", 0],
      ["cad-line-2", 0.45],
      ["cad-line-3", 0.9],
    ],
    "cadTextLine",
    3.6,
    "ease-in-out",
  ),
};

const wireframeSx = {
  width: "100%",
  maxWidth: 540,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  "& svg": {
    width: "100%",
    height: "auto",
    overflow: "visible",
    display: "block",
  },
  "& .cad-bus": { animation: "cadBus 2.2s linear infinite" },
  "& .cad-bus-fast": { animation: "cadBus 1.35s linear infinite" },
  "& .cad-bus-slow": { animation: "cadBus 3.2s linear infinite" },
  ...CAD_ANIMATION_RULES,
  "& .cad-caret": { animation: "cadCaret 1.1s steps(2, start) infinite" },
  "& .cad-scope": { animation: "cadScope 2.8s linear infinite" },
  "& .cad-led-pulse": { animation: "cadLed 1.9s ease-in-out infinite" },
  "@keyframes cadBus": {
    from: { strokeDashoffset: 18 },
    to: { strokeDashoffset: 0 },
  },
  "@keyframes cadTwinkle": {
    "0%, 100%": { opacity: 0.22 },
    "50%": { opacity: 0.96 },
  },
  "@keyframes cadWave": {
    "0%, 100%": { opacity: 0.2 },
    "35%": { opacity: 0.96 },
    "70%": { opacity: 0.28 },
  },
  "@keyframes cadAcoustic": {
    "0%": { opacity: 0.72 },
    "100%": { opacity: 0.08 },
  },
  "@keyframes cadCaret": {
    "0%, 49%": { opacity: 1 },
    "50%, 100%": { opacity: 0 },
  },
  "@keyframes cadTextLine": {
    "0%, 100%": { opacity: 0.32 },
    "30%, 65%": { opacity: 0.88 },
  },
  "@keyframes cadScope": {
    from: { transform: "translateX(0px)" },
    to: { transform: "translateX(-48px)" },
  },
  "@keyframes cadLed": {
    "0%, 100%": { opacity: 0.45 },
    "50%": { opacity: 1 },
  },
  "@media (prefers-reduced-motion: reduce)": {
    "& svg *": {
      animation: "none !important",
      strokeDashoffset: "0 !important",
    },
  },
};

type IsoBoxProps = {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  p: WireframePalette;
  topFill?: string;
  frontFill?: string;
  rightFill?: string;
  stroke?: string;
  innerStroke?: string;
  strokeWidth?: number;
  className?: string;
};

/**
 * Watertight 3-face extruded prism painted back-to-front with opaque background
 * masking so lower geometry never bleeds through.
 */
const IsoBox = ({
  x0,
  x1,
  y0,
  y1,
  z0,
  z1,
  p,
  topFill,
  frontFill,
  rightFill,
  stroke,
  innerStroke,
  strokeWidth = 1.05,
  className,
}: IsoBoxProps) => {
  const outer = stroke ?? p.primary;
  const edge = innerStroke ?? p.hairline;
  const top: Pt3[] = [
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const front: Pt3[] = [
    [x0, y1, z0],
    [x1, y1, z0],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const right: Pt3[] = [
    [x1, y0, z0],
    [x1, y1, z0],
    [x1, y1, z1],
    [x1, y0, z1],
  ];
  const silhouette: Pt3[] = [
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y1, z1],
  ];
  return (
    <g strokeLinejoin="round" strokeLinecap="round" className={className}>
      {/* Opaque occlusion base prevents lower geometry showing through */}
      <polygon points={polyPoints(silhouette)} fill={p.bg} stroke="none" />
      <polygon
        points={polyPoints(right)}
        fill={rightFill ?? p.rightFill}
        stroke="none"
      />
      <polygon
        points={polyPoints(front)}
        fill={frontFill ?? p.frontFill}
        stroke="none"
      />
      <polygon
        points={polyPoints(top)}
        fill={topFill ?? p.topFill}
        stroke="none"
      />
      {/* Internal bevel crease lines */}
      <path
        d={pathFrom3D([
          [x0, y1, z1],
          [x1, y1, z1],
          [x1, y0, z1],
        ])}
        fill="none"
        stroke={edge}
        strokeWidth={Math.max(0.75, strokeWidth - 0.2)}
      />
      <path
        d={pathFrom3D([
          [x1, y1, z0],
          [x1, y1, z1],
        ])}
        fill="none"
        stroke={edge}
        strokeWidth={Math.max(0.75, strokeWidth - 0.2)}
      />
      {/* Outer machined silhouette */}
      <polygon
        points={polyPoints(silhouette)}
        fill="none"
        stroke={outer}
        strokeWidth={strokeWidth}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
};

const IsoCylinder = ({
  cx,
  cy,
  z0,
  z1,
  rx,
  ry,
  p,
  stroke,
  strokeWidth = 1.05,
  rings = 0,
  ringStartRatio = 0,
}: {
  cx: number;
  cy: number;
  z0: number;
  z1: number;
  rx: number;
  ry: number;
  p: WireframePalette;
  stroke?: string;
  strokeWidth?: number;
  rings?: number;
  ringStartRatio?: number;
}) => {
  const outer = stroke ?? p.primary;
  // Exact projected horizontal extremes so vertical side walls meet the caps tangentially.
  const tRight = Math.atan2(-(ry * 0.44), rx * 0.98);
  const tLeft = tRight + Math.PI;
  const topBackArc = ellipseRingPoints({
    cx,
    cy,
    z: z1,
    rx,
    ry,
    steps: 18,
    startAngle: tLeft,
    endAngle: tRight + Math.PI * 2,
  });
  const bottomFrontArc = ellipseRingPoints({
    cx,
    cy,
    z: z0,
    rx,
    ry,
    steps: 18,
    startAngle: tRight,
    endAngle: tLeft,
  });
  const topFull = ellipseRingPoints({ cx, cy, z: z1, rx, ry, steps: 28 });
  const silhouettePts: Pt3[] = [...topBackArc, ...bottomFrontArc];
  const zMin = z0 + (z1 - z0) * ringStartRatio;
  const ringZs = Array.from(
    { length: rings },
    (_, i) => zMin + ((z1 - zMin) * (i + 1)) / (rings + 1),
  );
  return (
    <g strokeLinejoin="round" strokeLinecap="round">
      <path d={pathFrom3D(silhouettePts, true)} fill={p.bg} stroke="none" />
      <path
        d={pathFrom3D(silhouettePts, true)}
        fill={p.frontFill}
        stroke="none"
      />
      <path d={pathFrom3D(topFull, true)} fill={p.topFill} stroke="none" />
      {ringZs.map((rz) => (
        <path
          key={rz}
          d={pathFrom3D(
            ellipseRingPoints({
              cx,
              cy,
              z: rz,
              rx,
              ry,
              steps: 16,
              startAngle: tRight,
              endAngle: tLeft,
            }),
          )}
          fill="none"
          stroke={p.hairline}
          strokeWidth={0.85}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path
        d={pathFrom3D(topFull, true)}
        fill="none"
        stroke={p.hairline}
        strokeWidth={0.85}
        vectorEffect="non-scaling-stroke"
      />
      <path
        d={pathFrom3D(silhouettePts, true)}
        fill="none"
        stroke={outer}
        strokeWidth={strokeWidth}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
};

const SystemPlinth = ({ p }: { p: WireframePalette }) => (
  <g aria-hidden="true">
    {/* Soft diffused tabletop shadow under plinth */}
    <polygon
      points={polyPoints([
        [-152, -40, -14],
        [156, -40, -14],
        [156, 48, -14],
        [-152, 48, -14],
      ])}
      fill={p.subtle}
      opacity={0.48}
    />
    <IsoBox
      x0={-154}
      x1={154}
      y0={-44}
      y1={44}
      z0={-9}
      z1={0}
      p={p}
      topFill={p.plinthTop}
      frontFill={p.plinthSide}
      rightFill={p.plinthSide}
      stroke={p.hairline}
      innerStroke={p.subtle}
      strokeWidth={1.05}
    />
    {/* Subtle inset chamfer border etched into the plinth plane */}
    <polygon
      points={polyPoints([
        [-144, -36, 0.2],
        [144, -36, 0.2],
        [144, 36, 0.2],
        [-144, 36, 0.2],
      ])}
      fill="none"
      stroke={p.subtle}
      strokeWidth={0.8}
      vectorEffect="non-scaling-stroke"
    />
  </g>
);

const MicStation = ({ p, cx = -108 }: { p: WireframePalette; cx?: number }) => {
  const [ax, ay] = proj([cx + 15, 0, 56]);
  return (
    <g>
      <IsoCylinder
        cx={cx}
        cy={0}
        z0={0}
        z1={5}
        rx={16}
        ry={15}
        p={p}
        stroke={p.secondary}
        strokeWidth={1}
      />
      <IsoCylinder
        cx={cx}
        cy={0}
        z0={5}
        z1={10}
        rx={7}
        ry={7}
        p={p}
        stroke={p.secondary}
        strokeWidth={0.95}
      />
      {/* Vertical stand column */}
      <path
        d={pathFrom3D([
          [cx, 0, 10],
          [cx, 0, 29],
        ])}
        fill="none"
        stroke={p.primary}
        strokeWidth={1.6}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      {/* Machined condenser capsule with acoustic grille rings on upper section */}
      <IsoCylinder
        cx={cx}
        cy={0}
        z0={29}
        z1={78}
        rx={11.5}
        ry={10.5}
        p={p}
        stroke={p.primary}
        strokeWidth={1.15}
        rings={4}
        ringStartRatio={0.44}
      />
      {/* Small acoustic wavefront arcs radiating right */}
      <path
        d={`M${ax + 5} ${ay - 10} Q${ax + 12} ${ay} ${ax + 5} ${ay + 10}`}
        fill="none"
        stroke={p.secondary}
        strokeWidth={1.05}
        strokeLinecap="round"
        className="cad-acoustic-a"
      />
      <path
        d={`M${ax + 11} ${ay - 16} Q${ax + 20} ${ay} ${ax + 11} ${ay + 16}`}
        fill="none"
        stroke={p.hairline}
        strokeWidth={0.95}
        strokeLinecap="round"
        className="cad-acoustic-b"
      />
    </g>
  );
};

const MiniPadlock3D = ({
  cx,
  cy,
  z,
  color,
  p,
}: {
  cx: number;
  cy: number;
  z: number;
  color: string;
  p: WireframePalette;
}) => {
  const [sx, sy] = proj([cx, cy, z + 10]);
  return (
    <g>
      <path
        d={`M${sx - 3.6} ${sy} V${sy - 4.4} A3.6 3.6 0 0 1 ${sx + 3.6} ${sy - 4.4} V${sy}`}
        fill="none"
        stroke={color}
        strokeWidth={1.3}
        strokeLinecap="round"
      />
      <IsoBox
        x0={cx - 6}
        x1={cx + 6}
        y0={cy - 4.5}
        y1={cy + 4.5}
        z0={z}
        z1={z + 10}
        p={p}
        stroke={color}
        innerStroke={color}
        strokeWidth={1.05}
      />
    </g>
  );
};

const SiliconDieStation = ({ p }: { p: WireframePalette }) => {
  const dots: Array<{ key: string; pt: Pt2; cls: string }> = [];
  const classes = ["cad-dot-a", "cad-dot-b", "cad-dot-c", "cad-dot-d"];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      const pt = proj([-10 + col * 6.6, -7 + row * 7, 22.2]);
      dots.push({
        key: `${row}-${col}`,
        pt,
        cls: classes[(row + col) % classes.length],
      });
    }
  }
  const frontPins = [-18, -9, 0, 9, 18];
  const sidePins = [-14, -5, 5, 14];
  return (
    <g>
      {/* Etched privacy perimeter on plinth surface */}
      <polygon
        points={polyPoints([
          [-46, -33, 0.4],
          [46, -33, 0.4],
          [46, 33, 0.4],
          [-46, 33, 0.4],
        ])}
        fill="none"
        stroke={p.success}
        strokeOpacity={0.62}
        strokeWidth={1}
        strokeDasharray="4 4"
        vectorEffect="non-scaling-stroke"
      />
      {/* Metallic PCB lead pins extending from base */}
      {frontPins.map((px) => (
        <path
          key={`fp-${px}`}
          d={pathFrom3D([
            [px, 24, 0.6],
            [px, 29, 0.6],
          ])}
          stroke={p.secondary}
          strokeWidth={1.3}
          strokeLinecap="round"
        />
      ))}
      {sidePins.map((py) => (
        <path
          key={`sp-${py}`}
          d={pathFrom3D([
            [27, py, 0.6],
            [33, py, 0.6],
          ])}
          stroke={p.secondary}
          strokeWidth={1.3}
          strokeLinecap="round"
        />
      ))}
      {/* Main silicon enclave slab */}
      <IsoBox
        x0={-27}
        x1={27}
        y0={-24}
        y1={24}
        z0={0}
        z1={15}
        p={p}
        stroke={p.primary}
        strokeWidth={1.1}
      />
      {/* Recessed raised die cap */}
      <IsoBox
        x0={-17}
        x1={17}
        y0={-15}
        y1={15}
        z0={15}
        z1={22}
        p={p}
        stroke={p.primary}
        innerStroke={p.hairline}
        strokeWidth={1}
      />
      {/* Linear-style twinkling dot-matrix compute core */}
      {dots.map((dot) => (
        <circle
          key={dot.key}
          cx={dot.pt[0]}
          cy={dot.pt[1]}
          r={1.35}
          fill={p.success}
          className={dot.cls}
        />
      ))}
      {/* Tiny 3D padlock mounted on the front boundary corner */}
      <MiniPadlock3D cx={-28} cy={33} z={0} color={p.success} p={p} />
    </g>
  );
};

const buildFrontScreenQuad = (
  x0: number,
  x1: number,
  y: number,
  z0: number,
  z1: number,
) => {
  const bl = proj([x0, y, z0]);
  const br = proj([x1, y, z0]);
  const tr = proj([x1, y, z1]);
  const tl = proj([x0, y, z1]);
  return {
    points: `${bl[0]},${bl[1]} ${br[0]},${br[1]} ${tr[0]},${tr[1]} ${tl[0]},${tl[1]}`,
    midY: round1((bl[1] + tl[1]) / 2),
    leftX: round1(Math.min(bl[0], tl[0])),
  };
};

const CloudStackStation = ({
  p,
  isStreaming,
  clipId,
}: {
  p: WireframePalette;
  isStreaming: boolean;
  clipId: string;
}) => {
  const waveDots: Array<{ key: string; pt: Pt2; cls: string }> = [];
  for (let col = 0; col < 6; col += 1) {
    for (let row = 0; row < 2; row += 1) {
      waveDots.push({
        key: `${col}-${row}`,
        pt: proj([-20 + col * 8, -7 + row * 12, 72.2]),
        cls: `cad-wave-${(col % 6) + 1}`,
      });
    }
  }
  const screen = buildFrontScreenQuad(-24, 24, 22.2, 57, 69);

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <polygon points={screen.points} />
        </clipPath>
      </defs>
      {/* Low recessed uplink pad on plinth */}
      <IsoBox
        x0={-20}
        x1={20}
        y0={-16}
        y1={16}
        z0={0}
        z1={4}
        p={p}
        stroke={p.secondary}
        strokeWidth={0.95}
      />
      {/* Structural corner riser pins connecting lower and upper relay blades */}
      {(
        [
          [-26, 18],
          [26, 18],
          [26, -18],
        ] as const
      ).map(([rx, ry]) => (
        <path
          key={`${rx}-${ry}`}
          d={pathFrom3D([
            [rx, ry, 48],
            [rx, ry, 55],
          ])}
          stroke={p.hairline}
          strokeWidth={1.05}
        />
      ))}
      {/* Vertical encrypted riser connecting pad to lower relay blade */}
      <path
        d={pathFrom3D([
          [0, 0, 4],
          [0, 0, 36],
        ])}
        fill="none"
        stroke={p.hairline}
        strokeWidth={1.2}
        strokeDasharray="3 3"
      />
      <MiniPadlock3D cx={0} cy={0} z={13} color={p.primary} p={p} />
      {/* Lower wafer blade */}
      <IsoBox
        x0={-31}
        x1={31}
        y0={-22}
        y1={22}
        z0={36}
        z1={48}
        p={p}
        stroke={p.secondary}
        strokeWidth={1.05}
      />
      {/* Recessed front vent slots on lower blade */}
      {[-18, -8, 2, 12].map((vx) => (
        <path
          key={vx}
          d={pathFrom3D([
            [vx, 22.1, 42],
            [vx + 6, 22.1, 42],
          ])}
          stroke={p.hairline}
          strokeWidth={1.3}
          strokeLinecap="round"
        />
      ))}
      {/* Upper active compute blade */}
      <IsoBox
        x0={-31}
        x1={31}
        y0={-22}
        y1={22}
        z0={55}
        z1={72}
        p={p}
        stroke={p.primary}
        strokeWidth={1.15}
      />
      {isStreaming ? (
        <g clipPath={`url(#${clipId})`}>
          <g className="cad-scope">
            <path
              d={`M${screen.leftX - 4} ${screen.midY} Q${screen.leftX + 8} ${screen.midY - 5} ${screen.leftX + 20} ${screen.midY} T${screen.leftX + 44} ${screen.midY} T${screen.leftX + 68} ${screen.midY} T${screen.leftX + 92} ${screen.midY}`}
              fill="none"
              stroke={p.primary}
              strokeWidth={1.15}
              strokeLinecap="round"
            />
          </g>
        </g>
      ) : (
        waveDots.map((dot) => (
          <circle
            key={dot.key}
            cx={dot.pt[0]}
            cy={dot.pt[1]}
            r={1.3}
            fill={p.primary}
            className={dot.cls}
          />
        ))
      )}
    </g>
  );
};

const DocumentSlabStation = ({
  p,
  cx = 108,
}: {
  p: WireframePalette;
  cx?: number;
}) => {
  const caretStart = proj([cx + 7, 11, 21.4]);
  const caretEnd = proj([cx + 7, 2, 21.4]);
  return (
    <g>
      {/* Subtle ground shadow outline projected onto plinth */}
      <polygon
        points={polyPoints([
          [cx - 23, -24, 0.2],
          [cx + 23, -24, 0.2],
          [cx + 23, 24, 0.2],
          [cx - 23, 24, 0.2],
        ])}
        fill="none"
        stroke={p.subtle}
        strokeWidth={0.85}
        strokeDasharray="3 4"
      />
      {/* Elevated floating document slab */}
      <IsoBox
        x0={cx - 24}
        x1={cx + 24}
        y0={-26}
        y1={26}
        z0={15}
        z1={21}
        p={p}
        stroke={p.primary}
        strokeWidth={1.1}
      />
      {/* Projected prose lines */}
      <path
        d={pathFrom3D([
          [cx - 14, -15, 21.3],
          [cx + 12, -15, 21.3],
        ])}
        stroke={p.secondary}
        strokeWidth={1.5}
        strokeLinecap="round"
        className="cad-line-1"
      />
      <path
        d={pathFrom3D([
          [cx - 14, -6, 21.3],
          [cx + 15, -6, 21.3],
        ])}
        stroke={p.secondary}
        strokeWidth={1.5}
        strokeLinecap="round"
        className="cad-line-2"
      />
      <path
        d={pathFrom3D([
          [cx - 14, 3, 21.3],
          [cx + 4, 3, 21.3],
        ])}
        stroke={p.secondary}
        strokeWidth={1.5}
        strokeLinecap="round"
        className="cad-line-3"
      />
      {/* Blinking vertical text-insertion caret */}
      <line
        x1={caretStart[0]}
        y1={caretStart[1]}
        x2={caretEnd[0]}
        y2={caretEnd[1]}
        stroke={p.primary}
        strokeWidth={1.6}
        strokeLinecap="round"
        className="cad-caret"
      />
    </g>
  );
};

const FloorConduit = ({
  from,
  to,
  color,
  busClass,
  p,
}: {
  from: Pt3;
  to: Pt3;
  color: string;
  busClass: string;
  p: WireframePalette;
}) => (
  <g>
    <path
      d={pathFrom3D([from, to])}
      fill="none"
      stroke={p.hairline}
      strokeWidth={1.1}
      vectorEffect="non-scaling-stroke"
    />
    <path
      d={pathFrom3D([from, to])}
      fill="none"
      stroke={color}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeDasharray="4 14"
      className={busClass}
      vectorEffect="non-scaling-stroke"
    />
  </g>
);

const IndexRuler = ({
  items,
  p,
}: {
  items: ReadonlyArray<{ x: number; label: string }>;
  p: WireframePalette;
}) => (
  <g aria-hidden="true">
    <line
      x1={64}
      y1={266}
      x2={396}
      y2={266}
      stroke={p.subtle}
      strokeWidth={0.85}
    />
    {items.map((item) => (
      <g key={item.label}>
        <line
          x1={item.x}
          y1={260}
          x2={item.x}
          y2={266}
          stroke={p.hairline}
          strokeWidth={0.85}
        />
        <text
          x={item.x}
          y={283}
          textAnchor="middle"
          fill={p.label}
          fontSize="10.2"
          fontFamily="var(--font-data)"
          letterSpacing="0.09em"
        >
          {item.label}
        </text>
      </g>
    ))}
  </g>
);

const getFlowClass = (modelTier: "fast" | "balanced" | "accurate"): string => {
  if (modelTier === "fast") return "cad-bus-fast";
  if (modelTier === "accurate") return "cad-bus-slow";
  return "cad-bus";
};

export const ProcessingWireframe = ({
  mode,
  modelTier,
  isStreaming,
}: {
  mode: "local" | "api";
  modelTier: "fast" | "balanced" | "accurate";
  isStreaming: boolean;
}) => {
  const p = useWireframePalette();
  const clipId = useId();
  const busClass = getFlowClass(modelTier);
  const micX = proj([-108, 0, 0])[0];
  const centerX = proj([0, 0, 0])[0];
  const docX = proj([108, 0, 0])[0];

  const isLocal = mode === "local";
  const busColor = isLocal ? p.success : p.primary;

  return (
    <Box
      sx={wireframeSx}
      role="img"
      aria-label={
        isLocal
          ? "Speech flows from microphone to on-device model inside a private boundary, then to your cursor"
          : "Speech flows from microphone through an encrypted uplink to your API provider, then to your cursor"
      }
    >
      <svg
        viewBox="46 98 368 198"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        focusable="false"
      >
        <SystemPlinth p={p} />
        <FloorConduit
          from={[-91, 0, 0.8]}
          to={isLocal ? [-28, 0, 0.8] : [-21, 0, 0.8]}
          color={busColor}
          busClass={busClass}
          p={p}
        />
        <FloorConduit
          from={isLocal ? [28, 0, 0.8] : [21, 0, 0.8]}
          to={[83, 0, 0.8]}
          color={busColor}
          busClass={busClass}
          p={p}
        />
        <MicStation p={p} />
        {isLocal ? (
          <SiliconDieStation p={p} />
        ) : (
          <CloudStackStation p={p} isStreaming={isStreaming} clipId={clipId} />
        )}
        <DocumentSlabStation p={p} />
        <IndexRuler
          p={p}
          items={[
            { x: micX, label: "01 MIC" },
            { x: centerX, label: isLocal ? "02 LOCAL DIE" : "02 CLOUD API" },
            { x: docX, label: "03 CURSOR" },
          ]}
        />
      </svg>
    </Box>
  );
};

type CredentialsStatus = "empty" | "unsaved" | "connected" | "reentry";

const getCredentialsAccent = (
  status: CredentialsStatus,
  p: WireframePalette,
): string => {
  if (status === "connected") return p.success;
  if (status === "unsaved" || status === "reentry") return p.warning;
  return p.primary;
};

const getKeyLift = (isSeated: boolean, isHovering: boolean): number => {
  if (isSeated) return 26;
  if (isHovering) return 46;
  return 0;
};

const VAULT_SCREW_COORDS: readonly (readonly [number, number])[] = [
  [-122, -16],
  [-70, -16],
  [-122, 16],
  [-70, 16],
];

const VaultEnclaveStation = ({
  status,
  accent,
  p,
}: {
  status: CredentialsStatus;
  accent: string;
  p: WireframePalette;
}) => {
  const isSeated = status === "connected";
  const isHovering = status === "unsaved" || status === "reentry";
  const keyLift = getKeyLift(isSeated, isHovering);
  const screwPts = VAULT_SCREW_COORDS.map(([sx, sy]) => ({
    id: `${sx}:${sy}`,
    pt: proj([sx, sy, 38.2]),
  }));

  return (
    <g>
      <IsoBox
        x0={-128}
        x1={-64}
        y0={-22}
        y1={22}
        z0={0}
        z1={38}
        p={p}
        stroke={p.primary}
        strokeWidth={1.15}
      />
      {/* Corner machined fastener dots */}
      {screwPts.map(({ id, pt: [ux, uy] }) => (
        <circle key={id} cx={ux} cy={uy} r={1.1} fill={p.hairline} />
      ))}
      {/* Top recessed key-slot channel */}
      <polygon
        points={polyPoints([
          [-104, -5, 38.2],
          [-88, -5, 38.2],
          [-88, 5, 38.2],
          [-104, 5, 38.2],
        ])}
        fill={p.bg}
        stroke={p.secondary}
        strokeWidth={0.95}
      />
      {/* Front vertical LED status strip */}
      <path
        d={pathFrom3D([
          [-116, 22.1, 10],
          [-116, 22.1, 28],
        ])}
        stroke={accent}
        strokeWidth={2.2}
        strokeLinecap="round"
        className={isHovering ? "cad-led-pulse" : undefined}
      />
      {/* Key monolith: seated inside slot when connected, hovering when ready, resting flat beside vault when empty */}
      {status === "empty" ? (
        <IsoBox
          x0={-110}
          x1={-82}
          y0={30}
          y1={36}
          z0={0}
          z1={5}
          p={p}
          stroke={p.secondary}
          strokeWidth={1}
        />
      ) : (
        <g>
          <IsoBox
            x0={-101}
            x1={-91}
            y0={-3}
            y1={3}
            z0={keyLift}
            z1={keyLift + 26}
            p={p}
            stroke={accent}
            innerStroke={accent}
            strokeWidth={1.1}
          />
          <IsoBox
            x0={-104}
            x1={-88}
            y0={-4}
            y1={4}
            z0={keyLift + 26}
            z1={keyLift + 33}
            p={p}
            stroke={accent}
            innerStroke={accent}
            strokeWidth={1.05}
          />
        </g>
      )}
    </g>
  );
};

const DeepgramScopeStation = ({
  accent,
  clipId,
  p,
}: {
  accent: string;
  clipId: string;
  p: WireframePalette;
}) => {
  const screen = buildFrontScreenQuad(72, 120, 22.2, 12, 36);
  const ledPt = proj([118, 22.2, 41]);

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <polygon points={screen.points} />
        </clipPath>
      </defs>
      {/* Monitor body chassis */}
      <IsoBox
        x0={64}
        x1={128}
        y0={-22}
        y1={22}
        z0={0}
        z1={46}
        p={p}
        stroke={p.primary}
        strokeWidth={1.15}
      />
      {/* Top vent slots */}
      {[76, 86, 96, 106].map((vx) => (
        <path
          key={vx}
          d={pathFrom3D([
            [vx, -12, 46.2],
            [vx, 8, 46.2],
          ])}
          stroke={p.hairline}
          strokeWidth={1.1}
          strokeLinecap="round"
        />
      ))}
      {/* Bezel outline */}
      <polygon
        points={screen.points}
        fill={p.bg}
        stroke={p.secondary}
        strokeWidth={0.95}
      />
      {/* Clipped dual-trace live streaming oscilloscope wave */}
      <g clipPath={`url(#${clipId})`}>
        <g className="cad-scope">
          <path
            d={`M${screen.leftX - 8} ${screen.midY} Q${screen.leftX + 4} ${screen.midY - 8.5} ${screen.leftX + 16} ${screen.midY} T${screen.leftX + 40} ${screen.midY} T${screen.leftX + 64} ${screen.midY} T${screen.leftX + 88} ${screen.midY} T${screen.leftX + 112} ${screen.midY}`}
            fill="none"
            stroke={p.primary}
            strokeWidth={1.25}
            strokeLinecap="round"
          />
          <path
            d={`M${screen.leftX - 8} ${screen.midY} Q${screen.leftX + 4} ${screen.midY + 5} ${screen.leftX + 16} ${screen.midY} T${screen.leftX + 40} ${screen.midY} T${screen.leftX + 64} ${screen.midY} T${screen.leftX + 88} ${screen.midY} T${screen.leftX + 112} ${screen.midY}`}
            fill="none"
            stroke={p.hairline}
            strokeWidth={0.95}
            strokeLinecap="round"
          />
        </g>
      </g>
      {/* Status LED dot */}
      <circle cx={ledPt[0]} cy={ledPt[1]} r={2} fill={accent} />
    </g>
  );
};

const GroqWaferRackStation = ({
  accent,
  p,
}: {
  accent: string;
  p: WireframePalette;
}) => {
  const tiers = [
    { z0: 0, z1: 12 },
    { z0: 18, z1: 30 },
    { z0: 36, z1: 48 },
  ];
  const matrix: Array<{ key: string; pt: Pt2; cls: string }> = [];
  for (let col = 0; col < 6; col += 1) {
    for (let row = 0; row < 3; row += 1) {
      matrix.push({
        key: `${col}-${row}`,
        pt: proj([74 + col * 8.4, -10 + row * 10, 48.2]),
        cls: `cad-wave-${((col + row) % 6) + 1}`,
      });
    }
  }
  return (
    <g>
      {tiers.map((tier, index) => (
        <g key={tier.z0}>
          <IsoBox
            x0={64}
            x1={128}
            y0={-22}
            y1={22}
            z0={tier.z0}
            z1={tier.z1}
            p={p}
            stroke={index === tiers.length - 1 ? p.primary : p.secondary}
            strokeWidth={index === tiers.length - 1 ? 1.15 : 1}
          />
          {[74, 88, 102].map((vx) => (
            <path
              key={vx}
              d={pathFrom3D([
                [vx, 22.1, tier.z0 + 6],
                [vx + 9, 22.1, tier.z0 + 6],
              ])}
              stroke={index === tiers.length - 1 ? accent : p.hairline}
              strokeWidth={1.3}
              strokeLinecap="round"
            />
          ))}
        </g>
      ))}
      {/* Diagonal batch dot-matrix wave sweep on top LPU wafer */}
      {matrix.map((dot) => (
        <circle
          key={dot.key}
          cx={dot.pt[0]}
          cy={dot.pt[1]}
          r={1.3}
          fill={accent}
          className={dot.cls}
        />
      ))}
    </g>
  );
};

export const CredentialsWireframe = ({
  provider,
  status,
}: {
  provider: "deepgram" | "groq";
  status: CredentialsStatus;
}) => {
  const p = useWireframePalette();
  const clipId = useId();
  const accent = getCredentialsAccent(status, p);
  const vaultX = proj([-96, 0, 0])[0];
  const centerX = proj([0, 0, 0])[0];
  const providerX = proj([96, 0, 0])[0];
  const busActive = status === "connected" || status === "unsaved";
  const busClass = status === "connected" ? "cad-bus" : "cad-bus-slow";

  return (
    <Box
      sx={wireframeSx}
      role="img"
      aria-label={
        provider === "deepgram"
          ? "API key stored locally connects directly to Deepgram live streaming"
          : "API key stored locally connects directly to Groq batch transcription"
      }
    >
      <svg
        viewBox="46 98 368 198"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        focusable="false"
      >
        <SystemPlinth p={p} />
        {/* Dual-rail direct conduit along floor plane */}
        <path
          d={pathFrom3D([
            [-64, -4, 0.8],
            [64, -4, 0.8],
          ])}
          fill="none"
          stroke={p.hairline}
          strokeWidth={1}
        />
        <path
          d={pathFrom3D([
            [-64, 4, 0.8],
            [64, 4, 0.8],
          ])}
          fill="none"
          stroke={p.hairline}
          strokeWidth={1}
        />
        {busActive && (
          <path
            d={pathFrom3D([
              [-64, 0, 0.9],
              [64, 0, 0.9],
            ])}
            fill="none"
            stroke={accent}
            strokeWidth={1.65}
            strokeLinecap="round"
            strokeDasharray="5 13"
            className={busClass}
          />
        )}
        <VaultEnclaveStation status={status} accent={accent} p={p} />
        <MiniPadlock3D cx={0} cy={0} z={0} color={accent} p={p} />
        {provider === "deepgram" ? (
          <DeepgramScopeStation accent={accent} clipId={clipId} p={p} />
        ) : (
          <GroqWaferRackStation accent={accent} p={p} />
        )}
        <IndexRuler
          p={p}
          items={[
            { x: vaultX, label: "LOCAL VAULT" },
            { x: centerX, label: "DIRECT" },
            {
              x: providerX,
              label: provider === "deepgram" ? "DEEPGRAM" : "GROQ",
            },
          ]}
        />
      </svg>
    </Box>
  );
};
