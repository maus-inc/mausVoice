import { Box, useTheme } from "@mui/material";
import { useId } from "react";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { highlight, ink } from "../../styles/palette";

type WireframePalette = {
  bg: string;
  primary: string;
  secondary: string;
  hairline: string;
  subtle: string;
  label: string;
  success: string;
  warning: string;
  accentFill: string;
};

const DARK_WIREFRAME_COLORS = {
  primary: highlight(0.82),
  secondary: highlight(0.46),
  hairline: highlight(0.22),
  subtle: highlight(0.11),
  label: highlight(0.5),
  accentFill: highlight(0.05),
};

const LIGHT_WIREFRAME_COLORS = {
  primary: ink(0.78),
  secondary: ink(0.42),
  hairline: ink(0.2),
  subtle: ink(0.1),
  label: ink(0.48),
  accentFill: ink(0.035),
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

const wireframeSx = {
  width: "100%",
  maxWidth: 440,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  "& svg": {
    width: "100%",
    height: "auto",
    overflow: "visible",
  },
  "& .wf-draw": {
    strokeDasharray: "1 2",
    strokeDashoffset: 0,
    animation: "wfDraw 0.9s cubic-bezier(0.22, 1, 0.36, 1) both",
  },
  "& .wf-draw-d1": { animationDelay: "0.08s" },
  "& .wf-draw-d2": { animationDelay: "0.2s" },
  "& .wf-draw-d3": { animationDelay: "0.34s" },
  "& .wf-flow": {
    animation: "wfFlow 1.9s linear infinite",
  },
  "& .wf-flow-slow": {
    animation: "wfFlow 3.2s linear infinite",
  },
  "& .wf-pulse": {
    transformBox: "fill-box",
    transformOrigin: "center",
    animation: "wfPulse 2.6s ease-in-out infinite",
  },
  "& .wf-wave-a": {
    transformBox: "fill-box",
    transformOrigin: "center",
    animation: "wfWaveArc 2.4s ease-out infinite",
  },
  "& .wf-wave-b": {
    transformBox: "fill-box",
    transformOrigin: "center",
    animation: "wfWaveArc 2.4s ease-out 0.8s infinite",
  },
  "& .wf-wave-c": {
    transformBox: "fill-box",
    transformOrigin: "center",
    animation: "wfWaveArc 2.4s ease-out 1.6s infinite",
  },
  "& .wf-caret": {
    animation: "wfCaret 1.15s steps(2, start) infinite",
  },
  "& .wf-spin": {
    transformBox: "fill-box",
    transformOrigin: "center",
    animation: "wfSpin 14s linear infinite",
  },
  "& .wf-line-1": {
    strokeDasharray: "1 2",
    animation: "wfTextLine 3.6s ease-in-out infinite",
  },
  "& .wf-line-2": {
    strokeDasharray: "1 2",
    animation: "wfTextLine 3.6s ease-in-out 0.35s infinite",
  },
  "& .wf-line-3": {
    strokeDasharray: "1 2",
    animation: "wfTextLine 3.6s ease-in-out 0.7s infinite",
  },
  "& .wf-batch-1": {
    transformBox: "fill-box",
    transformOrigin: "left center",
    animation: "wfBatch 2.4s ease-in-out infinite",
  },
  "& .wf-batch-2": {
    transformBox: "fill-box",
    transformOrigin: "left center",
    animation: "wfBatch 2.4s ease-in-out 0.45s infinite",
  },
  "& .wf-batch-3": {
    transformBox: "fill-box",
    transformOrigin: "left center",
    animation: "wfBatch 2.4s ease-in-out 0.9s infinite",
  },
  "& .wf-scope": {
    animation: "wfScope 2.8s linear infinite",
  },
  "@keyframes wfDraw": {
    from: { strokeDashoffset: 1 },
    to: { strokeDashoffset: 0 },
  },
  "@keyframes wfFlow": {
    from: { strokeDashoffset: 32 },
    to: { strokeDashoffset: 0 },
  },
  "@keyframes wfPulse": {
    "0%, 100%": { opacity: 0.45, transform: "scale(0.95)" },
    "50%": { opacity: 1, transform: "scale(1.06)" },
  },
  "@keyframes wfWaveArc": {
    "0%": { opacity: 0.65, transform: "translateX(0) scale(0.92)" },
    "100%": { opacity: 0, transform: "translateX(8px) scale(1.25)" },
  },
  "@keyframes wfCaret": {
    "0%, 49%": { opacity: 1 },
    "50%, 100%": { opacity: 0.15 },
  },
  "@keyframes wfSpin": {
    from: { transform: "rotate(0deg)" },
    to: { transform: "rotate(360deg)" },
  },
  "@keyframes wfTextLine": {
    "0%": { strokeDashoffset: 1, opacity: 0.25 },
    "35%, 80%": { strokeDashoffset: 0, opacity: 0.9 },
    "100%": { strokeDashoffset: 0, opacity: 0.25 },
  },
  "@keyframes wfBatch": {
    "0%, 100%": { opacity: 0.25, transform: "scaleX(0.75)" },
    "45%": { opacity: 0.95, transform: "scaleX(1)" },
  },
  "@keyframes wfScope": {
    from: { transform: "translateX(0)" },
    to: { transform: "translateX(-48px)" },
  },
  "@media (prefers-reduced-motion: reduce)": {
    "& svg *": {
      animation: "none !important",
      strokeDashoffset: "0 !important",
    },
  },
};

const BlueprintFrame = ({ p }: { p: WireframePalette }) => (
  <g fill="none" stroke={p.hairline} strokeWidth="1" aria-hidden="true">
    {/* Corner registration crosshairs */}
    <path d="M18 30h14M25 23v14" />
    <path d="M388 30h14M395 23v14" />
    <path d="M18 310h14M25 303v14" />
    <path d="M388 310h14M395 303v14" />
    {/* Outer datum rails */}
    <line
      x1="44"
      y1="30"
      x2="376"
      y2="30"
      stroke={p.subtle}
      strokeDasharray="2 6"
    />
    <line
      x1="44"
      y1="310"
      x2="376"
      y2="310"
      stroke={p.subtle}
      strokeDasharray="2 6"
    />
    {/* Subtle center reference line */}
    <line
      x1="36"
      y1="170"
      x2="384"
      y2="170"
      stroke={p.subtle}
      strokeDasharray="2 8"
    />
  </g>
);

const MicGlyph = ({ p }: { p: WireframePalette }) => (
  <g fill="none" strokeLinecap="round" strokeLinejoin="round">
    {/* Acoustic wave arcs */}
    <path
      d="M84 148c8 10 8 30 0 40"
      stroke={p.secondary}
      strokeWidth="1.2"
      className="wf-wave-a"
    />
    <path
      d="M91 141c12 15 12 42 0 54"
      stroke={p.hairline}
      strokeWidth="1.1"
      className="wf-wave-b"
    />
    <path
      d="M98 134c16 20 16 54 0 68"
      stroke={p.subtle}
      strokeWidth="1"
      className="wf-wave-c"
    />
    {/* Capsule */}
    <rect
      x="54"
      y="142"
      width="22"
      height="38"
      rx="11"
      stroke={p.primary}
      strokeWidth="1.35"
      pathLength="1"
      className="wf-draw"
    />
    {/* Grille lines */}
    <line
      x1="59"
      y1="152"
      x2="71"
      y2="152"
      stroke={p.hairline}
      strokeWidth="1"
    />
    <line
      x1="59"
      y1="159"
      x2="71"
      y2="159"
      stroke={p.hairline}
      strokeWidth="1"
    />
    <line
      x1="59"
      y1="166"
      x2="71"
      y2="166"
      stroke={p.hairline}
      strokeWidth="1"
    />
    {/* U-yoke mount */}
    <path
      d="M48 164c0 15 8 24 17 24s17-9 17-24"
      stroke={p.primary}
      strokeWidth="1.2"
      pathLength="1"
      className="wf-draw wf-draw-d1"
    />
    <line
      x1="65"
      y1="188"
      x2="65"
      y2="202"
      stroke={p.primary}
      strokeWidth="1.2"
    />
    <line
      x1="53"
      y1="202"
      x2="77"
      y2="202"
      stroke={p.primary}
      strokeWidth="1.3"
    />
    <text
      x="65"
      y="236"
      textAnchor="middle"
      fill={p.label}
      fontSize="8.5"
      fontFamily="var(--font-data)"
      letterSpacing="0.16em"
    >
      01 MIC
    </text>
  </g>
);

const DocumentGlyph = ({ p }: { p: WireframePalette }) => (
  <g fill="none" strokeLinecap="round" strokeLinejoin="round">
    <path
      d="M324 134h40l14 14v56a6 6 0 0 1-6 6h-48a6 6 0 0 1-6-6v-64a6 6 0 0 1 6-6Z"
      stroke={p.primary}
      strokeWidth="1.3"
      fill={p.accentFill}
      pathLength="1"
      className="wf-draw wf-draw-d2"
    />
    <path d="M364 134v14h14" stroke={p.secondary} strokeWidth="1.1" />
    <line
      x1="330"
      y1="162"
      x2="365"
      y2="162"
      stroke={p.primary}
      strokeWidth="1.5"
      pathLength="1"
      className="wf-line-1"
    />
    <line
      x1="330"
      y1="176"
      x2="360"
      y2="176"
      stroke={p.secondary}
      strokeWidth="1.4"
      pathLength="1"
      className="wf-line-2"
    />
    <line
      x1="330"
      y1="190"
      x2="348"
      y2="190"
      stroke={p.secondary}
      strokeWidth="1.4"
      pathLength="1"
      className="wf-line-3"
    />
    <line
      x1="353"
      y1="185"
      x2="353"
      y2="196"
      stroke={p.primary}
      strokeWidth="1.5"
      className="wf-caret"
    />
    <text
      x="348"
      y="236"
      textAnchor="middle"
      fill={p.label}
      fontSize="8.5"
      fontFamily="var(--font-data)"
      letterSpacing="0.16em"
    >
      03 CURSOR
    </text>
  </g>
);

const LocalChipNode = ({
  p,
  ringCount,
}: {
  p: WireframePalette;
  ringCount: 1 | 2 | 3;
}) => {
  const pins = [-22, -7, 7, 22];
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      {/* Privacy boundary enclosing mic + on-device processor */}
      <rect
        x="36"
        y="94"
        width="234"
        height="156"
        rx="18"
        stroke={p.hairline}
        strokeWidth="1"
        strokeDasharray="4 5"
      />
      {/* Padlock mark on top perimeter */}
      <g transform="translate(141 82)">
        <rect
          x="0"
          y="7"
          width="24"
          height="16"
          rx="3"
          fill={p.bg}
          stroke={p.success}
          strokeWidth="1.15"
        />
        <path
          d="M6 7V4a6 6 0 0 1 12 0v3"
          stroke={p.success}
          strokeWidth="1.15"
        />
        <circle cx="12" cy="15" r="1.7" fill={p.success} className="wf-pulse" />
      </g>
      {/* CPU pins */}
      {pins.map((offset) => (
        <g key={offset} stroke={p.secondary} strokeWidth="1.15">
          <line x1={206 + offset} y1="126" x2={206 + offset} y2="136" />
          <line x1={206 + offset} y1="204" x2={206 + offset} y2="214" />
          <line x1="162" y1={170 + offset} x2="172" y2={170 + offset} />
          <line x1="240" y1={170 + offset} x2="250" y2={170 + offset} />
        </g>
      ))}
      {/* Package & inner die */}
      <rect
        x="172"
        y="136"
        width="68"
        height="68"
        rx="10"
        stroke={p.primary}
        strokeWidth="1.4"
        fill={p.accentFill}
        pathLength="1"
        className="wf-draw wf-draw-d1"
      />
      <rect
        x="184"
        y="148"
        width="44"
        height="44"
        rx="6"
        stroke={p.secondary}
        strokeWidth="1"
      />
      {/* Model tier concentric rings */}
      <circle
        cx="206"
        cy="170"
        r="7"
        stroke={p.success}
        strokeWidth="1.25"
        className="wf-pulse"
      />
      {ringCount >= 2 && (
        <circle
          cx="206"
          cy="170"
          r="13"
          stroke={p.secondary}
          strokeWidth="1"
          strokeDasharray="3 3"
          className="wf-spin"
        />
      )}
      {ringCount === 3 && (
        <circle
          cx="206"
          cy="170"
          r="18"
          stroke={p.hairline}
          strokeWidth="0.9"
        />
      )}
      <text
        x="206"
        y="236"
        textAnchor="middle"
        fill={p.label}
        fontSize="8.5"
        fontFamily="var(--font-data)"
        letterSpacing="0.16em"
      >
        02 ON-DEVICE
      </text>
    </g>
  );
};

