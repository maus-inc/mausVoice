import { Button, DialogActions, DialogContent, Stack } from "@mui/material";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import { compactDialogContainerQuery } from "../../styles/viewport";
import { invoke } from "@tauri-apps/api/core";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import { produceAppState, useAppStore } from "../../store";
import { StorageUnavailableError } from "../../utils/local-storage.utils";
import { ConfirmationField } from "./ConfirmationField";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { resetAutoLearnSessionState } from "../../actions/edit-watch.actions";
import { resetVoiceTypingTipSessionState } from "../../actions/voice-typing-tip.actions";
import {
  clearAppLocalStorage,
  removeLocalDataClearPendingMarker,
} from "../../utils/local-data-storage.utils";
import {
  beginLocalDataClear,
  hasPendingLocalDataClear,
} from "../../utils/local-data-write-gate";
import { getLogger } from "../../utils/log.utils";
import { disableAnalyticsPersistenceForLocalDataClear } from "../../utils/analytics-persistence.utils";
import { resetPendingTranscriptionDeletes } from "../../utils/pending-transcription-delete";
import { stopLocalDataSubsystems } from "../../utils/stop-local-data-subsystems";
import { localizeLocalDataGateMessage } from "./backup-dialog.utils";
import { BackupDialogShell } from "./BackupDialogShell";
import {
  BackupFlowHeader,
  BackupFooterHint,
  BackupNotice,
  BackupNoticeList,
  BackupOperationStage,
} from "./BackupFlow";

const CONFIRMATION_PHRASE = "clear";

/** The code `commands.rs` puts in front of a wipe failure the renderer owns the
 *  text for, so a non-English user does not read the native English detail. */
const CAPTURE_TEARDOWN_UNCONFIRMED = "capture-teardown-unconfirmed:";

const localizeClearFailureCode = (
  message: string,
  intl: IntlShape,
): string | null => {
  if (!message.startsWith(CAPTURE_TEARDOWN_UNCONFIRMED)) return null;
  return intl.formatMessage({
    defaultMessage:
      "Local data was cleared, but mausVoice could not release the microphone. Quit and reopen mausVoice to release it.",
  });
};

/**
 * What to tell someone whose clear failed.
 *
 * A blocked origin is the one failure whose own message means nothing to the
 * person reading it, so it gets the sentence naming what to do instead.
 * Everything else keeps its own message: those come from the native command and
 * from this code, and paraphrasing them would drop whatever the person would
 * have to act on.
 */
const describeClearFailure = (error: unknown, intl: IntlShape): string => {
  if (error instanceof StorageUnavailableError) {
    // Specific about which half happened: the native wipe has already removed
    // the database and the audio by the time this throws, so saying nothing was
    // removed would send someone looking for data that is already gone.
    return intl.formatMessage({
      defaultMessage:
        "Your saved recordings and history were removed, but mausVoice could not reach this computer's storage, so some preferences may remain. Check that the app is allowed to store data, then try again.",
    });
  }
  if (error instanceof Error) {
    return (
      localizeClearFailureCode(error.message, intl) ??
      localizeLocalDataGateMessage(error.message) ??
      error.message
    );
  }
  // Tauri rejects a `Result<_, String>` command with the string itself, so the
  // native message arrives here unwrapped. A coded failure is translated, and
  // an uncoded one is shown as the native command wrote it rather than replaced
  // with a generic line that names no step.
  if (typeof error === "string" && error.trim().length > 0) {
    return (
      localizeClearFailureCode(error, intl) ??
      localizeLocalDataGateMessage(error) ??
      error
    );
  }
  return intl.formatMessage({
    defaultMessage: "Failed to clear local data.",
  });
};

const describeClearCleanupError = (
  error: unknown,
  stoppingSubsystems: boolean,
  intl: IntlShape,
): string => {
  if (stoppingSubsystems) {
    return intl.formatMessage({
      defaultMessage:
        "Local data was cleared, but mausVoice could not confirm that recording or keyboard monitoring stopped. Try again to finish resetting this device.",
    });
  }
  const message =
    error instanceof Error ? error.message : "Failed to clear local data.";
  return describeClearFailure(error, intl) || message;
};

const stopSubsystemsOrError = async (): Promise<unknown> => {
  try {
    await stopLocalDataSubsystems();
    return null;
  } catch (error) {
    return error;
  }
};

