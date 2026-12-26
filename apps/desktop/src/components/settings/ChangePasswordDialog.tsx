import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { useRef, useState } from "react";
import { FormattedMessage } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { getAuthRepo } from "../../repos";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { BusyButtonLabel } from "../common/BusyButtonLabel";

export const ChangePasswordDialog = () => {
  const open = useAppStore((state) => state.settings.changePasswordDialogOpen);
  const userEmail = useAppStore((state) => state.auth?.email);
  const [isSending, setIsSending] = useState(false);
  const inFlightRef = useRef(false);

  const handleClose = () => {
    if (inFlightRef.current) return;
    produceAppState((state) => {
      state.settings.changePasswordDialogOpen = false;
    });
  };

  const handleSubmit = async () => {
    if (inFlightRef.current) return;
    const state = getAppState();
    const currentEmail = state.auth?.email;
    if (!currentEmail) {
      showErrorSnackbar("No user email found");
      return;
    }

    inFlightRef.current = true;
    setIsSending(true);
    try {
      await getAuthRepo().sendPasswordResetRequest(currentEmail);
      produceAppState((draft) => {
        draft.settings.changePasswordDialogOpen = false;
      });
    } catch (error) {
      showErrorSnackbar(`Error sending password reset email: ${error}`);
    } finally {
      inFlightRef.current = false;
      setIsSending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={isSending ? undefined : handleClose}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>
        <Typography
          variant="h6"
          component="div"
          sx={{
            fontWeight: 600,
          }}
        >
          <FormattedMessage defaultMessage="Change password" />
        </Typography>
      </DialogTitle>
      <DialogContent>
        <Typography variant="body1" component="div" sx={{ mb: 2 }}>
          <FormattedMessage defaultMessage="We'll send a password reset link to your email address. Click the link in the email to create a new password." />
        </Typography>
        {userEmail && (
          <Typography variant="body2" component="div" color="textSecondary">
            <FormattedMessage
              defaultMessage="Reset link will be sent to: {email}"
              values={{ email: <strong>{userEmail}</strong> }}
            />
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose} variant="text" disabled={isSending}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          onClick={() => void handleSubmit()}
          variant="contained"
          disabled={isSending}
          aria-busy={isSending}
        >
          {isSending ? (
            <BusyButtonLabel>
              <FormattedMessage defaultMessage="Send reset link" />
            </BusyButtonLabel>
          ) : (
            <FormattedMessage defaultMessage="Send reset link" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