const ApiCloudNode = ({
  p,
  isStreaming,
}: {
  p: WireframePalette;
  isStreaming: boolean;
}) => {
  const clipId = useId();
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      {/* Cloud wireframe */}
      <path
        d="M174 196h64a16 16 0 0 0 2-31.9 22 22 0 0 0-42.6-6.2A18 18 0 0 0 174 196Z"
        stroke={p.primary}
        strokeWidth="1.35"
        fill={p.accentFill}
        pathLength="1"
        className="wf-draw wf-draw-d1"
      />
      {/* Streaming sine wave vs batch chunks inside cloud */}
      {isStreaming ? (
        <g clipPath={`url(#${clipId})`}>
          <defs>
            <clipPath id={clipId}>
              <rect x="174" y="164" width="64" height="24" />
            </clipPath>
          </defs>
          <path
            d="M170 176c6-10 12 10 18 0s12-10 18 0 12-10 18 0 12-10 18 0 12-10 18 0 12-10 18 0"
            stroke={p.primary}
            strokeWidth="1.25"
            className="wf-scope"
          />
        </g>
      ) : (
        <g stroke={p.primary} strokeWidth="2.5">
          <line x1="186" y1="170" x2="210" y2="170" className="wf-batch-1" />
          <line x1="186" y1="177" x2="226" y2="177" className="wf-batch-2" />
          <line x1="186" y1="184" x2="218" y2="184" className="wf-batch-3" />
        </g>
      )}
      {/* Encrypted uplink lock */}
      <g transform="translate(120 154)">
        <circle
          cx="10"
          cy="16"
          r="11"
          stroke={p.hairline}
          strokeWidth="1"
          fill={p.bg}
        />
        <rect
          x="5.5"
          y="14.5"
          width="9"
          height="7"
          rx="1.5"
          stroke={p.primary}
          strokeWidth="1.1"
        />
        <path
          d="M7.5 14.5v-2a2.5 2.5 0 0 1 5 0v2"
          stroke={p.primary}
          strokeWidth="1.1"
        />
      </g>
      <text
        x="206"
        y="236"
        textAnchor="middle"
        fill={p.label}
        fontSize="8.5"
        fontFamily="var(--font-data)"
        letterSpacing="0.16em"
      >
        02 CLOUD API
      </text>
    </g>
  );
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
  const isLocal = mode === "local";
  const ringCount: 1 | 2 | 3 =
    modelTier === "fast" ? 1 : modelTier === "accurate" ? 3 : 2;
  const traceColor = isLocal ? p.success : p.primary;

  return (
    <Box sx={wireframeSx} aria-hidden="true">
      <svg
        viewBox="0 0 420 340"
        fill="none"
        role="presentation"
        focusable="false"
      >
        <BlueprintFrame p={p} />
        {/* Signal traces */}
        <line
          x1="100"
          y1="170"
          x2="162"
          y2="170"
          stroke={p.hairline}
          strokeWidth="1.1"
        />
        <line
          x1="100"
          y1="170"
          x2="162"
          y2="170"
          stroke={traceColor}
          strokeWidth="1.4"
          strokeDasharray="6 10"
          className="wf-flow"
        />
        <line
          x1="250"
          y1="170"
          x2="314"
          y2="170"
          stroke={p.hairline}
          strokeWidth="1.1"
        />
        <line
          x1="250"
          y1="170"
          x2="314"
          y2="170"
          stroke={traceColor}
          strokeWidth="1.4"
          strokeDasharray="6 10"
          className="wf-flow-slow"
        />
        <MicGlyph p={p} />
        {isLocal ? (
          <LocalChipNode p={p} ringCount={ringCount} />
        ) : (
          <ApiCloudNode p={p} isStreaming={isStreaming} />
        )}
        <DocumentGlyph p={p} />
      </svg>
    </Box>
  );
};

