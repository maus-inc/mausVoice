import type { Theme } from "@mui/material/styles";
import type { TypographyProps } from "@mui/material/Typography";
import { cssTransition, duration, noHoverQuery } from "../../styles/motion";
import { OVERLAY_RADIUS } from "../../styles/overlay";

const coarseTouchQuery = "(hover: none) and (pointer: coarse)";
const narrowInlineToggleQuery =
  "@container typography-with-more (max-width: 480px)";

export const defaultClampStyles = (maxLines: number) => ({
  display: "-webkit-box",
  WebkitLineClamp: maxLines,
  WebkitBoxOrient: "vertical" as const,
  overflow: "hidden",
});

/** The clamp only applies while the text is collapsed. */
const normalizeSxProp = (
  baseClampStyles: Record<string, unknown>,
  shouldClamp: boolean,
  sx: TypographyProps["sx"],
): TypographyProps["sx"] => (shouldClamp ? { ...baseClampStyles, ...sx } : sx);

type CssSpacing = number | string;

/** Padding that keeps the clamped text clear of the inline toggle. */
const clampPaddingAdjustments = (
  clampPaddingRight: CssSpacing | undefined,
  inlineToggleRight: CssSpacing | undefined,
) => [
  { pr: clampPaddingRight ?? 6 },
  ...(inlineToggleRight === undefined
    ? []
    : [{ [narrowInlineToggleQuery]: { pr: 0 } }]),
];

export const resolveTypographySx = ({
  clampStyles,
  shouldClamp,
  sx,
  clampPaddingRight,
  inlineToggleRight,
}: {
  clampStyles: Record<string, unknown>;
  shouldClamp: boolean;
  sx: TypographyProps["sx"];
  clampPaddingRight: CssSpacing | undefined;
  inlineToggleRight: CssSpacing | undefined;
}) => {
  const normalized = normalizeSxProp(clampStyles, shouldClamp, sx);
  if (!shouldClamp) return normalized;

  const paddingAdjustments = clampPaddingAdjustments(
    clampPaddingRight,
    inlineToggleRight,
  );
  if (Array.isArray(normalized)) return [...normalized, ...paddingAdjustments];
  if (normalized) return [normalized, ...paddingAdjustments];
  return paddingAdjustments;
};

/**
 * The hidden measuring node mirrors the visible text's inset without clamping,
 * so its scroll height is the full, unclamped height.
 */
export const resolveHiddenTypographySx = (
  clampPaddingRight: CssSpacing | undefined,
  inlineToggleRight: CssSpacing | undefined,
  sx: TypographyProps["sx"],
) => {
  const baseDisplay = { display: "block" } as const;
  if (
    clampPaddingRight === undefined &&
    inlineToggleRight === undefined &&
    !sx
  ) {
    return baseDisplay;
  }

  const styles = Array.isArray(sx) ? [...sx] : [];
  if (sx && !Array.isArray(sx)) {
    styles.push(sx);
  }
  if (clampPaddingRight !== undefined) {
    styles.push({ pr: clampPaddingRight });
  }
  if (inlineToggleRight !== undefined) {
    styles.push({ [narrowInlineToggleQuery]: { pr: 0 } });
  }

  return [baseDisplay, ...styles];
};

export type OverlaySurface = "level0" | "level1" | "level2" | "level3";

export type ToggleStyleOptions = {
  inline: boolean;
  fontSize: number | string | undefined;
  lineHeight: number | string | undefined;
  inlineToggleRight: number | string | undefined;
  variant: TypographyProps["variant"];
  /** Surface token the inline toggle's mask paints. Defaults to level0. */
  overlaySurface?: OverlaySurface;
};

type ToggleMetrics = {
  fontSize: number | string;
  lineHeight: number | string;
  textPrimary: string;
  textSecondary: string;
};

const resolveToggleMetrics = (
  theme: Theme,
  options: ToggleStyleOptions,
): ToggleMetrics => {
  const variantKey = options.variant ?? "body2";
  const variantStyles =
    (theme.typography as Record<string, any>)[variantKey] ??
    theme.typography.body2;
  return {
    fontSize: options.fontSize ?? variantStyles.fontSize,
    lineHeight: options.lineHeight ?? variantStyles.lineHeight ?? 1.35,
    textPrimary: theme.vars?.palette.text.primary ?? theme.palette.text.primary,
    textSecondary:
      theme.vars?.palette.text.secondary ?? theme.palette.text.secondary,
  };
};

const LEVEL_FALLBACKS = (theme: Theme): Record<OverlaySurface, string> => ({
  level0: theme.palette.background.default,
  level1: theme.palette.background.paper,
  level2: theme.palette.action.hover,
  level3: theme.palette.action.selected,
});

