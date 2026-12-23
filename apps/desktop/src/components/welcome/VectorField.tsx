import { useEffect, useRef } from "react";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { useWindowSize } from "../../hooks/helper.hooks";
import { usePrefersReducedMotion } from "../../hooks/reduced-motion.hooks";
import { highlight, ink } from "../../styles/palette";

const GRID_SPACING = 30;
const BAR_MIN_HEIGHT = 2;
const BAR_MAX_HEIGHT = 20;
const BAR_WIDTH = 2;
const INNER_CLEAR_RADIUS_RATIO = 0.22;
const INNER_FADE_RADIUS_RATIO = 0.45;
const OUTER_FADE_RADIUS_RATIO = 0.94;
const TIME_SPEED = 0.007;

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/**
 * Calm monochrome acoustic field matching mausVoice's vertical capsule
 * waveform signature. Attenuates smoothly to zero behind the center wordmark
 * so no opaque mask patch is ever needed.
 */
export const VectorField = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { width, height } = useWindowSize();
  const isDark = useIsDarkMode();
  const prefersReducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || height <= 0) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = width / 2;
    const cy = height / 2;
    const refSpan = Math.min(width, height);
    const maxRadius = Math.hypot(cx, cy);
    const innerClear = refSpan * INNER_CLEAR_RADIUS_RATIO;
    const innerFade = Math.max(
      innerClear + 90,
      refSpan * INNER_FADE_RADIUS_RATIO,
    );
    const outerFade = maxRadius * OUTER_FADE_RADIUS_RATIO;

    const cols = Math.ceil(width / GRID_SPACING) + 1;
    const rows = Math.ceil(height / GRID_SPACING) + 1;
    const offsetX = (width - (cols - 1) * GRID_SPACING) / 2;
    const offsetY = (height - (rows - 1) * GRID_SPACING) / 2;

    const fillBase = isDark ? highlight(1) : ink(1);
    const maxAlpha = isDark ? 0.2 : 0.14;

    let animationFrameId = 0;
    let time = 0;

    const render = () => {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = fillBase;

      for (let i = 0; i < cols; i++) {
        const x = i * GRID_SPACING + offsetX;
        const dx = x - cx;
        for (let j = 0; j < rows; j++) {
          const y = j * GRID_SPACING + offsetY;
          const dy = y - cy;
          const dist = Math.hypot(dx, dy);

          // Leave a serene optical clearing around the hero wordmark without
          // any opaque backdrop patch.
          const centerMask = smoothstep(innerClear, innerFade, dist);
          if (centerMask <= 0.01) continue;

          const edgeMask = 1 - smoothstep(outerFade * 0.62, maxRadius, dist);
          const radialWave = Math.sin(dist * 0.024 - time * 1.35);
          const angle = Math.atan2(dy, dx);
          const angularRipple = Math.cos(angle * 3 + dist * 0.008 - time * 0.5);
          const energy = Math.max(
            0,
            Math.min(1, 0.44 + 0.36 * radialWave + 0.2 * angularRipple),
          );

          const barHeight =
            BAR_MIN_HEIGHT +
            energy * energy * (BAR_MAX_HEIGHT - BAR_MIN_HEIGHT);
          const alpha =
            centerMask * edgeMask * maxAlpha * (0.35 + energy * 0.65);

          ctx.globalAlpha = alpha;
          const rx = x - BAR_WIDTH / 2;
          const ry = y - barHeight / 2;
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(rx, ry, BAR_WIDTH, barHeight, BAR_WIDTH / 2);
          } else {
            ctx.rect(rx, ry, BAR_WIDTH, barHeight);
          }
          ctx.fill();
        }
      }

      ctx.globalAlpha = 1;
      if (!prefersReducedMotion) {
        time += TIME_SPEED;
        animationFrameId = requestAnimationFrame(render);
      }
    };

    render();

    return () => {
      cancelAnimationFrame(animationFrameId);
    };
  }, [width, height, isDark, prefersReducedMotion]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        zIndex: 0,
        pointerEvents: "none",
      }}
    />
  );
};