const getKeyVaultPalette = (
  p: WireframePalette,
  status: "empty" | "unsaved" | "connected" | "reentry",
) => {
  if (status === "connected") {
    return {
      ringColor: p.success,
      keyColor: p.success,
      keyInnerColor: p.success,
      dash: undefined,
      orbitClass: "wf-pulse",
    };
  }
  const pending = status === "unsaved" || status === "reentry";
  return {
    ringColor: pending ? p.warning : p.hairline,
    keyColor: p.primary,
    keyInnerColor: p.secondary,
    dash: pending ? "5 5" : undefined,
    orbitClass: pending ? "wf-spin" : undefined,
  };
};

const KeyVaultNode = ({
  p,
  status,
}: {
  p: WireframePalette;
  status: "empty" | "unsaved" | "connected" | "reentry";
}) => {
  const { ringColor, keyColor, keyInnerColor, dash, orbitClass } =
    getKeyVaultPalette(p, status);

  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      {/* Calibration orbit ring */}
      <circle
        cx="94"
        cy="170"
        r="52"
        stroke={ringColor}
        strokeWidth="1.15"
        strokeDasharray={dash}
        className={orbitClass}
      />
      {/* Shield contour */}
      <path
        d="M94 126l32 13v24c0 22-14 37-32 45-18-8-32-23-32-45v-24l32-13Z"
        stroke={p.primary}
        strokeWidth="1.3"
        fill={p.accentFill}
        pathLength="1"
        className="wf-draw"
      />
      {/* Wireframe skeleton key */}
      <circle cx="84" cy="168" r="9" stroke={keyColor} strokeWidth="1.35" />
      <circle cx="84" cy="168" r="2.5" stroke={keyInnerColor} strokeWidth="1" />
      <line
        x1="93"
        y1="168"
        x2="115"
        y2="168"
        stroke={keyColor}
        strokeWidth="1.35"
      />
      <line
        x1="106"
        y1="168"
        x2="106"
        y2="175"
        stroke={keyColor}
        strokeWidth="1.3"
      />
      <line
        x1="112"
        y1="168"
        x2="112"
        y2="177"
        stroke={keyColor}
        strokeWidth="1.3"
      />
      <text
        x="94"
        y="246"
        textAnchor="middle"
        fill={p.label}
        fontSize="8.5"
        fontFamily="var(--font-data)"
        letterSpacing="0.16em"
      >
        LOCAL VAULT
      </text>
    </g>
  );
};

