import type { Theme } from "@mui/material";
import { cssTransition, duration } from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { RADIUS_CARD, RADIUS_INPUT } from "../../styles/radii";
import { flatCtaShadowSx, hairline } from "../../styles/shadows";

export const getOnboardingPrimaryButtonSx = (
  isDark: boolean,
  theme: Theme,
) => ({
  borderRadius: RADIUS_INPUT,
  px: 2.75,
  py: 1,
  minHeight: 40,
  fontWeight: 560,
  letterSpacing: "-0.012em",
  whiteSpace: "nowrap",
  transition: cssTransition(
    "transform, background-color, color",
    duration.fast,
  ),
  ...flatCtaShadowSx(theme),
  "&:active": { boxShadow: "none", transform: "scale(0.975)" },
  "&.Mui-disabled": {
    bgcolor: isDark ? highlight(0.07) : ink(0.055),
    color: isDark ? highlight(0.36) : ink(0.36),
    border: "1px solid transparent",
    boxShadow: "none",
  },
});

export const getOnboardingStageCardSx = (isDark: boolean) => ({
  bgcolor: isDark ? "level1" : "background.paper",
  borderRadius: RADIUS_CARD,
  border: isDark ? hairline.dark(0.11) : hairline.light(0.085),
  boxShadow: isDark
    ? `inset 0 1px 0 ${highlight(0.085)}, inset 0 2px 0 ${highlight(0.025)}, 0 1px 2px ${ink(0.45)}, 0 24px 52px -22px ${ink(0.86)}`
    : `inset 0 1px 0 ${highlight(0.92)}, 0 1px 2px ${ink(0.05)}, 0 18px 40px -20px ${ink(0.14)}`,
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
