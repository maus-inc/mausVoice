import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { getAuthRepo } from "../../repos";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { revealFeedback } from "./reveal-feedback";

const usePasswordResetRequest = (open: boolean) => {
  const intl = useIntl();
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const session = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    session.current += 1;
  }, [open]);
  useEffect(() => {
    if (!open) setSendError(null);
  }, [open]);
  useLayoutEffect(() => {
    if (sendError) revealFeedback(contentRef.current, errorRef.current);
  }, [sendError]);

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
      setSendError(
        intl.formatMessage({
          defaultMessage: "No email address is available for this account.",
        }),
      );
      return;
    }

    inFlightRef.current = true;
    const requestSession = session.current;
    setSendError(null);
    setIsSending(true);
    try {
      await getAuthRepo().sendPasswordResetRequest(currentEmail);
      if (session.current === requestSession) {
        produceAppState((draft) => {
          draft.settings.changePasswordDialogOpen = false;
        });
      }
    } catch (error) {
      console.error("Password reset request failed", error);
      const message = intl.formatMessage({
        defaultMessage: "Could not send the password reset email. Try again.",
      });
      if (
        session.current === requestSession &&
        getAppState().settings.changePasswordDialogOpen
      ) {
        setSendError(message);
      } else {
        showErrorSnackbar(message);
      }
    } finally {
      inFlightRef.current = false;
      setIsSending(false);
    }
  };

  return {
    isSending,
    sendError,
    contentRef,
    errorRef,
    handleClose,
    handleSubmit,
  };
};

export const ChangePasswordDialog = () => {
  const open = useAppStore((state) => state.settings.changePasswordDialogOpen);
  const userEmail = useAppStore((state) => state.auth?.email);
  const {
    isSending,
    sendError,
    contentRef,
    errorRef,
    handleClose,
    handleSubmit,
  } = usePasswordResetRequest(open);

  return (
    <Dialog
      open={open}
      onClose={isSending ? undefined : handleClose}
      fullWidth
      maxWidth="sm"
    >
      {/* DialogTitle already sets the title role's type; a nested h6 rendered
          the same words a step smaller than every other dialog heading. */}
      <DialogTitle>
        <FormattedMessage defaultMessage="Change password" />
      </DialogTitle>
      <DialogContent ref={contentRef}>
        {sendError && (
          <Alert
            ref={errorRef}
            severity="error"
            variant="outlined"
            sx={{ mb: 2, boxShadow: "none", overflowWrap: "anywhere" }}
          >
            {sendError}
          </Alert>
        )}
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
          aria-disabled={isSending || undefined}
          aria-busy={isSending || undefined}
          sx={{
            '&[aria-disabled="true"]': {
              color: "action.disabled",
              backgroundColor: "action.disabledBackground",
              boxShadow: "none",
              pointerEvents: "none",
            },
          }}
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
