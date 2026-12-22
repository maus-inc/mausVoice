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
  px: 2.5,
  py: 1,
  minHeight: 40,
  fontWeight: 560,
  letterSpacing: "-0.01em",
  whiteSpace: "nowrap",
  transition: cssTransition("transform", duration.instant),
  ...flatCtaShadowSx(theme),
  "&:active": { boxShadow: "none", transform: "scale(0.975)" },
  "&.Mui-disabled": {
    bgcolor: isDark ? highlight(0.1) : ink(0.065),
    color: isDark ? highlight(0.38) : ink(0.38),
    border: `1px solid ${isDark ? highlight(0.08) : ink(0.06)}`,
    boxShadow: "none",
  },
});

export const getOnboardingStageCardSx = (isDark: boolean) => ({
  bgcolor: isDark ? "level1" : "background.paper",
  borderRadius: RADIUS_CARD,
  border: isDark ? hairline.dark(0.1) : hairline.light(0.08),
  boxShadow: isDark
    ? `inset 0 1px 0 ${highlight(0.075)}, 0 22px 48px -24px ${ink(0.8)}`
    : `inset 0 1px 0 ${highlight(0.9)}, 0 20px 44px -24px ${ink(0.14)}`,
});

export const getOnboardingStageSecondaryButtonSx = (isDark: boolean) => ({
  color: "text.primary",
  typography: "labelSmall",
  fontWeight: 540,
  px: 1.4,
  py: 0.45,
  minHeight: 30,
  whiteSpace: "nowrap",
  borderRadius: RADIUS_INPUT,
  border: isDark ? hairline.dark(0.13) : hairline.light(0.11),
  bgcolor: isDark ? highlight(0.035) : "background.paper",
  "&:hover": {
    border: isDark ? hairline.dark(0.24) : hairline.light(0.22),
    bgcolor: isDark ? highlight(0.07) : ink(0.03),
  },
});