/**
 * The revealed state for the inline control, and for the out-of-flow chip.
 * Declared once each and reused by hover, keyboard focus and touch states so
 * their interaction affordances cannot drift apart.
 */
const overlaySurfaceColor = (
  theme: Theme,
  surface: OverlaySurface | undefined = "level0",
): string => {
  const key = surface;
  const fromVars = theme.vars?.palette as unknown as
    Record<string, unknown> | undefined;
  const candidate =
    fromVars?.[key] ??
    (theme.palette as unknown as Record<string, unknown>)[key];
  return typeof candidate === "string"
    ? candidate
    : LEVEL_FALLBACKS(theme)[key];
};

const inlineRevealStyles = (
  theme: Theme,
  textPrimary: string,
  surface: OverlaySurface | undefined,
) => ({
  color: textPrimary,
  textDecorationColor: "currentColor",
  backgroundColor: overlaySurfaceColor(theme, surface),
});

const chipRevealStyles = (theme: Theme, textPrimary: string) => ({
  color: textPrimary,
  backgroundColor: theme.vars?.palette.level2 ?? theme.palette.action.hover,
});

const inlineToggleStyles = (
  theme: Theme,
  textPrimary: string,
  inlineToggleRight: number | string | undefined,
  overlaySurface: OverlaySurface | undefined,
) => {
  const surface = overlaySurfaceColor(theme, overlaySurface);
  const inlineReveal = inlineRevealStyles(theme, textPrimary, overlaySurface);
  return {
    position: "absolute" as const,
    right: inlineToggleRight ?? 0,
    bottom: inlineToggleRight === undefined ? 0 : theme.spacing(1),
    mt: 0,
    py: 0,
    borderRadius: OVERLAY_RADIUS.pill,
    // This background doubles as the truncation fade. Keep it painted on
    // reveal (a repaint would double-tone the mask) and signal interactivity
    // with color + underline instead, the link affordance for in-flow text.
    backgroundColor: surface,
    boxShadow: `-12px 0 12px ${surface}`,
    "&:hover": inlineReveal,
    "&:focus-visible": inlineReveal,
    // Touch devices have no hover state; the resting underline keeps the
    // inline disclosure recognizable. A no-pointer environment can still
    // reveal it on keyboard focus.
    [`@media ${coarseTouchQuery}`]: inlineReveal,
    ...(inlineToggleRight === undefined
      ? {}
      : {
          [narrowInlineToggleQuery]: {
            position: "static",
            right: "auto",
            bottom: "auto",
            display: "block",
            width: "fit-content",
            ml: "auto",
            mt: 0,
            backgroundColor: "transparent",
            boxShadow: "none",
            borderRadius: 0,
          },
        }),
  };
};

/** Ghost chip for the out-of-flow toggle, on the surface ladder's hover tier. */
const chipToggleStyles = (theme: Theme, textPrimary: string) => {
  const chipReveal = chipRevealStyles(theme, textPrimary);
  return {
    mt: 0.5,
    display: "inline-block",
    // Quiet chip on its own row, flush with the text column it reveals.
    ml: 0,
    px: 1,
    py: 0.25,
    borderRadius: 0.75,
    "&:hover": chipReveal,
    "&:focus-visible": chipReveal,
    // Same reasoning as the inline variant: the chip's surface tier is its
    // affordance, and a touch device never hovers.
    [`@media ${noHoverQuery}`]: chipReveal,
    "&:active": {
      backgroundColor:
        theme.vars?.palette.level3 ?? theme.palette.action.selected,
    },
  };
};

/**
 * De-emphasized at rest so the disclosure control never competes with the
 * content. The inline form is a link and the block form is a quiet chip.
 */
export const toggleButtonSx =
  (options: ToggleStyleOptions) => (theme: Theme) => {
    const metrics = resolveToggleMetrics(theme, options);
    return {
      px: 0,
      minWidth: 0,
      fontSize: metrics.fontSize,
      lineHeight: metrics.lineHeight,
      textTransform: "none",
      fontWeight: theme.typography.fontWeightMedium,
      color: metrics.textSecondary,
      textDecoration: "underline",
      textDecorationColor: "transparent",
      textUnderlineOffset: 3,
      transition: [
        cssTransition("color"),
        cssTransition("background-color"),
        cssTransition("text-decoration-color"),
        cssTransition("transform", duration.instant),
      ].join(", "),
      ...(options.inline
        ? inlineToggleStyles(
            theme,
            metrics.textPrimary,
            options.inlineToggleRight,
            options.overlaySurface,
          )
        : chipToggleStyles(theme, metrics.textPrimary)),
    };
  };