const useLocalDataClearState = () => {
  const [clearStarted, setClearStarted] = useState(false);
  const [recoveryRequired, setRecoveryRequired] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const clearStartedRef = useRef(false);
  const releaseClearRef = useRef<(() => void) | null>(null);
  const clearMarkerWasPreexistingRef = useRef(false);

  useEffect(() => {
    if (errorMessage) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [errorMessage]);

  useEffect(() => {
    if (!hasPendingLocalDataClear()) return;

    clearStartedRef.current = true;
    setClearStarted(true);
    setRecoveryRequired(true);
    produceAppState((draft) => {
      draft.settings.clearLocalDataDialogOpen = true;
    });
  }, []);

  return {
    clearStarted,
    setClearStarted,
    recoveryRequired,
    setRecoveryRequired,
    errorMessage,
    setErrorMessage,
    errorRef,
    clearStartedRef,
    releaseClearRef,
    clearMarkerWasPreexistingRef,
  };
};

const clearFooterHint = (
  isClearing: boolean,
  recoveryRequired: boolean,
  errorMessage: string | null,
  intl: IntlShape,
): string | null => {
  if (isClearing) {
    return intl.formatMessage({ defaultMessage: "Keep mausVoice open." });
  }
  if (recoveryRequired && !errorMessage) {
    return intl.formatMessage({
      defaultMessage: "Retry to finish the interrupted clear.",
    });
  }
  return null;
};

const ClearLocalDataBody = ({
  isClearing,
  recoveryRequired,
  errorMessage,
  confirmationValue,
  setConfirmationValue,
  confirmationRef,
  errorRef,
}: {
  isClearing: boolean;
  recoveryRequired: boolean;
  errorMessage: string | null;
  confirmationValue: string;
  setConfirmationValue: (value: string) => void;
  confirmationRef: RefObject<HTMLInputElement | null>;
  errorRef: RefObject<HTMLDivElement | null>;
}) => (
  <DialogContent dividers>
    {isClearing ? (
      <BackupOperationStage
        title={<FormattedMessage defaultMessage="Clearing this device" />}
        description={
          <FormattedMessage defaultMessage="mausVoice is removing your local data. The app restarts when this finishes." />
        }
        indeterminateLabel={
          <FormattedMessage defaultMessage="Removing your data" />
        }
      />
    ) : (
      <Stack spacing={3} sx={{ pt: 0.5 }}>
        <BackupFlowHeader
          title={<FormattedMessage defaultMessage="Reset this device" />}
          description={
            <FormattedMessage defaultMessage="This cannot be undone. Your account and sign-in stay as they are." />
          }
        />
        <BackupNotice
          tone="warning"
          title={<FormattedMessage defaultMessage="This removes" />}
        >
          <BackupNoticeList
            items={[
              <FormattedMessage
                key="preferences"
                defaultMessage="Preferences and settings"
              />,
              // The name and the photo are two stores. The name is a column
              // on `user_profiles`, which the native wipe deletes, and the
              // photo is this device's own file. To the person reading the
              // list they are one thing.
              <FormattedMessage
                key="profile"
                defaultMessage="Your profile name and photo"
              />,
              <FormattedMessage
                key="dictionary"
                defaultMessage="Dictionary entries"
              />,
              <FormattedMessage
                key="transcriptions"
                defaultMessage="Saved transcriptions and audio"
              />,
            ]}
          />
        </BackupNotice>
        <ConfirmationField
          phrase={CONFIRMATION_PHRASE}
          value={confirmationValue}
          onChange={setConfirmationValue}
          disabled={isClearing}
          inputRef={confirmationRef}
        />
        {recoveryRequired && !errorMessage ? (
          <BackupNotice tone="warning">
            <FormattedMessage defaultMessage="A previous clear was interrupted. Retry to finish deleting local data." />
          </BackupNotice>
        ) : null}
        {errorMessage ? (
          <div ref={errorRef}>
            <BackupNotice tone="error">{errorMessage}</BackupNotice>
          </div>
        ) : null}
      </Stack>
    )}
  </DialogContent>
);

const visibleBounds = (button: HTMLElement) => {
  const paper = button.closest('[role="dialog"]')?.getBoundingClientRect();
  return {
    top: Math.max(0, paper?.top ?? 0),
    left: Math.max(0, paper?.left ?? 0),
    bottom: Math.min(window.innerHeight, paper?.bottom ?? Infinity),
    right: Math.min(window.innerWidth, paper?.right ?? Infinity),
  };
};

const isOutsideBounds = (
  rect: DOMRect,
  bounds: ReturnType<typeof visibleBounds>,
) =>
  [
    rect.top < bounds.top,
    rect.left < bounds.left,
    rect.bottom > bounds.bottom,
    rect.right > bounds.right,
  ].some(Boolean);

// A clearing dialog can grow past the viewport once its error banner appears,
// so the focused confirm button is scrolled back into the visible area.
const revealFocusedButton = (button: HTMLButtonElement): void => {
  const rect = button.getBoundingClientRect();
  if (!isOutsideBounds(rect, visibleBounds(button))) return;
  button.scrollIntoView?.({ block: "nearest", inline: "nearest" });
};

const ClearLocalDataActions = ({
  isClearing,
  clearStarted,
  confirmationMatches,
  failed,
  hint,
  close,
  handleClear,
}: {
  isClearing: boolean;
  clearStarted: boolean;
  confirmationMatches: boolean;
  failed: boolean;
  hint: string | null;
  close: () => void;
  handleClear: () => Promise<void>;
}) => {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = confirmRef.current;
    if (!button || document.activeElement !== button) return;
    // Runs on the start of the clear and again when the failure banner grows
    // the body, since the banner can push the button the person is on out of
    // view at exactly the moment they need it.
    revealFocusedButton(button);
  }, [isClearing, failed]);

  return (
    <DialogActions
      sx={{
        justifyContent: "space-between",
        gap: 2,
        [compactDialogContainerQuery]: { flexWrap: "wrap" },
      }}
    >
      <BackupFooterHint>{hint}</BackupFooterHint>
      <Stack
        data-backup-buttons
        direction="row"
        spacing={1}
        sx={{ flexShrink: 0 }}
      >
        <Button onClick={close} disabled={isClearing || clearStarted}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          ref={confirmRef}
          color="error"
          variant="contained"
          onClick={() => void handleClear()}
          disabled={!confirmationMatches}
          aria-disabled={isClearing || undefined}
          aria-busy={isClearing || undefined}
          sx={{
            '&[aria-disabled="true"]': {
              color: "action.disabled",
              backgroundColor: "action.disabledBackground",
              boxShadow: "none",
              "&:hover": { backgroundColor: "action.disabledBackground" },
            },
            '&[aria-disabled="true"]:focus-visible, &[aria-disabled="true"].Mui-focusVisible':
              {
                outline: `${FOCUS_OUTLINE_WIDTH} solid`,
                outlineColor: "primary.main",
                // Keep the ring inside a scrolled paper at very large zoom.
                outlineOffset: -2,
              },
            [compactDialogContainerQuery]: {
              "& .MuiStack-root": {
                flexDirection: "column",
                "& > :not(style) ~ :not(style)": { ml: 0, mt: 0.5 },
              },
            },
          }}
        >
          {isClearing ? (
            <BusyButtonLabel>
              <FormattedMessage defaultMessage="Clear local data" />
            </BusyButtonLabel>
          ) : (
            <FormattedMessage defaultMessage="Clear local data" />
          )}
        </Button>
      </Stack>
    </DialogActions>
  );
};