const ProviderChamberNode = ({
  p,
  provider,
}: {
  p: WireframePalette;
  provider: "deepgram" | "groq";
}) => {
  const clipId = useId();
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <rect
        x="266"
        y="124"
        width="110"
        height="92"
        rx="14"
        stroke={p.primary}
        strokeWidth="1.35"
        fill={p.accentFill}
        pathLength="1"
        className="wf-draw wf-draw-d1"
      />
      {/* Header divider & status pips */}
      <line
        x1="266"
        y1="146"
        x2="376"
        y2="146"
        stroke={p.hairline}
        strokeWidth="1"
      />
      <circle cx="280" cy="135" r="2.2" stroke={p.secondary} strokeWidth="1" />
      <circle cx="290" cy="135" r="2.2" stroke={p.secondary} strokeWidth="1" />
      <text
        x="362"
        y="138"
        textAnchor="end"
        fill={p.label}
        fontSize="7.5"
        fontFamily="var(--font-data)"
        letterSpacing="0.12em"
      >
        {provider === "deepgram" ? "LIVE" : "BATCH"}
      </text>

      {provider === "deepgram" ? (
        <g clipPath={`url(#${clipId})`}>
          <defs>
            <clipPath id={clipId}>
              <rect x="278" y="156" width="86" height="48" />
            </clipPath>
          </defs>
          <path
            d="M270 180c8-18 16 18 24 0s16-18 24 0 16-18 24 0 16-18 24 0 16-18 24 0 16-18 24 0"
            stroke={p.primary}
            strokeWidth="1.4"
            className="wf-scope"
          />
          <path
            d="M270 180c8 10 16-10 24 0s16 10 24 0 16 10 24 0 16 10 24 0 16 10 24 0 16 10 24 0"
            stroke={p.secondary}
            strokeWidth="1"
            className="wf-scope"
          />
        </g>
      ) : (
        <g stroke={p.primary} strokeWidth="1.2">
          <rect
            x="284"
            y="160"
            width="74"
            height="10"
            rx="3"
            stroke={p.hairline}
          />
          <rect
            x="284"
            y="176"
            width="74"
            height="10"
            rx="3"
            stroke={p.hairline}
          />
          <rect
            x="284"
            y="192"
            width="74"
            height="10"
            rx="3"
            stroke={p.hairline}
          />
          <line
            x1="290"
            y1="165"
            x2="346"
            y2="165"
            strokeWidth="2.4"
            className="wf-batch-1"
          />
          <line
            x1="290"
            y1="181"
            x2="338"
            y2="181"
            strokeWidth="2.4"
            className="wf-batch-2"
          />
          <line
            x1="290"
            y1="197"
            x2="352"
            y2="197"
            strokeWidth="2.4"
            className="wf-batch-3"
          />
        </g>
      )}

      <text
        x="321"
        y="246"
        textAnchor="middle"
        fill={p.label}
        fontSize="8.5"
        fontFamily="var(--font-data)"
        letterSpacing="0.16em"
      >
        {provider === "deepgram" ? "DEEPGRAM" : "GROQ"}
      </text>
    </g>
  );
};

