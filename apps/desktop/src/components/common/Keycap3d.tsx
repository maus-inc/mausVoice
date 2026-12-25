import { Box, type SxProps, type Theme } from "@mui/material";
import type { SystemStyleObject } from "@mui/system";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  keycapGrain,
  keycapLabel,
  keycapLabelStack,
  keycapTravel,
} from "../../styles/keycap";
import {
  layoutKeycap,
  type KeycapLayout,
  type KeycapRatios,
  type KeycapView,
} from "./keycap3d.geometry";
import {
  capRasterOptions,
  getCachedCapRaster,
  getCapRasterAsync,
} from "./keycap3d.raster";
import { releaseCapRaster, requestCapRaster } from "./keycap3d.worker-client";
import { geistPixelTextWidth } from "./keycap3d.font-metrics";

export type Keycap3dProps = {
  /** Legend displayed over the cap face. */
  label?: React.ReactNode;
  /** Side label stacked above the legend, like "Left" over the shift glyph. */
  sublabel?: React.ReactNode;
  /** Base edge length in px. Everything else is a ratio of this. */
  size?: number;
  view?: KeycapView;
  /** Moves the cap down to indicate a press. */
  pressed?: boolean;
  /** Grain over the plastic, 0 to 1. Reduced at small raster sizes. */
  grain?: number;
  /** Camera overrides for the angle view. */
  tilt?: number;
  spin?: number;
  roll?: number;
  perspectiveFactor?: number;
  /** Geometry overrides, for tuning the shape without editing the ratios. */
  ratios?: Partial<KeycapRatios>;
  sx?: SxProps<Theme>;
};

const fontSizeForWidth = (faceSize: number, width: number): number =>
  faceSize * Math.min(0.46, 0.92 / Math.max(width, 1));

export const keycapLabelFontSize = (faceSize: number, label: string): number =>
  fontSizeForWidth(
    faceSize,
    geistPixelTextWidth(label, keycapLabel.letterSpacing),
  );

const legendWidth = (legend: React.ReactNode, spacing: number): number => {
  if (legend == null) return 0;
  return geistPixelTextWidth(
    typeof legend === "string" ? legend : "X",
    spacing,
  );
};

const MAX_LEGEND_WIDTH = 0.92;
const MAX_LEGEND_HEIGHT = 0.94;
const MAX_LEGEND_SIZE = 0.46;

type LegendMetrics = {
  legendSize: number;
  sublabelText?: string;
  sublabelScale: number;
  compact: boolean;
};

/**
 * Legend sizing for one face.
 *
 * A stacked side is sized by width only, which is fine on a large onboarding
 * cap. On the compact dashboard cap the side word drops to about 6px, so the
 * side is drawn as a single letter and the size is capped by both the face
 * width and its height. That keeps the side legible and the glyph whole
 * instead of shrinking both into an unreadable stack.
 */
const computeLegendMetrics = (
  faceSize: number,
  label: React.ReactNode,
  sublabel: React.ReactNode,
): LegendMetrics => {
  const glyphEm = legendWidth(label, keycapLabel.letterSpacing);
  if (typeof sublabel !== "string" || sublabel.length === 0) {
    return {
      legendSize: fontSizeForWidth(faceSize, glyphEm),
      sublabelScale: keycapLabelStack.scale,
      compact: false,
    };
  }

  const sideWordEm = geistPixelTextWidth(
    sublabel,
    keycapLabelStack.letterSpacing,
  );
  const stackedWidthEm = Math.max(glyphEm, sideWordEm * keycapLabelStack.scale);
  const stackedSize = fontSizeForWidth(faceSize, stackedWidthEm);
  const stackedSidePx = stackedSize * keycapLabelStack.scale;
  const wordOverflows =
    sideWordEm * keycapLabelStack.scale * stackedSize >
    faceSize * MAX_LEGEND_WIDTH;
  const compact = stackedSidePx < keycapLabelStack.minSidePx || wordOverflows;
  if (!compact) {
    return {
      legendSize: stackedSize,
      sublabelText: sublabel,
      sublabelScale: keycapLabelStack.scale,
      compact: false,
    };
  }

  const sideLetter = sublabel.trim().charAt(0).toUpperCase();
  const sideLetterEm = geistPixelTextWidth(
    sideLetter,
    keycapLabelStack.letterSpacing,
  );
  const widthEm = Math.max(
    glyphEm,
    sideLetterEm * keycapLabelStack.compactScale,
  );
  const widthLimit = (faceSize * MAX_LEGEND_WIDTH) / Math.max(widthEm, 0.001);
  const heightEm =
    1 + keycapLabelStack.compactScale * (1 + keycapLabelStack.gap);
  const heightLimit = (faceSize * MAX_LEGEND_HEIGHT) / heightEm;
  return {
    legendSize: Math.min(faceSize * MAX_LEGEND_SIZE, widthLimit, heightLimit),
    sublabelText: sideLetter,
    sublabelScale: keycapLabelStack.compactScale,
    compact: true,
  };
};

