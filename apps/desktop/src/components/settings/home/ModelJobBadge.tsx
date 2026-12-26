import type { ApiKeyProvider } from "@maus-inc/types";
import { Box } from "@mui/material";
import type { LucideIcon } from "lucide-react";
import {
  hasProviderLogo,
  ProviderLogo,
} from "../../common/provider-logos/ProviderLogo";

/**
 * Scale presets for a job glyph paired with a bottom-right provider mark.
 *
 * - `"default"` (`24/12 px` in a `28 px` slot) balances calm parity beside
 *   `Shortcuts` while automatically stepping wide or intricate marks up to the
 *   `13 px` crisp corner size without shifting the `24 px` job-glyph spine.
 * - `"crisp"` (`26/13 px` in a `30 px` slot) enlarges both the job glyph and
 *   every corner mark uniformly for higher-density inspection or prominent slots.
 */
export type ModelJobBadgeScale = "default" | "crisp";

type ScaleGeometry = {
  slot: number;
  glyph: number;
  badge: number;
  crispBadge: number;
  offset: number;
  crispOffset: number;
  maskCenter: number;
  maskInner: number;
  maskOuter: number;
  crispMaskInner: number;
  crispMaskOuter: number;
};

const SCALE_GEOMETRY: Record<ModelJobBadgeScale, ScaleGeometry> = {
  default: {
    slot: 28,
    glyph: 24,
    badge: 12,
    crispBadge: 13,
    offset: -1,
    crispOffset: -1.5,
    maskCenter: 21,
    maskInner: 7.5,
    maskOuter: 8.5,
    crispMaskInner: 8,
    crispMaskOuter: 9,
  },
  crisp: {
    slot: 30,
    glyph: 26,
    badge: 13,
    crispBadge: 13,
    offset: -1,
    crispOffset: -1,
    maskCenter: 22.5,
    maskInner: 8,
    maskOuter: 9,
    crispMaskInner: 8,
    crispMaskOuter: 9,
  },
};

/**
 * Wide aspect-ratio (`>= 1.29:1`) or fine-stroke marks that lose optical mass
 * at `12 px`. Under `"default"`, they step up to `13 px` inside the same
 * `28 px` slot while keeping the base job glyph locked at `24 px`.
 */
const CRISP_OPTICAL_BADGE_PROVIDERS: ReadonlySet<ApiKeyProvider> = new Set([
  "openrouter",
  "deepseek",
  "azure",
  "openai",
  "cerebras",
]);

const INACTIVE_GLYPH_OPACITY = 0.62;

const resolveCornerMetrics = (
  provider: ApiKeyProvider,
  scale: ModelJobBadgeScale,
) => {
  const g = SCALE_GEOMETRY[scale];
  const usesCrispBadge =
    scale === "crisp" || CRISP_OPTICAL_BADGE_PROVIDERS.has(provider);
  const badgeSize = usesCrispBadge ? g.crispBadge : g.badge;
  const offset = usesCrispBadge ? g.crispOffset : g.offset;
  const inner = usesCrispBadge ? g.crispMaskInner : g.maskInner;
  const outer = usesCrispBadge ? g.crispMaskOuter : g.maskOuter;
  const mask = `radial-gradient(circle at ${g.maskCenter}px ${g.maskCenter}px, transparent ${inner}px, black ${outer}px)`;
  return { badgeSize, offset, mask };
};

type ModelJobBadgeProps = {
  /** Shared Lucide job glyph (`AudioLines`, `WandSparkles`, `MessagesSquare`). */
  Glyph: LucideIcon;
  /** Configured provider whose mark overlays the bottom-right corner. */
  provider?: ApiKeyProvider;
  /** Size preset: `"default"` (`24/12 px`, `13 px` optical boost) or `"crisp"` (`26/13 px`). */
  scale?: ModelJobBadgeScale;
  /** Softens unbadged inactive rows (`Off`, `Not configured`) so active rows lead. */
  muted?: boolean;
};

/**
 * Keeps the stock job glyph visible while overlaying a smaller provider mark in
 * its bottom-right corner via a transparent radial CSS mask cutout.
 *
 * Uses a single-layer gradient (`WebkitMaskImage` before `maskImage`, no
 * `mask-composite`) so hover and active row fills flow seamlessly through the
 * cutout across WKWebView, WebKitGTK, and WebView2 with zero opaque halo ring.
 */
export const ModelJobBadge = ({
  Glyph,
  provider,
  scale = "default",
  muted = false,
}: ModelJobBadgeProps) => {
  const geometry = SCALE_GEOMETRY[scale];
  const badgedProvider =
    provider && hasProviderLogo(provider) ? provider : null;
  const corner = badgedProvider
    ? resolveCornerMetrics(badgedProvider, scale)
    : null;

  return (
    <Box
      component="span"
      data-job-badge
      data-badge-scale={scale}
      sx={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        width: geometry.slot,
        height: geometry.slot,
        lineHeight: 0,
      }}
    >
      <Box
        component="span"
        data-job-glyph
        data-masked={corner ? "true" : "false"}
        sx={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          color: "text.secondary",
          opacity: muted && !corner ? INACTIVE_GLYPH_OPACITY : 1,
          ...(corner
            ? {
                WebkitMaskImage: corner.mask,
                maskImage: corner.mask,
                WebkitMaskRepeat: "no-repeat",
                maskRepeat: "no-repeat",
              }
            : {}),
        }}
      >
        <Glyph size={geometry.glyph} strokeWidth={1.9} />
      </Box>
      {badgedProvider && corner && (
        <ProviderLogo
          provider={badgedProvider}
          size={corner.badgeSize}
          data-badge-provider={badgedProvider}
          data-badge-size={corner.badgeSize}
          sx={{
            position: "absolute",
            right: corner.offset,
            bottom: corner.offset,
          }}
        />
      )}
    </Box>
  );
};