export const ClearLocalDataDialog = () => {
  const intl = useIntl();
  const open = useAppStore((state) => state.settings.clearLocalDataDialogOpen);
  const [confirmationValue, setConfirmationValue] = useState("");
  const [isClearing, setIsClearing] = useState(false);
  const clearInFlight = useRef(false);
  const confirmationRef = useRef<HTMLInputElement | null>(null);

  // The field someone has to type into gets the focus, spelled out here rather
  // than as an `autoFocus` attribute: the attribute fires as markup and cannot
  // be deferred, so it races anything else that moves focus in the same commit.
  // This mirrors ContextMenu's "focus after commit, not via autoFocus" rule.
  useEffect(() => {
    if (open) {
      confirmationRef.current?.focus();
    }
  }, [open]);

  const {
    clearStarted,
    setClearStarted,
    recoveryRequired,
    setRecoveryRequired,
    errorMessage,
    setErrorMessage,
    errorRef,
    clearStartedRef,
    releaseClearRef,
    clearMarkerWasPreexistingRef,
  } = useLocalDataClearState();

  const close = () => {
    if (clearInFlight.current || clearStartedRef.current) return;
    produceAppState((draft) => {
      draft.settings.clearLocalDataDialogOpen = false;
    });
    setConfirmationValue("");
    setIsClearing(false);
    setErrorMessage(null);
  };

  // Escape and a click on the backdrop both arrive here, so the dialog cannot
  // be dismissed out from under a wipe that is already running: the button is
  // disabled for the same reason, and a half-finished wipe with the dialog gone
  // would leave nothing to report on.
  const handleDismiss = () => {
    if (!isClearing && !clearInFlight.current) {
      close();
    }
  };

  const confirmationMatches =
    confirmationValue.trim().toLowerCase() === CONFIRMATION_PHRASE;

  const releaseRefusedClear = () => {
    releaseClearRef.current?.();
    releaseClearRef.current = null;
    if (clearMarkerWasPreexistingRef.current) {
      setRecoveryRequired(true);
    } else {
      removeLocalDataClearPendingMarker();
      clearStartedRef.current = false;
      setClearStarted(false);
    }
    clearMarkerWasPreexistingRef.current = false;
  };

  const reportClearFailure = (error: unknown, stoppingSubsystems: boolean) => {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !stoppingSubsystems &&
      /Local data is (?:already )?being cleared/i.test(message)
    ) {
      // A refusal may belong to a different clear attempt. Release only the
      // lease this attempt acquired, preserving a marker that predated it.
      try {
        releaseRefusedClear();
      } catch (releaseError) {
        getLogger().error("Failed to release the refused clear", releaseError);
      }
    }
    // Other failures do not establish whether the native wipe committed. Keep
    // the recovery marker and browser gate until completion or restart.
    getLogger().error(
      "Failed to clear local data",
      typeof error === "string" ? new Error(error) : error,
    );
    setErrorMessage(describeClearCleanupError(error, stoppingSubsystems, intl));
    clearInFlight.current = false;
    setIsClearing(false);
  };

  const handleClear = async () => {
    if (!confirmationMatches || isClearing || clearInFlight.current) {
      return;
    }

    clearInFlight.current = true;
    setIsClearing(true);
    setRecoveryRequired(false);
    setErrorMessage(null);
    let stoppingSubsystems = false;
    try {
      if (!releaseClearRef.current) {
        clearMarkerWasPreexistingRef.current = hasPendingLocalDataClear();
        releaseClearRef.current = await beginLocalDataClear();
        disableAnalyticsPersistenceForLocalDataClear();
        clearStartedRef.current = true;
        setClearStarted(true);
      }

      const subsystemStopError = await stopSubsystemsOrError();

      await invoke("clear_local_data");
      resetPendingTranscriptionDeletes();
      resetAutoLearnSessionState();
      resetVoiceTypingTipSessionState();
      clearAppLocalStorage();

      if (subsystemStopError !== null) {
        stoppingSubsystems = true;
        throw subsystemStopError;
      }

      await invoke("complete_local_data_clear");
      removeLocalDataClearPendingMarker();
      // Keep the browser-side gate closed until this reload resets the stores.
      window.location.reload();
    } catch (error) {
      reportClearFailure(error, stoppingSubsystems);
    }
  };

  const hint = clearFooterHint(
    isClearing,
    recoveryRequired,
    errorMessage,
    intl,
  );

  return (
    <BackupDialogShell
      open={open}
      onClose={handleDismiss}
      closeDisabled={isClearing || clearStarted}
      title={<FormattedMessage defaultMessage="Clear local data" />}
    >
      <ClearLocalDataBody
        isClearing={isClearing}
        recoveryRequired={recoveryRequired}
        errorMessage={errorMessage}
        confirmationValue={confirmationValue}
        setConfirmationValue={setConfirmationValue}
        confirmationRef={confirmationRef}
        errorRef={errorRef}
      />
      <ClearLocalDataActions
        isClearing={isClearing}
        clearStarted={clearStarted}
        confirmationMatches={confirmationMatches}
        failed={errorMessage !== null}
        hint={hint}
        close={close}
        handleClear={handleClear}
      />
    </BackupDialogShell>
  );
};
