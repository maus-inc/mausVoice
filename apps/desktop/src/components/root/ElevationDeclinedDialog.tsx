import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { FormattedMessage } from "react-intl";
import { useId } from "react";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import {
  launchNormallyAfterElevationDecline,
  quitAfterElevationDecline,
} from "../../actions/elevation.actions";
import { useAppStore } from "../../store";
import { compactDialogOrShortQuery } from "../../styles/viewport";

/**
 * Shown when the Windows UAC elevation prompt for admin-on-startup is
 * declined: the app continues running normally, and the user chooses between
 * staying in the unelevated session or closing the app.
 *
 * Mounted from AppWithLoading (not RootDialogs) so it can appear during the
 * pre-init elevation helper surface, before the dashboard router loads.
 */
export const ElevationDeclinedDialog = () => {
  const titleId = useId();
  const descriptionId = useId();
  const open = useAppStore(
    (state) => state.settings.elevationDeclinedDialogOpen,
  );

  const handleLaunchNormally = () => {
    launchNormallyAfterElevationDecline();
  };

  const handleCloseApp = () => {
    void quitAfterElevationDecline();
  };

  return (
    <Dialog
      open={open}
      onClose={handleLaunchNormally}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      sx={{
        [compactDialogOrShortQuery]: {
          "& .MuiDialog-paper": {
            margin: 1.5,
            width: "calc(100% - 24px)",
            maxHeight: "calc(100% - 24px)",
          },
        },
      }}
    >
      <DialogTitle id={titleId}>
        <FormattedMessage defaultMessage="Administrator permission declined" />
      </DialogTitle>
      <DialogContent
        role="region"
        aria-labelledby={titleId}
        tabIndex={0}
        sx={{
          minHeight: 0,
          "@media (max-height: 420px)": { pb: 1.5 },
          "&:focus-visible": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid`,
            outlineColor: "primary.main",
            outlineOffset: -2,
          },
        }}
      >
        <Typography
          id={descriptionId}
          variant="body2"
          sx={{
            color: "text.secondary",
          }}
        >
          <FormattedMessage defaultMessage="Windows declined the administrator prompt. mausVoice will keep running without administrator privileges; input capture may not work in apps that run as administrator." />
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={handleCloseApp}>
          <FormattedMessage defaultMessage="Close mausVoice" />
        </Button>
        <Button variant="contained" onClick={handleLaunchNormally} autoFocus>
          <FormattedMessage defaultMessage="Launch normally" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
