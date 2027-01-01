import { Box, IconButton, Tooltip } from "@mui/material";
import { useReducedMotion } from "framer-motion";
import { ArrowUp, Check, CircleAlert, LoaderCircle } from "lucide-react";
import { useIntl } from "react-intl";
import { openUpdateDialog } from "../../actions/updater.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { UpdaterStatus } from "../../state/updater.state";
import { useAppStore } from "../../store";
import {
  cssTransition,
  duration,
  tooltipOpenDelayMs,
} from "../../styles/motion";
import { accent } from "../../styles/palette";

/** 32 matches the footer row height, so the hit area fills the row. */
const BUTTON_SIZE = 32;
const RING_SIZE = 26;
const RING_STROKE = 2;
const GLYPH_SIZE = 17;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
/**
 * The shortest arc that still reads as "started". A transfer that has reported
 * its first chunk but no length yet would otherwise draw nothing at all, which
 * is indistinguishable from an idle control.
 */
const MIN_ARC = RING_CIRCUMFERENCE * 0.08;

const ringSpinKeyframes = {
  from: { transform: "rotate(-90deg)" },
  to: { transform: "rotate(270deg)" },
};

const glyphSpinKeyframes = {
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
};

/**
 * A thin ring around the glyph: determinate once the server reports a length,
 * a spinning arc before that.
 *
 * The ring is the size of the control rather than a separate progress bar so
 * the rail keeps one line and the version label never moves. Reduced motion
 * stops the spin and leaves the track, which the label and the tooltip already
 * describe in words.
 */
const UpdateProgressRing = ({
  progress,
  indeterminate,
}: {
  progress: number | null;
  indeterminate: boolean;
}) => {
  const dark = useIsDarkMode();
  const reduceMotion = useReducedMotion();
  const arc = indeterminate
    ? RING_CIRCUMFERENCE * 0.25
    : Math.max(MIN_ARC, RING_CIRCUMFERENCE * (progress ?? 0));

  return (
    <Box
      component="svg"
      aria-hidden="true"
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      sx={{
        position: "absolute",
        inset: 0,
        m: "auto",
        width: RING_SIZE,
        height: RING_SIZE,
      }}
    >
      <Box
        component="circle"
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={RING_STROKE}
        sx={{ stroke: (theme) => theme.palette.divider }}
      />
      <Box
        component="circle"
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        fill="none"
        strokeWidth={RING_STROKE}
        strokeLinecap="round"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={RING_CIRCUMFERENCE - arc}
        sx={{
          stroke: dark ? accent.dark.main : accent.light.main,
          transformOrigin: "50% 50%",
          transform: "rotate(-90deg)",
          transition: cssTransition("stroke-dashoffset", duration.instant),
          ...(indeterminate && !reduceMotion
            ? {
                animation: "updaterRingSpin 1.2s linear infinite",
                "@keyframes updaterRingSpin": ringSpinKeyframes,
              }
            : {}),
        }}
      />
    </Box>
  );
};

const UpdateStatusGlyph = ({
  status,
  progress,
}: {
  status: UpdaterStatus;
  progress: number | null;
}) => {
  switch (status) {
    case "downloading":
      return (
        <>
          <UpdateProgressRing
            progress={progress}
            indeterminate={progress == null}
          />
          <ArrowUp size={GLYPH_SIZE} strokeWidth={1.9} aria-hidden="true" />
        </>
      );
    case "awaitingInstall":
      return <Check size={GLYPH_SIZE} strokeWidth={2} aria-hidden="true" />;
    case "installing":
      return (
        <Box
          component="span"
          sx={{
            display: "flex",
            animation: "updaterGlyphSpin 1.2s linear infinite",
            "@keyframes updaterGlyphSpin": glyphSpinKeyframes,
          }}
        >
          <LoaderCircle
            size={GLYPH_SIZE}
            strokeWidth={1.9}
            aria-hidden="true"
          />
        </Box>
      );
    case "error":
      return (
        <Box component="span" sx={{ display: "flex", color: "error.main" }}>
          <CircleAlert size={GLYPH_SIZE} strokeWidth={1.9} aria-hidden="true" />
        </Box>
      );
    default:
      return <ArrowUp size={GLYPH_SIZE} strokeWidth={1.9} aria-hidden="true" />;
  }
};

/**
 * The sidebar's persistent update entry point.
 *
 * It replaces the old "Update ready" tile, which only existed while an offer
 * was untouched: starting the download removed it, so the only sign that a
 * transfer was running lived in a dialog the user had been told they could not
 * close. The control now covers the whole lifecycle and stays put, so the
 * dialog can be dismissed without the update disappearing from the app.
 *
 * Clicking always opens the dialog. The control never starts a download or an
 * install on its own, so a stray click cannot replace the running app.
 */
export const UpdateStatusControl = () => {
  const intl = useIntl();
  const status = useAppStore((state) => state.updater.status);
  const progress = useAppStore((state) => state.updater.downloadProgress);
  const availableVersion = useAppStore(
    (state) => state.updater.availableVersion,
  );

  const versionLabel = availableVersion ?? "";

  const label = (() => {
    switch (status) {
      case "downloading":
        return progress == null
          ? intl.formatMessage({ defaultMessage: "Download in progress" })
          : intl.formatMessage(
              { defaultMessage: "Downloading update, {percent} percent" },
              { percent: Math.round(Math.max(0, Math.min(1, progress)) * 100) },
            );
      case "awaitingInstall":
        return intl.formatMessage({
          defaultMessage: "Update ready to install",
        });
      case "installing":
        return intl.formatMessage({ defaultMessage: "Install in progress" });
      case "error":
        return intl.formatMessage({
          defaultMessage: "Update installation failed",
        });
      default:
        return intl.formatMessage(
          { defaultMessage: "Update available, version {version}" },
          { version: versionLabel },
        );
    }
  })();

  return (
    <Tooltip title={label} enterDelay={tooltipOpenDelayMs}>
      <IconButton
        aria-label={label}
        onClick={() => void openUpdateDialog()}
        sx={{
          position: "relative",
          width: BUTTON_SIZE,
          height: BUTTON_SIZE,
          p: 0,
          color: "text.secondary",
          transition: cssTransition("color"),
          "&:hover": { color: "text.primary" },
        }}
      >
        <UpdateStatusGlyph status={status} progress={progress} />
      </IconButton>
    </Tooltip>
  );
};
