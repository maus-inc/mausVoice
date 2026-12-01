import { IconButton } from "@mui/material";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { LoaderCircle, Pause, Play, type LucideIcon } from "lucide-react";
import { useIntl, type IntlShape } from "react-intl";
import {
  cssTransition,
  duration,
  spinContinuous,
  springPop,
} from "../../styles/motion";
import { accent, ink, onDark } from "../../styles/palette";

type AudioPlaybackButtonProps = {
  isPlaying: boolean;
  isLoading?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

type VisualKey = "loading" | "pause" | "play";

const VISUALS: Record<VisualKey, { Icon: LucideIcon }> = {
  loading: { Icon: LoaderCircle },
  pause: { Icon: Pause },
  play: { Icon: Play },
};

const visualFor = (isLoading: boolean, isPlaying: boolean): VisualKey => {
  if (isLoading) return "loading";
  return isPlaying ? "pause" : "play";
};

const labelFor = (
  intl: IntlShape,
  isLoading: boolean,
  isPlaying: boolean,
): string => {
  if (isLoading) {
    return intl.formatMessage({ defaultMessage: "Cancel audio loading" });
  }
  return isPlaying
    ? intl.formatMessage({ defaultMessage: "Pause audio" })
    : intl.formatMessage({ defaultMessage: "Play audio" });
};

/**
 * The card's primary action: a bare, quiet play glyph rather than a second
 * machined disc, so the waveform keeps the visual hierarchy (reference:
 * issue #436 mockup). Interactive affordance lives on hover/press/focus.
 */
export const AudioPlaybackButton = ({
  isPlaying,
  isLoading,
  disabled,
  onClick,
}: AudioPlaybackButtonProps) => {
  const intl = useIntl();
  const reduceMotion = useReducedMotion();
  const visual = visualFor(Boolean(isLoading), isPlaying);
  const { Icon } = VISUALS[visual];
  return (
    <IconButton
      aria-label={labelFor(intl, Boolean(isLoading), isPlaying)}
      size="small"
      onClick={onClick}
      disabled={disabled}
      sx={(theme) => ({
        width: 26,
        height: 26,
        p: 0,
        flexShrink: 0,
        borderRadius: "50%",
        color: ink(0.8),
        transition:
          `${cssTransition("background-color")}, ${cssTransition("color")}, ${cssTransition("transform", duration.instant)}`,
        "&:hover": {
          backgroundColor: ink(0.07),
          color: ink(1),
        },
        "&:active": {
          transform: "scale(0.94)",
          backgroundColor: ink(0.12),
        },
        "&.Mui-disabled": {
          color: ink(0.3),
        },
        "&.Mui-focusVisible": {
          outline: "2px solid",
          outlineColor: theme.vars?.palette.chrome ?? accent.light.main,
          outlineOffset: "2px",
        },
        ...theme.applyStyles("dark", {
          color: onDark(0.85),
          "&:hover": {
            backgroundColor: onDark(0.08),
            color: onDark(1),
          },
          "&:active": {
            backgroundColor: onDark(0.14),
          },
          "&.Mui-disabled": {
            color: onDark(0.3),
          },
        }),
      })}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={visual}
          initial={
            reduceMotion
              ? false
              : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
          }
          animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
          exit={
            reduceMotion
              ? undefined
              : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
          }
          transition={springPop}
          style={{ display: "inline-flex" }}
        >
          <motion.span
            style={{ display: "inline-flex" }}
            animate={
              visual === "loading" && !reduceMotion
                ? { rotate: 360 }
                : undefined
            }
            transition={
              visual === "loading" && !reduceMotion ? spinContinuous : undefined
            }
          >
            <Icon size={15} strokeWidth={1.7} />
          </motion.span>
        </motion.span>
      </AnimatePresence>
    </IconButton>
  );
};
