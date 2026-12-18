import { useMediaQuery } from "@mui/material";
import { MotionConfigContext } from "framer-motion";
import { createContext, useContext } from "react";
import { reducedMotionQuery } from "../styles/motion";

const FallbackMotionConfigContext = createContext<{
  reducedMotion?: "always" | "never" | "user";
}>({});

const defaultMotionConfig = (
  MotionConfigContext as unknown as { _currentValue?: unknown } | undefined
)?._currentValue;

/**
 * Honours both the operating-system `prefers-reduced-motion: reduce` media
 * query (observed live via `useMediaQuery`) and the application's
 * `<MotionConfig>` policy (`"always"` / `"never"` / `"user"`) (#406 §5).
 */
export const usePrefersReducedMotion = (): boolean => {
  const mediaReducedMotion = useMediaQuery(reducedMotionQuery);
  const motionConfig = useContext(
    MotionConfigContext ?? FallbackMotionConfigContext,
  );
  if (motionConfig?.reducedMotion === "always") {
    return true;
  }
  if (
    motionConfig !== defaultMotionConfig &&
    motionConfig?.reducedMotion === "never"
  ) {
    return false;
  }
  return mediaReducedMotion;
};
