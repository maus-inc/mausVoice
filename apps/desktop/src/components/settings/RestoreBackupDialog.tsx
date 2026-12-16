import {
  Box,
  Button,
  DialogActions,
  DialogContent,
  Stack,
  Typography,
} from "@mui/material";
import { LockKeyhole, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import type { BackupPreview } from "@maus-inc/desktop-native-apis";
import { useAppStore } from "../../store";
import { getBackupRepo } from "../../repos";
import { getLogger } from "../../utils/log.utils";
import { BackupPasswordField } from "./BackupPasswordField";
import { BackupFileField, BackupInlineNote } from "./BackupDialogFields";
import { BackupDialogShell } from "./BackupDialogShell";
import {
  BackupArchiveHeader,
  BackupFlowHeader,
  BackupFooterHint,
  BackupNotice,
  BackupNoticeList,
  BackupOperationStage,
} from "./BackupFlow";
import { useBackupProgress } from "./useBackupProgress";
import type { BackupProgressState } from "./BackupProgress";
import { BackupSummary } from "./BackupSummary";
import { ConfirmationField } from "./ConfirmationField";
import {
  BACKUP_MIN_PASSWORD_LENGTH,
  backupErrorMessage,
  cancelBackupOperation,
  closeBackupDialog,
  isBackupCancellation,
} from "./backup-dialog.utils";
import {
  restoreBackupProfile,
  type RestoreBackupOutcome,
} from "./restore-backup-operation";

const CONFIRMATION_PHRASE = "restore";
const RESTART_REQUIRED_KEY = "mausvoice.restoreRestartRequired";

const readRestartRequired = (): boolean => {
  try {
    return sessionStorage.getItem(RESTART_REQUIRED_KEY) === "1";
  } catch {
    return false;
  }
};

const latchRestartRequired = (): void => {
  try {
    sessionStorage.setItem(RESTART_REQUIRED_KEY, "1");
  } catch {
    // The dialog still blocks this document when storage is unavailable.
  }
};

const canRestoreBackup = (
  preview: BackupPreview | null,
  archive: string | null,
  confirmation: string,
  restoring: boolean,
  restartRequired: boolean,
): boolean =>
  !restoring &&
  preview !== null &&
  !restartRequired &&
  preview.included.database &&
  preview.databaseSchemaSupported &&
  archive !== null &&
  confirmation.trim().toLowerCase() === CONFIRMATION_PHRASE;

const restoreOutcomeView = (
  outcome: RestoreBackupOutcome,
  intl: IntlShape,
): {
  latchRestart: boolean;
  cancelled: boolean;
  errorMessage: string | null;
} => {
  const latchRestart = outcome.keepGateClosed === true;
  if (outcome.status === "cancelled") {
    return { latchRestart, cancelled: true, errorMessage: null };
  }
  const withRestartInstruction = (
    message: string | undefined,
    fallback: string,
    instruction: string,
  ): string => {
    if (!message) return fallback;
    return message.includes(instruction)
      ? message
      : `${message} ${instruction}`;
  };
  if (outcome.reason === "restored-not-finished") {
    return {
      latchRestart,
      cancelled: false,
      errorMessage: withRestartInstruction(
        outcome.message,
        intl.formatMessage({
          defaultMessage:
            "The restored profile is in place, but mausVoice could not finish. Restart mausVoice to continue.",
        }),
        intl.formatMessage({
          defaultMessage: "Restart mausVoice to continue.",
        }),
      ),
    };
  }
  if (outcome.reason === "browser-rollback-failed") {
    return {
      latchRestart,
      cancelled: false,
      errorMessage: withRestartInstruction(
        outcome.message,
        intl.formatMessage({
          defaultMessage:
            "The previous profile was restored, but this window could not restore its settings. Restart mausVoice.",
        }),
        intl.formatMessage({ defaultMessage: "Restart mausVoice." }),
      ),
    };
  }
  return {
    latchRestart,
    cancelled: false,
    errorMessage:
      outcome.message ??
      intl.formatMessage({
        defaultMessage:
          "The restore did not finish. Try again or restart mausVoice.",
      }),
  };
};

const useRestoreBackupDialog = (open: boolean) => {
  const intl = useIntl();
  const [archive, setArchive] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [progress, setProgress] = useState<BackupProgressState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const [restartRequired, setRestartRequired] = useState(readRestartRequired);
  const busyRef = useRef(false);
  const cancelRequestedRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setPassword("");
      setConfirmation("");
      return;
    }
    setArchive(null);
    setPassword("");
    setPreview(null);
    setInspecting(false);
    setRestoring(false);
    setProgress(null);
    setErrorMessage(null);
    setConfirmation("");
    setCancelled(false);
    busyRef.current = false;
  }, [open]);

  useBackupProgress(open, busyRef, setProgress);

  const close = () => {
    if (!busyRef.current) closeBackupDialog("restoreBackupDialogOpen");
  };

  const chooseArchive = async () => {
    try {
      const chosen = await getBackupRepo().pickArchive();
      if (chosen) {
        setArchive(chosen);
        setPreview(null);
        setConfirmation("");
        setErrorMessage(null);
        setCancelled(false);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : intl.formatMessage({
              defaultMessage: "Could not open the file picker.",
            }),
      );
    }
  };

  const inspect = async () => {
    if (!archive || password.length === 0 || busyRef.current) return;
    busyRef.current = true;
    setInspecting(true);
    setErrorMessage(null);
    setPreview(null);
    setCancelled(false);
    setProgress({ stage: "decrypting", processedBytes: 0, totalBytes: 0 });
    try {
      setPreview(await getBackupRepo().inspect(archive, password));
    } catch (error) {
      const message = backupErrorMessage(error);
      if (isBackupCancellation(message)) {
        setCancelled(true);
      } else {
        getLogger().error("Failed to inspect a backup", error);
        setErrorMessage(message);
      }
    } finally {
      busyRef.current = false;
      setInspecting(false);
      setProgress(null);
    }
  };

  const canRestore = canRestoreBackup(
    preview,
    archive,
    confirmation,
    restoring,
    restartRequired,
  );

  const applyOutcome = (outcome: RestoreBackupOutcome) => {
    if (outcome.status === "reloaded") return;
    const view = restoreOutcomeView(outcome, intl);
    if (view.latchRestart) {
      latchRestartRequired();
      setRestartRequired(true);
    }
    if (view.cancelled) setCancelled(true);
    if (view.errorMessage) setErrorMessage(view.errorMessage);
  };

  const cancel = async () => {
    cancelRequestedRef.current = true;
    await cancelBackupOperation();
  };

  const restore = async () => {
    if (
      !canRestore ||
      busyRef.current ||
      archive === null ||
      preview === null
    ) {
      return;
    }
    cancelRequestedRef.current = false;
    busyRef.current = true;
    setRestoring(true);
    setErrorMessage(null);
    setCancelled(false);
    setProgress({ stage: "restoring", processedBytes: 0, totalBytes: 0 });
    try {
      applyOutcome(
        await restoreBackupProfile(
          archive,
          password,
          {
            sizeBytes: preview.archiveSizeBytes,
            modifiedMs: preview.archiveModifiedMs,
            sha256: preview.archiveSha256,
          },
          () => cancelRequestedRef.current,
        ),
      );
    } catch (error) {
      getLogger().error("Failed to restore a backup", error);
      setErrorMessage(backupErrorMessage(error));
    } finally {
      busyRef.current = false;
      setRestoring(false);
      setProgress(null);
    }
  };

  return {
    open,
    archive,
    password,
    preview,
    inspecting,
    restoring,
    progress,
    errorMessage,
    confirmation,
    cancelled,
    canRestore,
    restartRequired,
    setPassword: (value: string) => {
      setPassword(value);
      setPreview(null);
      setConfirmation("");
      setErrorMessage(null);
      setCancelled(false);
    },
    setConfirmation,
    clearPreview: () => {
      setPreview(null);
      setConfirmation("");
      setErrorMessage(null);
      setCancelled(false);
    },
    chooseArchive,
    inspect,
    restore,
    cancel,
    close,
  };
};

