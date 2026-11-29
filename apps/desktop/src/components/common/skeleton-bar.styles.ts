import { keyframes } from "@mui/material/styles";
import {
  cssEase,
  reducedMotionQuery,
  skeletonPulse,
} from "../../styles/motion";

const skeletonBreath = keyframes`
  0%, 100% { opacity: ${skeletonPulse.minOpacity}; }
  50% { opacity: ${skeletonPulse.maxOpacity}; }
`;

/**
 * Shared breathing bar style for content-shaped list skeletons (#406 §4).
 *
 * Uses `skeletonPulse` from `styles/motion` and freezes at `minOpacity` under
 * `prefers-reduced-motion: reduce` so every skeleton surface shares one pulse
 * cadence and honours reduced motion identically.
 */
export const skeletonBarSx = {
  borderRadius: 0.75,
  bgcolor: "action.hover",
  animation: `${skeletonBreath} ${skeletonPulse.duration}s ${cssEase(skeletonPulse.ease)} infinite`,
  [`@media ${reducedMotionQuery}`]: {
    animation: "none",
    opacity: skeletonPulse.minOpacity,
  },
} as const;
