/**
 * Native overlay pill — pixel recreation.
 *
 * The real pill is painted by a separate native process
 * (packages/rust_macos_pill, Cairo canvas) outside the webview, so direct
 * reuse is impossible. Every number below is copied from
 * packages/rust_pill_shared/src/{panel,metrics}.rs + rust_macos_pill draw.rs:
 *
 *  window 200×86 · pill area 48 · min 48×6 → expanded 120×32 ·
 *  radius = min(w,h)/2 capped at EXPANDED_RADIUS 16 ·
 *  bg black lerp(0.6 → 0.92, expand_t) · border white 0.3 inset 0.5px ·
 *  waveform: 3 white waves (freq .8/1.0/1.25, mult 1.6/1.35/1.05,
 *    offsets 0/.85/1.7, opacity 1/.78/.56), stroke 1.6, amplitude
 *    pill_h*0.75*clamp(level*mult, .03, 1.3), pad pill_h*0.1 ·
 *  loading: 2px track white .15, indicator 40% width white .7; with stage_text:
 *    dimmed track .08 / indicator .22 + feathered black .38 elliptical scrim ·
 *  paused: centered 40% bar white .45 on track white .1 ·
 *  idle label: Satoshi 12 white .55*expand_t ("Click to dictate") ·
 *  edge gradients: black .9*expand_t, left 18% / right 15% ·
 *  expand spring stiffness 320, critically damped (2*sqrt(k) in rust_pill_shared::spring).
 */
import { Box, Typography } from "@mui/material";
import { useReducedMotion } from "framer-motion";
import { useEffect, useRef } from "react";
import { useSpecValue } from "../lib/spec-store";

export type PillPhase = "idle" | "recording" | "loading" | "paused";

const WW = 200;
const WH = 86;
const PILL_AREA_H = 48;
const MIN_W = 48;
const MIN_H = 6;
const IDLE_BG = 0.6;
const BORDER_ALPHA = 0.3;
const SPRING_K = 320;
const SPRING_D = 2 * Math.sqrt(SPRING_K);
const LEVEL_SMOOTHING = 0.18;
const TARGET_DECAY = 0.985;
const PHASE_STEP = 0.11;
const PHASE_GAIN = 0.32;
const MIN_AMP = 0.03;
const MAX_AMP = 1.3;
const STROKE = 1.6;
const LOAD_FRAC = 0.4;
const LOAD_SPEED = 0.015;
const LOAD_TRACK_ALPHA = 0.15;
const LOAD_IND_ALPHA = 0.7;
const LOAD_DIM_TRACK_ALPHA = 0.08;
const LOAD_DIM_IND_ALPHA = 0.22;
const STAGE_TEXT_ALPHA = 0.9;
const STAGE_SCRIM_ALPHA = 0.38;
const STAGE_SCRIM_PAD_X = 8;
const STAGE_SCRIM_PAD_Y = 4;
const STAGE_SCRIM_FEATHER_X = 10;
const STAGE_SCRIM_FEATHER_Y = 7;
const LABEL_BASE_ALPHA = 0.55;

const WAVES = [
  { frequency: 0.8, multiplier: 1.6, phaseOffset: 0, opacity: 1 },
  { frequency: 1.0, multiplier: 1.35, phaseOffset: 0.85, opacity: 0.78 },
  { frequency: 1.25, multiplier: 1.05, phaseOffset: 1.7, opacity: 0.56 },
];

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const roundedRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) => {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
};

const truncateToBudget = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
): string => {
  const chars = Array.from(text);
  for (let i = chars.length - 1; i >= 1; i--) {
    const candidate = `${chars.slice(0, i).join("").trimEnd()}…`;
    if (ctx.measureText(candidate).width <= maxW) {
      return candidate;
    }
  }
  return ctx.measureText("…").width <= maxW ? "…" : "";
};

const elideTextToWidth = (
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
): string => {
  if (maxW <= 0) return "";
  if (ctx.measureText(text).width <= maxW) return text;
  return truncateToBudget(ctx, text, maxW);
};