/**
 * Whole pixel sizes for the face and the side.
 *
 * The pixel face is only sharp on its own grid, so both sizes are integers. The
 * side is measured from the unrounded size so the compact letter keeps its
 * legible floor instead of losing a pixel to the glyph's floor, then clamped to
 * the glyph size so a very small face cannot overflow.
 */
const computeLegendPixels = (
  metrics: LegendMetrics,
): { legendSize: number; sublabelPx?: number } => {
  const legendSize = Math.max(1, Math.floor(metrics.legendSize));
  if (!metrics.sublabelText) return { legendSize };
  const sideFloor = metrics.compact ? keycapLabelStack.minSidePx : 1;
  const sidePx = Math.round(metrics.legendSize * metrics.sublabelScale);
  return {
    legendSize,
    sublabelPx: Math.min(legendSize, Math.max(sideFloor, sidePx)),
  };
};

const useCapLayout = (
  size: number,
  view: KeycapView,
  tilt: number | undefined,
  spin: number | undefined,
  roll: number | undefined,
  perspectiveFactor: number | undefined,
  ratios: Partial<KeycapRatios> | undefined,
) => {
  const height = ratios?.height;
  const face = ratios?.face;
  const radius = ratios?.radius;
  const faceTilt = ratios?.faceTilt;
  const dish = ratios?.dish;
  return useMemo(
    () =>
      layoutKeycap({
        size,
        view,
        tilt,
        spin,
        roll,
        perspectiveFactor,
        ratios: { height, face, radius, faceTilt, dish },
      }),
    [
      size,
      view,
      tilt,
      spin,
      roll,
      perspectiveFactor,
      height,
      face,
      radius,
      faceTilt,
      dish,
    ],
  );
};

/**
 * A keycap drawn as a rendered rounded box, so the 3/4 view on the onboarding
 * steps and the near-front view in the dashboard come from the same model and
 * cannot drift apart. See `keycap3d.geometry.ts` for the shape, the camera
 * and the shading, and `styles/keycap.ts` for the material.
 *
 * The cap is presentational. Callers own the semantics, which is the contract
 * `HotkeyBadge` already relies on.
 */
