import { useMediaQuery } from "@mui/material";
import { useReducedMotion } from "framer-motion";
import { reducedMotionQuery } from "../styles/motion";

/**
 * Honours both the operating-system `prefers-reduced-motion: reduce` media
 * query and the application's `<MotionConfig>` preference (#406 §5).
 */
export const usePrefersReducedMotion = (): boolean => {
  const mediaReducedMotion = useMediaQuery(reducedMotionQuery);
  const appReducedMotion =
    typeof useReducedMotion === "function" ? useReducedMotion() : false;
  return mediaReducedMotion || Boolean(appReducedMotion);
};
