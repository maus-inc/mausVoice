import { Box } from "@mui/material";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { highlight, ink } from "../../styles/palette";

const RING_RADII = [190, 290, 405, 535, 680];
const TICK_ANGLES = Array.from({ length: 36 }, (_, idx) => idx * 10);

/**
 * Calm monochrome studio canvas behind the welcome screen. Subtle calibrated
 * polar pickup arcs and cardinal ticks evoke a precision condenser microphone
 * field with warm tonal depth and zero distracting color noise.
 */
export const VectorField = () => {
  const isDark = useIsDarkMode();

  const spotlight = isDark
    ? `radial-gradient(54% 48% at 50% 42%, ${highlight(0.11)} 0%, ${highlight(0.035)} 40%, transparent 72%)`
    : `radial-gradient(58% 50% at 50% 42%, ${highlight(0.96)} 0%, ${ink(0.025)} 54%, transparent 78%)`;
  const innerStroke = isDark ? highlight(0.14) : ink(0.11);
  const outerStroke = isDark ? highlight(0.085) : ink(0.068);
  const tickColor = isDark ? highlight(0.13) : ink(0.11);
  const majorTickColor = isDark ? highlight(0.24) : ink(0.2);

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
          const opacity = Math.max(0.32, 1 - index * 0.16);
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
                border: `1px solid ${index === 0 ? innerStroke : outerStroke}`,
                opacity,
              }}
            />
          );
        })}

        {TICK_ANGLES.map((angle) => {
          const isMajor = angle % 90 === 0;
          const tickLength = isMajor ? 11 : 5;
          return (
            <Box
              key={angle}
              sx={{
                position: "absolute",
                left: 0,
                top: 0,
                width: "1px",
                height: tickLength,
                bgcolor: isMajor ? majorTickColor : tickColor,
                transformOrigin: "50% 0",
                transform: `rotate(${angle}deg) translateY(${290 - tickLength / 2}px)`,
              }}
            />
          );
        })}
      </Box>
    </Box>
  );
};
