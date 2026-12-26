import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
} from "@mui/material";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import { getLogger } from "../../utils/log.utils";
import { showSnackbar } from "../../actions/app.actions";
import { resetAutoLearnSessionState } from "../../actions/edit-watch.actions";
import { getAuthRepo } from "../../repos";
import { getAppState, produceAppState, useAppStore } from "../../store";
import {
  clearAppLocalStorage,
  removeLocalDataClearPendingMarker,
} from "../../utils/local-data-storage.utils";
import {
  beginLocalDataClear,
  hasPendingLocalDataClear,
} from "../../utils/local-data-write-gate";
import { resetPendingTranscriptionDeletes } from "../../utils/pending-transcription-delete";
import { stopLocalDataSubsystems } from "../../utils/stop-local-data-subsystems";
import { disableAnalyticsPersistenceForLocalDataClear } from "../../utils/analytics-persistence.utils";

import { invoke } from "@tauri-apps/api/core";
import { ConfirmationField } from "./ConfirmationField";
import { ConsequenceList } from "./ConsequenceList";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { revealFeedback } from "./reveal-feedback";

/**
 * The literal that has to be typed before the deletion runs, matching the
 * sibling dialog that clears local data.
 *
 * It used to be the account's email address, which made sense while the account
 * lived on a server and the address identified it. In this build the profile is
 * the account and it is local — the address on it is a placeholder the app
 * itself made up — so asking someone to retype it was a ritual with nothing
 * behind it. The phrase is the destructive action's own name instead.
 */
const CONFIRMATION_PHRASE = "delete";

const reportDeleteFailure = (
  intl: IntlShape,
  accountDeleted: boolean,
  inline: boolean,
  setDeleteError: (message: string) => void,
) => {
  const message = accountDeleted
    ? intl.formatMessage({
        defaultMessage:
          "Deletion was not confirmed. Some local data may already have been removed. Local cleanup is incomplete.",
      })
    : intl.formatMessage({
        defaultMessage:
          "An error occurred while attempting to delete your account. Please try again later.",
      });
  if (inline) setDeleteError(message);
  else showSnackbar(message);
};

const isCurrentDialogSession = (
  mounted: boolean,
  session: number,
  requestSession: number,
) =>
  mounted &&
  session === requestSession &&
  getAppState().settings.deleteAccountDialog;

const signOutAfterAccountDeletion = async () => {
  try {
    await getAuthRepo().signOut();
  } catch (error) {
    getLogger().error("Failed to sign out after account deletion", error);
  }
};

const clearDeletedAccountData = async (subsystemStopFailed: boolean) => {
  await invoke("clear_local_data");
  resetPendingTranscriptionDeletes();
  resetAutoLearnSessionState();
  clearAppLocalStorage();
  await signOutAfterAccountDeletion();
  if (subsystemStopFailed) {
    return;
  }
  await invoke("complete_local_data_clear");
  removeLocalDataClearPendingMarker();
};

const useDeleteError = (open: boolean) => {
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const session = useRef(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    session.current += 1;
    if (!open) setDeleteError(null);
  }, [open]);
  useLayoutEffect(() => {
    if (deleteError) revealFeedback(contentRef.current, errorRef.current);
  }, [deleteError]);

  return {
    deleteError,
    setDeleteError,
    contentRef,
    errorRef,
    session,
    mounted,
  };
};