const useKeycapRaster = ({
  canvasRef,
  layout,
  grain,
  setRenderState,
}: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  layout: KeycapLayout;
  grain: number;
  setRenderState: (state: "pending" | "ready" | "fallback") => void;
}) => {
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return undefined;
    let media: MediaQueryList | undefined;
    let active = true;
    let contextLost = false;
    let generation = 0;
    let pendingRequest: Promise<ImageData> | null = null;
    let localRender: AbortController | undefined;
    const paint = () => {
      media?.removeEventListener("change", paint);
      const current = ++generation;
      if (pendingRequest) releaseCapRaster(pendingRequest);
      pendingRequest = null;
      localRender?.abort();
      localRender = undefined;
      const pixelRatio = window.devicePixelRatio || 1;
      media = window.matchMedia?.(`(resolution: ${pixelRatio}dppx)`);
      media?.addEventListener("change", paint);
      if (contextLost) return;
      const options = capRasterOptions(layout, grain, pixelRatio);
      const { scale } = options;
      canvas.width = Math.ceil(layout.width * scale);
      canvas.height = Math.ceil(layout.height * scale);
      setRenderState("pending");
      let context: CanvasRenderingContext2D | null;
      try {
        context = canvas.getContext("2d");
      } catch {
        context = null;
      }
      if (!context) {
        setRenderState("fallback");
        return;
      }
      const put = (image: ImageData) => {
        if (!active || current !== generation) return;
        try {
          context.putImageData(image, 0, 0);
          setRenderState("ready");
        } catch {
          setRenderState("fallback");
        }
      };
      const paintLocally = () => {
        if (!active || current !== generation) return;
        localRender = new AbortController();
        getCapRasterAsync(options, localRender.signal).then(put, () => {
          if (active && current === generation) setRenderState("fallback");
        });
      };
      const cached = getCachedCapRaster(options);
      if (cached) {
        put(cached);
        return;
      }
      pendingRequest = requestCapRaster(options);
      if (pendingRequest) pendingRequest.then(put, paintLocally);
      else paintLocally();
    };
    const onContextLost = () => {
      contextLost = true;
      generation += 1;
      localRender?.abort();
      localRender = undefined;
      if (pendingRequest) releaseCapRaster(pendingRequest);
      pendingRequest = null;
      setRenderState("fallback");
    };
    const onContextRestored = () => {
      contextLost = false;
      paint();
    };
    canvas.addEventListener("contextlost", onContextLost);
    canvas.addEventListener("contextrestored", onContextRestored);
    paint();
    return () => {
      active = false;
      localRender?.abort();
      if (pendingRequest) releaseCapRaster(pendingRequest);
      media?.removeEventListener("change", paint);
      canvas.removeEventListener("contextlost", onContextLost);
      canvas.removeEventListener("contextrestored", onContextRestored);
    };
  }, [layout, grain]);
};

const keycapFrameSx = ({
  showFallback,
  travel,
  layout,
}: {
  showFallback: boolean;
  travel: number;
  layout: KeycapLayout;
}): SystemStyleObject<Theme> => ({
  position: "relative",
  display: "inline-block",
  width: layout.width,
  height: layout.height,
  flexShrink: 0,
  userSelect: "none",
  ...(showFallback
    ? {
        bgcolor: "level1",
        border: "1px solid",
        borderColor: "level3",
        borderRadius: 1,
      }
    : {}),
  transform: travel === 0 ? undefined : `translateY(${travel}px)`,
  "@media (prefers-reduced-motion: reduce)": {
    transform: "none",
  },
  "@media (forced-colors: active)": {
    backgroundColor: "Canvas",
    border: "1px solid CanvasText",
    borderRadius: 1,
    "& [data-keycap-part='cap']": { visibility: "hidden" },
    "& [data-keycap-part='label']": {
      transform: "translate(-50%, -50%)",
      color: "CanvasText",
      textShadow: "none",
    },
  },
});

const KeycapCanvas = ({
  canvasRef,
  layout,
  showFallback,
}: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  layout: KeycapLayout;
  showFallback: boolean;
}) => (
  <Box
    component="canvas"
    ref={canvasRef}
    data-keycap-part="cap"
    aria-hidden
    sx={{
      display: "block",
      width: layout.width,
      height: layout.height,
      visibility: showFallback ? "hidden" : "visible",
    }}
  />
);

const hasLegendPart = (part: React.ReactNode) =>
  part !== undefined && part !== null;

const legendTransform = (
  layout: KeycapLayout,
  faceMatrix: readonly [number, number, number, number],
  showFallback: boolean,
) =>
  showFallback
    ? "translate(-50%, -50%)"
    : // A 2D matrix, not matrix3d. The perspective terms in a matrix3d put the
      // text on a composited layer that is rasterised before the projection,
      // which blurs the pixel face. The lens is long, so dropping the
      // perspective costs a sub-pixel of foreshortening and keeps the legend
      // sharp. The translate is rounded to whole pixels for the same reason.
      `translate(${Math.round(layout.faceCentreX)}px, ${Math.round(layout.faceCentreY)}px) matrix(${faceMatrix.join(", ")}, 0, 0) translate(-50%, -50%)`;