const paintLoadingBar = (
  ctx: CanvasRenderingContext2D,
  opts: {
    rx: number;
    ry: number;
    pillW: number;
    pillH: number;
    loadOffset: number;
    reduceMotion: boolean;
    trackAlpha: number;
    indicatorAlpha: number;
  },
) => {
  const barH = 2;
  const barY = opts.ry + (opts.pillH - barH) / 2;
  const pad = opts.pillH * 0.1;
  const tx = opts.rx + pad;
  const tw = Math.max(opts.pillW - pad * 2, 0);
  if (tw <= 0) return;

  ctx.fillStyle = `rgba(255,255,255,${opts.trackAlpha.toFixed(3)})`;
  ctx.fillRect(tx, barY, tw, barH);
  const iw = tw * LOAD_FRAC;
  const effectiveOffset = opts.reduceMotion ? 0.5 : opts.loadOffset;
  const ix = tx + (tw + iw) * effectiveOffset - iw;
  const dl = Math.max(ix, tx);
  const dr = Math.min(ix + iw, tx + tw);
  if (dr > dl) {
    ctx.fillStyle = `rgba(255,255,255,${opts.indicatorAlpha.toFixed(3)})`;
    ctx.fillRect(dl, barY, dr - dl, barH);
  }
};

const paintStageScrim = (
  ctx: CanvasRenderingContext2D,
  textW: number,
  textH: number,
  opts: {
    rx: number;
    ry: number;
    pillW: number;
    pillH: number;
    expand: number;
  },
) => {
  const alpha = STAGE_SCRIM_ALPHA * Math.min(1, Math.max(0, opts.expand));
  if (alpha <= 0 || textW <= 0 || textH <= 0) return;
  const coreW = Math.min(textW + 2 * STAGE_SCRIM_PAD_X, opts.pillW);
  const coreH = Math.min(textH + 2 * STAGE_SCRIM_PAD_Y, opts.pillH);
  const outerW = Math.min(coreW + 2 * STAGE_SCRIM_FEATHER_X, opts.pillW);
  const outerH = Math.min(coreH + 2 * STAGE_SCRIM_FEATHER_Y, opts.pillH);
  const radiusX = outerW / 2;
  const radiusY = outerH / 2;
  if (radiusX <= 0 || radiusY <= 0) return;
  const centerX = opts.rx + opts.pillW / 2;
  const centerY = opts.ry + opts.pillH / 2;
  const flatFraction = Math.min(
    0.9,
    Math.max(0, Math.hypot(textW / 2 / radiusX, textH / 2 / radiusY)),
  );
  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.scale(radiusX, radiusY);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, `rgba(0,0,0,${alpha.toFixed(3)})`);
  grad.addColorStop(flatFraction, `rgba(0,0,0,${alpha.toFixed(3)})`);
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
};

const paintStageLabel = (
  ctx: CanvasRenderingContext2D,
  stage: string,
  opts: {
    rx: number;
    ry: number;
    pillW: number;
    pillH: number;
    expandedW: number;
    expand: number;
  },
) => {
  ctx.font = "12px Satoshi, system-ui, sans-serif";
  const maxW = Math.max(Math.max(opts.pillW, opts.expandedW) - 16, 0);
  const label = elideTextToWidth(ctx, stage, maxW);
  if (!label) return;
  const textW = Math.max(ctx.measureText(label).width, 1);
  paintStageScrim(ctx, textW, 12, opts);
  ctx.fillStyle = `rgba(255,255,255,${(STAGE_TEXT_ALPHA * opts.expand).toFixed(3)})`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, opts.rx + opts.pillW / 2, opts.ry + opts.pillH / 2 + 0.5);
};

const nextTargetLevel = (
  phase: PillPhase,
  reduceMotion: boolean | null,
  frame: number,
  previous: number,
) => {
  if (phase !== "recording" || reduceMotion) return previous * TARGET_DECAY;
  const next =
    0.45 +
    0.4 * Math.abs(Math.sin(frame * 0.11)) * Math.sin(frame * 0.031 + 1) ** 2 +
    0.25 * Math.abs(Math.sin(frame * 0.043 + 2));
  return Math.min(1.2, Math.max(0.1, next));
};