export const CredentialsWireframe = ({
  provider,
  status,
}: {
  provider: "deepgram" | "groq";
  status: "empty" | "unsaved" | "connected" | "reentry";
}) => {
  const p = useWireframePalette();
  const conduitColor = status === "connected" ? p.success : p.primary;

  return (
    <Box sx={wireframeSx} aria-hidden="true">
      <svg
        viewBox="0 0 420 340"
        fill="none"
        role="presentation"
        focusable="false"
      >
        <BlueprintFrame p={p} />
        {/* Dual-rail direct conduit */}
        <line
          x1="150"
          y1="164"
          x2="192"
          y2="164"
          stroke={p.hairline}
          strokeWidth="1"
        />
        <line
          x1="150"
          y1="176"
          x2="192"
          y2="176"
          stroke={p.hairline}
          strokeWidth="1"
        />
        <line
          x1="220"
          y1="164"
          x2="262"
          y2="164"
          stroke={p.hairline}
          strokeWidth="1"
        />
        <line
          x1="220"
          y1="176"
          x2="262"
          y2="176"
          stroke={p.hairline}
          strokeWidth="1"
        />
        <line
          x1="150"
          y1="164"
          x2="192"
          y2="164"
          stroke={conduitColor}
          strokeWidth="1.35"
          strokeDasharray="6 10"
          className="wf-flow"
        />
        <line
          x1="150"
          y1="176"
          x2="192"
          y2="176"
          stroke={conduitColor}
          strokeWidth="1.2"
          strokeDasharray="4 12"
          className="wf-flow-slow"
        />
        <line
          x1="220"
          y1="164"
          x2="262"
          y2="164"
          stroke={conduitColor}
          strokeWidth="1.35"
          strokeDasharray="6 10"
          className="wf-flow"
        />
        <line
          x1="220"
          y1="176"
          x2="262"
          y2="176"
          stroke={conduitColor}
          strokeWidth="1.2"
          strokeDasharray="4 12"
          className="wf-flow-slow"
        />
        {/* Direct encrypted node */}
        <rect
          x="192"
          y="156"
          width="28"
          height="28"
          rx="7"
          fill={p.bg}
          stroke={conduitColor}
          strokeWidth="1.15"
        />
        <rect
          x="201"
          y="169"
          width="10"
          height="8"
          rx="1.5"
          stroke={conduitColor}
          strokeWidth="1.1"
        />
        <path
          d="M203 169v-2.2a3 3 0 0 1 6 0V169"
          stroke={conduitColor}
          strokeWidth="1.1"
        />
        <text
          x="206"
          y="201"
          textAnchor="middle"
          fill={p.label}
          fontSize="7.5"
          fontFamily="var(--font-data)"
          letterSpacing="0.14em"
        >
          DIRECT
        </text>
        <KeyVaultNode p={p} status={status} />
        <ProviderChamberNode p={p} provider={provider} />
      </svg>
    </Box>
  );
};