type RestoreBackupController = ReturnType<typeof useRestoreBackupDialog>;

const RestoreAlerts = ({
  controller,
}: {
  controller: RestoreBackupController;
}) => (
  <>
    {controller.cancelled ? (
      <BackupNotice tone="info">
        <FormattedMessage defaultMessage="Restore cancelled. Your current data was kept." />
      </BackupNotice>
    ) : null}
    {controller.restartRequired ? (
      <BackupNotice tone="warning">
        <FormattedMessage defaultMessage="Restart mausVoice before restoring another backup." />
      </BackupNotice>
    ) : null}
    {controller.errorMessage ? (
      <BackupNotice tone="error">{controller.errorMessage}</BackupNotice>
    ) : null}
  </>
);

const RestoreReview = ({
  controller,
  headingRef,
}: {
  controller: RestoreBackupController;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) => {
  const preview = controller.preview;
  if (!preview) return null;
  const compatibilityWarnings = preview.compatibilityWarnings;

  return (
    <Stack spacing={2}>
      <BackupFlowHeader
        title={<FormattedMessage defaultMessage="Review this backup" />}
        description={
          <FormattedMessage defaultMessage="This backup replaces what is on this computer now." />
        }
        headingRef={headingRef}
      />
      <BackupSummary
        counts={preview.counts}
        included={preview.included}
        header={
          <BackupArchiveHeader path={controller.archive} preview={preview} />
        }
      />
      {!preview.included.frontend ? (
        <BackupNotice tone="info">
          <FormattedMessage defaultMessage="This backup has no browser preferences. The preferences on this computer will be kept." />
        </BackupNotice>
      ) : null}
      {compatibilityWarnings.length > 0 ||
      preview.credentialIssues.length > 0 ? (
        <BackupNotice
          tone="warning"
          title={<FormattedMessage defaultMessage="Before you restore" />}
        >
          {compatibilityWarnings.length > 0 ? (
            <BackupNoticeList items={compatibilityWarnings} />
          ) : null}
          {preview.credentialIssues.length > 0 ? (
            <>
              <Typography
                variant="body2"
                component="p"
                sx={{ mt: compatibilityWarnings.length > 0 ? 1 : 0 }}
              >
                <FormattedMessage defaultMessage="Some stored keys need to be entered again." />
              </Typography>
              <BackupNoticeList items={preview.credentialIssues} />
            </>
          ) : null}
        </BackupNotice>
      ) : null}
      <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
        <Box
          aria-hidden
          sx={{ color: "warning.main", flexShrink: 0, mt: "2px" }}
        >
          <TriangleAlert size={16} strokeWidth={1.9} />
        </Box>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="This replaces your current data. It cannot be undone here." />
        </Typography>
      </Stack>
      <RestoreAlerts controller={controller} />
    </Stack>
  );
};

const RestoreOpenStep = ({
  controller,
  intl,
  headingRef,
}: {
  controller: RestoreBackupController;
  intl: IntlShape;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) => (
  <Stack spacing={3} sx={{ pt: 0.5 }}>
    <BackupFlowHeader
      title={<FormattedMessage defaultMessage="Open a backup" />}
      description={
        <FormattedMessage defaultMessage="Choose a backup file and enter its password. mausVoice checks the file before anything changes." />
      }
      headingRef={headingRef}
    />
    <BackupFileField
      label={intl.formatMessage({ defaultMessage: "Backup file" })}
      placeholder={intl.formatMessage({
        defaultMessage: "Choose a .mvbackup file",
      })}
      value={controller.archive ?? ""}
      chooseLabel={<FormattedMessage defaultMessage="Choose" />}
      onChoose={() => void controller.chooseArchive()}
      disabled={controller.inspecting || controller.restoring}
    />
    <Stack spacing={1.5}>
      <BackupPasswordField
        value={controller.password}
        onChange={controller.setPassword}
        disabled={controller.restoring || controller.inspecting}
        autoComplete="current-password"
        helperText={intl.formatMessage(
          { defaultMessage: "At least {count} characters." },
          { count: BACKUP_MIN_PASSWORD_LENGTH },
        )}
      />
      <BackupInlineNote icon={<LockKeyhole size={16} strokeWidth={1.9} />}>
        <FormattedMessage defaultMessage="Nothing changes until the backup opens successfully." />
      </BackupInlineNote>
    </Stack>
    <RestoreAlerts controller={controller} />
  </Stack>
);

const RestoreBackupBody = ({
  controller,
  headingRef,
  operationHeadingRef,
}: {
  controller: RestoreBackupController;
  headingRef: RefObject<HTMLHeadingElement | null>;
  operationHeadingRef: RefObject<HTMLHeadingElement | null>;
}) => {
  const intl = useIntl();
  const busy = controller.inspecting || controller.restoring;

  if (busy) {
    return (
      <DialogContent dividers>
        <Stack spacing={3}>
          <BackupOperationStage
            title={
              controller.inspecting ? (
                <FormattedMessage defaultMessage="Opening your backup" />
              ) : (
                <FormattedMessage defaultMessage="Restoring your backup" />
              )
            }
            description={
              controller.inspecting ? (
                <FormattedMessage defaultMessage="mausVoice is checking the file before anything changes." />
              ) : (
                <FormattedMessage defaultMessage="Your current data is being replaced. Keep the app open." />
              )
            }
            state={controller.progress}
            headingRef={operationHeadingRef}
          />
          {controller.errorMessage ? (
            <BackupNotice tone="error">{controller.errorMessage}</BackupNotice>
          ) : null}
        </Stack>
      </DialogContent>
    );
  }

  return (
    <DialogContent dividers>
      {controller.preview ? (
        <RestoreReview controller={controller} headingRef={headingRef} />
      ) : (
        <RestoreOpenStep
          controller={controller}
          intl={intl}
          headingRef={headingRef}
        />
      )}
    </DialogContent>
  );
};

const restoreFooterHint = (
  controller: RestoreBackupController,
  busy: boolean,
  intl: IntlShape,
): string | null => {
  if (busy) {
    return intl.formatMessage({
      defaultMessage: "Your current data stays in place if you stop.",
    });
  }
  if (controller.preview) {
    if (controller.restartRequired) {
      return intl.formatMessage({
        defaultMessage: "Restart mausVoice before restoring another backup.",
      });
    }
    if (!controller.preview.included.database) {
      return intl.formatMessage({
        defaultMessage: "This backup has no database to restore.",
      });
    }
    if (!controller.preview.databaseSchemaSupported) {
      return intl.formatMessage({
        defaultMessage: "This backup needs a newer version of mausVoice.",
      });
    }
    return null;
  }
  if (controller.restartRequired) {
    return intl.formatMessage({
      defaultMessage: "Restart mausVoice before restoring another backup.",
    });
  }
  if (!controller.archive) {
    return intl.formatMessage({
      defaultMessage: "Choose a backup file.",
    });
  }
  if (Array.from(controller.password).length < BACKUP_MIN_PASSWORD_LENGTH) {
    return intl.formatMessage({
      defaultMessage: "Enter the backup password.",
    });
  }
  return null;
};

const RestoreActionButtons = ({
  controller,
  busy,
}: {
  controller: RestoreBackupController;
  busy: boolean;
}) => {
  const canInspect =
    controller.archive !== null &&
    Array.from(controller.password).length >= BACKUP_MIN_PASSWORD_LENGTH &&
    !busy &&
    !controller.restartRequired;

  if (busy) {
    return (
      <Button onClick={() => void controller.cancel()}>
        <FormattedMessage defaultMessage="Stop" />
      </Button>
    );
  }
  if (controller.preview) {
    return (
      <>
        <Button onClick={controller.clearPreview}>
          <FormattedMessage defaultMessage="Back" />
        </Button>
        <Button
          color="error"
          variant="contained"
          onClick={() => void controller.restore()}
          disabled={!controller.canRestore}
        >
          <FormattedMessage defaultMessage="Restore backup" />
        </Button>
      </>
    );
  }
  return (
    <>
      <Button onClick={controller.close}>
        <FormattedMessage defaultMessage="Cancel" />
      </Button>
      <Button
        variant="contained"
        onClick={() => void controller.inspect()}
        disabled={!canInspect}
      >
        <FormattedMessage defaultMessage="Open backup" />
      </Button>
    </>
  );
};

const RestoreBackupActions = ({
  controller,
}: {
  controller: RestoreBackupController;
}) => {
  const intl = useIntl();
  const busy = controller.inspecting || controller.restoring;
  const hint = restoreFooterHint(controller, busy, intl);
  const showConfirmation = Boolean(controller.preview) && !busy;

  return (
    <DialogActions
      sx={{ display: "block", px: 3, py: showConfirmation ? 2 : undefined }}
    >
      <Stack spacing={1.5}>
        {showConfirmation ? (
          <ConfirmationField
            phrase={CONFIRMATION_PHRASE}
            value={controller.confirmation}
            onChange={controller.setConfirmation}
            disabled={controller.restoring}
          />
        ) : null}
        <Stack
          direction="row"
          spacing={2}
          sx={{ alignItems: "center", justifyContent: "space-between" }}
        >
          <BackupFooterHint>{hint}</BackupFooterHint>
          <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
            <RestoreActionButtons controller={controller} busy={busy} />
          </Stack>
        </Stack>
      </Stack>
    </DialogActions>
  );
};

/**
 * Restore a portable archive over the current profile. The archive is inspected
 * first, so the person sees exactly what will replace their data before the
 * destructive step, and the destructive step asks them to type a confirmation.
 */
export const RestoreBackupDialog = () => {
  const intl = useIntl();
  const open = useAppStore((state) => state.settings.restoreBackupDialogOpen);
  const controller = useRestoreBackupDialog(open);
  const busy = controller.inspecting || controller.restoring;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const operationHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!open) return;
    if (busy) operationHeadingRef.current?.focus();
    else headingRef.current?.focus();
  }, [open, busy, controller.preview]);

  return (
    <BackupDialogShell
      open={open}
      onClose={controller.close}
      closeDisabled={busy}
      title={<FormattedMessage defaultMessage="Restore from a backup" />}
      steps={
        busy
          ? undefined
          : {
              labels: [
                intl.formatMessage({ defaultMessage: "Open the file" }),
                intl.formatMessage({ defaultMessage: "Review" }),
              ],
              active: controller.preview ? 1 : 0,
            }
      }
    >
      <RestoreBackupBody
        controller={controller}
        headingRef={headingRef}
        operationHeadingRef={operationHeadingRef}
      />
      <RestoreBackupActions controller={controller} />
    </BackupDialogShell>
  );
};