const legendSx = ({
  layout,
  legendSize,
  faceMatrix,
  showFallback,
}: {
  layout: KeycapLayout;
  legendSize: number;
  faceMatrix: readonly [number, number, number, number];
  showFallback: boolean;
}): SystemStyleObject<Theme> => ({
  position: "absolute",
  left: "50%",
  top: "50%",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  transform: legendTransform(layout, faceMatrix, showFallback),
  transformOrigin: "0 0",
  fontFamily: keycapLabel.fontFamily,
  visibility: "visible",
  lineHeight: 1,
  whiteSpace: "nowrap",
  color: showFallback ? "text.primary" : keycapLabel.color,
  textShadow: showFallback ? "none" : `0 1px 0 ${keycapLabel.shadowColor}`,
  fontSize: legendSize,
});

const KeycapLegend = ({
  label,
  sublabelText,
  sublabelPx,
  compact,
  layout,
  legendSize,
  faceMatrix,
  showFallback,
}: {
  label: React.ReactNode;
  sublabelText?: string;
  sublabelPx?: number;
  compact: boolean;
  layout: KeycapLayout;
  legendSize: number;
  faceMatrix: readonly [number, number, number, number];
  showFallback: boolean;
}) => {
  const hasSublabel = sublabelText !== undefined && sublabelPx !== undefined;
  if (!hasLegendPart(label) && !hasSublabel) return null;
  return (
    <Box
      component="span"
      data-keycap-part="label"
      sx={legendSx({ layout, legendSize, faceMatrix, showFallback })}
    >
      {hasSublabel && (
        <Box
          component="span"
          data-keycap-part="sublabel"
          data-keycap-compact={compact ? "true" : undefined}
          sx={{
            fontSize: sublabelPx,
            letterSpacing: `${keycapLabelStack.letterSpacing}em`,
            marginBottom: `${keycapLabelStack.gap}em`,
          }}
        >
          {sublabelText}
        </Box>
      )}
      {hasLegendPart(label) && (
        <Box
          component="span"
          data-keycap-part="glyph"
          sx={{ letterSpacing: `${keycapLabel.letterSpacing}em` }}
        >
          {label}
        </Box>
      )}
    </Box>
  );
};

export const Keycap3d = ({
  label,
  sublabel,
  size = 96,
  view = "front",
  pressed = false,
  grain = keycapGrain,
  tilt,
  spin,
  roll,
  perspectiveFactor,
  ratios,
  sx,
}: Keycap3dProps) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [renderState, setRenderState] = useState<
    "pending" | "ready" | "fallback"
  >("pending");
  const layout = useCapLayout(
    size,
    view,
    tilt,
    spin,
    roll,
    perspectiveFactor,
    ratios,
  );
  const metrics = computeLegendMetrics(layout.faceSize, label, sublabel);
  const { legendSize, sublabelPx } = computeLegendPixels(metrics);

  useKeycapRaster({ canvasRef, layout, grain, setRenderState });

  // Keep the shortcut readable while a worker is queued or stalled, not only
  // after it fails. The canvas and projected legend appear together when ready.
  const showFallback = renderState !== "ready";
  const travel = pressed ? size * keycapTravel : 0;
  const mergedSx = useMemo(
    () => [
      keycapFrameSx({ showFallback, travel, layout }),
      ...(Array.isArray(sx) ? sx : [sx]),
    ],
    [showFallback, travel, layout, sx],
  );

  return (
    <Box
      component="span"
      data-keycap-view={view}
      data-keycap-fallback={renderState === "fallback" ? "true" : undefined}
      sx={mergedSx}
    >
      <KeycapCanvas
        canvasRef={canvasRef}
        layout={layout}
        showFallback={showFallback}
      />
      <KeycapLegend
        label={label}
        sublabelText={metrics.sublabelText}
        sublabelPx={sublabelPx}
        compact={metrics.compact}
        layout={layout}
        legendSize={legendSize}
        faceMatrix={layout.faceMatrix}
        showFallback={showFallback}
      />
    </Box>
  );
};