const useDeleteAccountDialog = () => {
  const intl = useIntl();
  const titleId = useId();
  const open = useAppStore((state) => state.settings.deleteAccountDialog);
  const [confirmationValue, setConfirmationValue] = useState("");
  const [busy, setBusy] = useState(false);
  const {
    deleteError,
    setDeleteError,
    contentRef,
    errorRef,
    session,
    mounted,
  } = useDeleteError(open);
  const deleteInFlight = useRef(false);
  const releaseClearRef = useRef<(() => void) | null>(null);
  const clearMarkerWasPreexistingRef = useRef(false);
  const accountDeletedRef = useRef(false);
  const clearInProgress = releaseClearRef.current !== null;

  const isDeleteEnabled =
    confirmationValue.trim().toLowerCase() === CONFIRMATION_PHRASE;

  const handleClose = () => {
    if (
      deleteInFlight.current ||
      releaseClearRef.current ||
      accountDeletedRef.current
    )
      return;
    produceAppState((state) => {
      state.settings.deleteAccountDialog = false;
    });
    setConfirmationValue("");
    setDeleteError(null);
  };

  const ensureClearLease = async () => {
    if (releaseClearRef.current) return;
    // Keep writes closed across retries if account deletion succeeds but local
    // cleanup later fails.
    clearMarkerWasPreexistingRef.current = hasPendingLocalDataClear();
    releaseClearRef.current = await beginLocalDataClear();
  };

  const deleteAccountOnce = async () => {
    if (accountDeletedRef.current) return;
    await getAuthRepo().deleteMyAccount();
    accountDeletedRef.current = true;
    disableAnalyticsPersistenceForLocalDataClear();
  };

  const releaseClearAfterDeletionFailure = () => {
    if (accountDeletedRef.current) return;
    // If deletion failed, reopen only a clear marker created by this attempt.
    try {
      if (!clearMarkerWasPreexistingRef.current) {
        removeLocalDataClearPendingMarker();
      }
      releaseClearRef.current?.();
      releaseClearRef.current = null;
      clearMarkerWasPreexistingRef.current = false;
    } catch (cleanupError) {
      // Keep writes blocked if the durable marker cannot be removed.
      getLogger().error(
        "Failed to release local-data clear after account deletion failed",
        cleanupError,
      );
    }
  };

  const handleSubmit = async () => {
    if (!isDeleteEnabled || busy || deleteInFlight.current) return;
    deleteInFlight.current = true;
    const requestSession = session.current;
    setDeleteError(null);
    setBusy(true);
    try {
      await ensureClearLease();
      await deleteAccountOnce();
      let subsystemStopError: unknown;
      let subsystemStopFailed = false;
      try {
        await stopLocalDataSubsystems();
      } catch (stopError) {
        subsystemStopFailed = true;
        subsystemStopError = stopError;
      }
      await clearDeletedAccountData(subsystemStopFailed);
      if (subsystemStopFailed) {
        throw subsystemStopError;
      }
      setConfirmationValue("");
      produceAppState((state) => {
        state.settings.deleteAccountDialog = false;
      });
      // Keep the clear gate closed until reload so startup tasks cannot recreate
      // local data after the reset.
      window.location.reload();
    } catch (error) {
      getLogger().error("Failed to finish account deletion cleanup", error);
      reportDeleteFailure(
        intl,
        accountDeletedRef.current,
        isCurrentDialogSession(
          mounted.current,
          session.current,
          requestSession,
        ),
        setDeleteError,
      );
      releaseClearAfterDeletionFailure();
    } finally {
      deleteInFlight.current = false;
      setBusy(false);
    }
  };

  return {
    titleId,
    open,
    busy,
    clearInProgress,
    handleClose,
    contentRef,
    deleteError,
    errorRef,
    confirmationValue,
    setConfirmationValue,
    isDeleteEnabled,
    handleSubmit,
  };
};

export const DeleteAccountDialog = () => {
  const {
    titleId,
    open,
    busy,
    clearInProgress,
    handleClose,
    contentRef,
    deleteError,
    errorRef,
    confirmationValue,
    setConfirmationValue,
    isDeleteEnabled,
    handleSubmit,
  } = useDeleteAccountDialog();
  return (
    <Dialog
      aria-labelledby={titleId}
      open={open}
      onClose={busy || clearInProgress ? undefined : handleClose}
      fullWidth
      maxWidth="sm"
    >
      {/* The destructive colour is the signal here, not a smaller type step. */}
      <DialogTitle id={titleId} sx={{ color: "error.main" }}>
        <FormattedMessage defaultMessage="Delete account" />
      </DialogTitle>
      <DialogContent
        ref={contentRef}
        role="region"
        aria-labelledby={titleId}
        tabIndex={0}
      >
        <Stack spacing={2.5}>
          {deleteError && (
            <Alert
              ref={errorRef}
              severity="error"
              variant="outlined"
              sx={{ boxShadow: "none", overflowWrap: "anywhere" }}
            >
              {deleteError}
            </Alert>
          )}
          {/* The consequences are the dialog, so they are a list rather than a
              sentence: the same one the local-data wipe uses, for the same
              reason. Every line is something this build actually does — the
              subscriptions, premium access and sign-out that used to be listed
              here belonged to a cloud account that 0.1.6 removed, and a dialog
              that promises them is describing a different app. */}
          <ConsequenceList
            label={<FormattedMessage defaultMessage="This removes" />}
            items={[
              <FormattedMessage
                key="data"
                defaultMessage="All your data on this device, including history and audio"
              />,
              <FormattedMessage
                key="profile"
                defaultMessage="Your profile name and photo"
              />,
              <FormattedMessage
                key="preferences"
                defaultMessage="Your preferences and settings"
              />,
            ]}
          />
          <ConfirmationField
            phrase={CONFIRMATION_PHRASE}
            value={confirmationValue}
            onChange={setConfirmationValue}
            disabled={busy}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button
          onClick={handleClose}
          variant="text"
          disabled={busy || clearInProgress}
        >
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          onClick={() => void handleSubmit()}
          variant="contained"
          color="error"
          disabled={!isDeleteEnabled}
          aria-disabled={busy || undefined}
          sx={{
            '&[aria-disabled="true"]': {
              color: "action.disabled",
              backgroundColor: "action.disabledBackground",
              boxShadow: "none",
              pointerEvents: "none",
            },
          }}
          // Keep the focused action available to assistive technology while the
          // synchronous in-flight guard blocks duplicate activation.
          // The label stays in the DOM while the button is busy. Swapping it for
          // a bare spinner left the button with no accessible name during the
          // one flow that destroys the user's account, so a screen reader
          // announced an unlabelled disabled control with no indication that
          // anything was in progress.
          aria-busy={busy || undefined}
        >
          {busy ? (
            <BusyButtonLabel>
              <FormattedMessage defaultMessage="Delete account" />
            </BusyButtonLabel>
          ) : (
            <FormattedMessage defaultMessage="Delete account" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
