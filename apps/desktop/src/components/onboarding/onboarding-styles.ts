import type { Theme } from "@mui/material";
import { cssTransition, duration } from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { RADIUS_CARD, RADIUS_INPUT } from "../../styles/radii";
import { flatCtaShadowSx, hairline } from "../../styles/shadows";

export const getOnboardingStatusColors = (isDark: boolean) => ({
  success: isDark ? "success.main" : "success.dark",
  warningIcon: isDark ? "warning.main" : "warning.dark",
  warningText: isDark ? "warning.main" : "text.primary",
});

export const getOnboardingPrimaryButtonSx = (
  isDark: boolean,
  theme: Theme,
) => ({
  borderRadius: RADIUS_INPUT,
  px: 3,
  py: 1.05,
  minHeight: 42,
  fontWeight: 560,
  letterSpacing: "-0.012em",
  whiteSpace: "nowrap",
  transition: cssTransition(
    "transform, background-color, color, border-color",
    duration.fast,
  ),
  "& .MuiButton-endIcon": {
    transition: cssTransition("transform", duration.fast),
  },
  "&:hover:not(.Mui-disabled) .MuiButton-endIcon": {
    transform: "translateX(2px)",
  },
  ...flatCtaShadowSx(theme),
  "@media (forced-colors: active)": {
    border: "1px solid ButtonText",
  },
  "&:active": { boxShadow: "none", transform: "scale(0.975)" },
  "&.Mui-disabled": {
    bgcolor: isDark ? highlight(0.055) : ink(0.05),
    color: isDark ? highlight(0.42) : ink(0.4),
    border: isDark ? hairline.dark(0.1) : hairline.light(0.09),
    boxShadow: "none",
  },
});

export const getOnboardingStageCardSx = (isDark: boolean) => ({
  bgcolor: isDark ? "level1" : "background.paper",
  borderRadius: RADIUS_CARD,
  border: isDark ? hairline.dark(0.1) : hairline.light(0.08),
  "@media (prefers-contrast: more)": {
    borderColor: isDark ? highlight(0.32) : ink(0.32),
  },
  "@media (forced-colors: active)": {
    border: "1px solid CanvasText",
  },
  boxShadow: isDark
    ? `inset 0 1px 0 ${highlight(0.085)}, inset 0 2px 0 ${highlight(0.02)}, 0 1px 3px ${ink(0.45)}, 0 28px 60px -24px ${ink(0.88)}`
    : `inset 0 1px 0 ${highlight(0.95)}, 0 1px 2px ${ink(0.05)}, 0 20px 44px -22px ${ink(0.15)}`,
});

export const getOnboardingStageSecondaryButtonSx = (isDark: boolean) => ({
  color: "text.primary",
  typography: "labelSmall",
  fontWeight: 540,
  px: 1.5,
  py: 0.45,
  minHeight: 30,
  whiteSpace: "nowrap",
  borderRadius: RADIUS_INPUT,
  border: isDark ? hairline.dark(0.14) : hairline.light(0.11),
  bgcolor: isDark ? highlight(0.035) : "background.paper",
  transition: cssTransition("background-color, border-color", duration.fast),
  "&:hover": {
    border: isDark ? hairline.dark(0.26) : hairline.light(0.24),
    bgcolor: isDark ? highlight(0.075) : ink(0.035),
  },
});