export const NativePillCanvas = ({
  phase,
  hovered = false,
  stageText,
  label,
  width = WW,
}: {
  phase: PillPhase;
  hovered?: boolean;
  stageText?: string | null;
  label?: string;
  width?: number;
}) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const reduceMotion = useReducedMotion();
  // Live spec values — one edit updates every pill instance site-wide.
  const expandedW = useSpecValue("native-pill", "expanded-w", 120);
  const expandedH = useSpecValue("native-pill", "expanded-h", 32);
  const radiusCap = useSpecValue("native-pill", "radius", 16);
  const bgActive = useSpecValue("native-pill", "bg-active", 0.92);
  const stateRef = useRef({
    phase,
    hovered,
    stageText,
    expandedW,
    expandedH,
    radiusCap,
    bgActive,
    reduceMotion,
  });
  stateRef.current = {
    phase,
    hovered,
    stageText,
    expandedW,
    expandedH,
    radiusCap,
    bgActive,
    reduceMotion,
  };

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = WW * dpr;
    canvas.height = WH * dpr;
    ctx.scale(dpr, dpr);

    let expand = phase === "idle" ? 0 : 1;
    let expandV = 0;
    let wavePhase = 0;
    let level = 0;
    let target = 0;
    let loadOffset = 0;
    let raf = 0;
    let t = 0;

    const frame = () => {
      const s = stateRef.current;
      const active = s.phase !== "idle";
      const targetExpand = active || s.hovered ? 1 : 0;
      // Spring integrate (semi-implicit Euler, 60fps dt)
      const dt = 1 / 60;
      const F = -SPRING_K * (expand - targetExpand) - SPRING_D * expandV;
      expandV += F * dt;
      expand += expandV * dt;
      if (s.reduceMotion) expand = targetExpand;

      // Simulated mic input while recording (deterministic shimmer)
      t += 1;
      target = nextTargetLevel(s.phase, s.reduceMotion, t, target);
      level += (target - level) * LEVEL_SMOOTHING;
      if (!s.reduceMotion) {
        wavePhase += PHASE_STEP + PHASE_GAIN * level;
        loadOffset = (loadOffset + LOAD_SPEED) % 1;
      }

      // ── paint (mirrors draw_pill) ──
      ctx.clearRect(0, 0, WW, WH);
      const pillW = lerp(MIN_W, s.expandedW, expand);
      const pillH = lerp(MIN_H, s.expandedH, expand);
      const collapsedBottom = 6;
      const expandedBottom = (PILL_AREA_H - s.expandedH) / 2;
      const bottom = lerp(collapsedBottom, expandedBottom, expand);
      const rx = (WW - pillW) / 2;
      const ry = WH - bottom - pillH;
      const radius = Math.min(Math.min(pillW, pillH) * 0.5, s.radiusCap);
      const bgAlpha = lerp(IDLE_BG, s.bgActive, expand);

      roundedRect(ctx, rx, ry, pillW, pillH, radius);
      ctx.fillStyle = `rgba(0,0,0,${bgAlpha.toFixed(3)})`;
      ctx.fill();

      const drawClipped = (fn: () => void) => {
        ctx.save();
        roundedRect(ctx, rx, ry, pillW, pillH, radius);
        ctx.clip();
        fn();
        ctx.restore();
      };

      if (expand > 0.1 && s.phase === "recording") {
        drawClipped(() => {
          const baseline = ry + pillH / 2;
          const pad = pillH * 0.1;
          const waveW = pillW - pad * 2;
          const segments = Math.max(72, Math.floor(waveW / 2));
          for (const cfg of WAVES) {
            const ampF = Math.min(
              MAX_AMP,
              Math.max(MIN_AMP, level * cfg.multiplier),
            );
            const amp = Math.max(1, pillH * 0.75 * ampF);
            ctx.strokeStyle = `rgba(255,255,255,${(cfg.opacity * expand).toFixed(3)})`;
            ctx.lineWidth = STROKE;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.beginPath();
            for (let i = 0; i <= segments; i++) {
              const tt = i / segments;
              const x = rx + pad + waveW * tt;
              const y =
                baseline +
                amp *
                  Math.sin(
                    cfg.frequency * tt * Math.PI * 2 +
                      wavePhase +
                      cfg.phaseOffset,
                  );
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }
        });
      }

      if (expand > 0.1 && s.phase === "loading") {
        drawClipped(() => {
          const stage = (s.stageText ?? "").trim();
          const [baseTrack, baseInd] = stage
            ? [LOAD_DIM_TRACK_ALPHA, LOAD_DIM_IND_ALPHA]
            : [LOAD_TRACK_ALPHA, LOAD_IND_ALPHA];
          paintLoadingBar(ctx, {
            rx,
            ry,
            pillW,
            pillH,
            loadOffset,
            reduceMotion: Boolean(s.reduceMotion),
            trackAlpha: baseTrack * expand,
            indicatorAlpha: baseInd * expand,
          });
          if (stage) {
            paintStageLabel(ctx, stage, {
              rx,
              ry,
              pillW,
              pillH,
              expandedW: s.expandedW,
              expand,
            });
          }
        });
      }

      if (expand > 0.1 && s.phase === "paused") {
        drawClipped(() => {
          const barH = 2;
          const barY = ry + (pillH - barH) / 2;
          const pad = pillH * 0.1;
          const tx = rx + pad;
          const tw = pillW - pad * 2;
          ctx.fillStyle = `rgba(255,255,255,${(0.1 * expand).toFixed(3)})`;
          ctx.fillRect(tx, barY, tw, barH);
          const iw = tw * LOAD_FRAC;
          ctx.fillStyle = `rgba(255,255,255,${(0.45 * expand).toFixed(3)})`;
          ctx.fillRect(tx + (tw - iw) / 2, barY, iw, barH);
        });
      }

      if (expand > 0.5 && s.phase === "idle" && s.hovered) {
        ctx.font = "12px Satoshi, system-ui, sans-serif";
        ctx.fillStyle = `rgba(255,255,255,${(LABEL_BASE_ALPHA * expand).toFixed(3)})`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("Click to dictate", rx + pillW / 2, ry + pillH / 2 + 0.5);
      }

      if (expand > 0.1 && s.phase !== "idle") {
        drawClipped(() => {
          const a = 0.9 * expand;
          const lw = pillW * 0.18;
          const lg = ctx.createLinearGradient(rx, 0, rx + lw, 0);
          lg.addColorStop(0, `rgba(0,0,0,${a.toFixed(3)})`);
          lg.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = lg;
          ctx.fillRect(rx, ry, lw, pillH);
          const rs = rx + pillW * 0.85;
          const rw = pillW * 0.15;
          const rg = ctx.createLinearGradient(rs, 0, rx + pillW, 0);
          rg.addColorStop(0, "rgba(0,0,0,0)");
          rg.addColorStop(1, `rgba(0,0,0,${a.toFixed(3)})`);
          ctx.fillStyle = rg;
          ctx.fillRect(rs, ry, rw, pillH);
        });
      }

      roundedRect(
        ctx,
        rx + 0.5,
        ry + 0.5,
        pillW - 1,
        pillH - 1,
        Math.max(0, radius - 0.5),
      );
      ctx.strokeStyle = `rgba(255,255,255,${BORDER_ALPHA})`;
      ctx.lineWidth = 1;
      ctx.stroke();

      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const scale = width / WW;
  return (
    <Box
      component="figure"
      aria-label={`Dictation pill, ${phase}`}
      sx={{
        m: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 0.5,
      }}
    >
      <canvas
        ref={ref}
        style={{ width, height: WH * scale, display: "block" }}
      />
      {label && (
        <Typography variant="labelSmall" color="text.secondary">
          {label}
        </Typography>
      )}
    </Box>
  );
};
