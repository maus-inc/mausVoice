import { keyframes } from "@mui/material/styles";
import { usePrefersReducedMotion } from "../../hooks/reduced-motion.hooks";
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
const skeletonBarSx = {
  borderRadius: 0.75,
  bgcolor: "action.hover",
  opacity: skeletonPulse.minOpacity,
  animation: `${skeletonBreath} ${skeletonPulse.duration}s ${cssEase(skeletonPulse.ease)} infinite`,
  [`@media ${reducedMotionQuery}`]: {
    animation: "none",
    opacity: skeletonPulse.minOpacity,
  },
} as const;

export const getSkeletonBarSx = (prefersReducedMotion: boolean) =>
  prefersReducedMotion
    ? ({
        ...skeletonBarSx,
        animation: "none",
        opacity: skeletonPulse.minOpacity,
      } as const)
    : skeletonBarSx;

/**
 * Resolves `skeletonBarSx` against both the OS `prefers-reduced-motion` media
 * query and the application's `<MotionConfig>` reduced-motion context (#406 §5).
 */
export const useSkeletonBarSx = () =>
  getSkeletonBarSx(usePrefersReducedMotion());
