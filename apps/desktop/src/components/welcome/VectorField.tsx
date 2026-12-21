import { Box } from "@mui/material";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { usePrefersReducedMotion } from "../../hooks/reduced-motion.hooks";
import { highlight, ink } from "../../styles/palette";

const RING_RADII = [220, 340, 470, 610, 760];

/**
 * Calm monochrome studio canvas behind the welcome screen. Subtle concentric
 * acoustic arcs evoke a quiet microphone pickup field without competing with
 * the foreground mark, headline, and primary action.
 */
export const VectorField = () => {
  const isDark = useIsDarkMode();
  const prefersReducedMotion = usePrefersReducedMotion();

  const spotlight = isDark
    ? `radial-gradient(62% 52% at 50% 40%, ${highlight(0.065)} 0%, ${highlight(0.02)} 42%, transparent 74%)`
    : `radial-gradient(62% 52% at 50% 40%, ${highlight(0.9)} 0%, ${ink(0.015)} 48%, transparent 76%)`;
  const strokeColor = isDark ? highlight(0.055) : ink(0.05);
  const innerStrokeColor = isDark ? highlight(0.085) : ink(0.075);

  return (
    <Box
      aria-hidden="true"
      sx={{
        position: "absolute",
        inset: 0,
        zIndex: 0,
        overflow: "hidden",
        pointerEvents: "none",
        backgroundImage: spotlight,
      }}
    >
      <Box
        sx={{
          position: "absolute",
          left: "50%",
          top: "44%",
          width: 0,
          height: 0,
          transform: "translate(-50%, -50%)",
        }}
      >
        {RING_RADII.map((radius, index) => {
          const size = radius * 2;
          const opacity = Math.max(0.28, 1 - index * 0.16);
          return (
            <Box
              key={radius}
              sx={{
                position: "absolute",
                left: -radius,
                top: -radius,
                width: size,
                height: size,
                borderRadius: "50%",
                border: `1px solid ${index === 0 ? innerStrokeColor : strokeColor}`,
                opacity,
                transition: prefersReducedMotion
                  ? "none"
                  : "opacity 400ms cubic-bezier(0.23, 1, 0.32, 1)",
              }}
            />
          );
        })}
      </Box>
    </Box>
  );
};
