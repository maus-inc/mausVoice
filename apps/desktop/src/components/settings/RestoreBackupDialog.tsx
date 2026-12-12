import {
  Alert,
  Box,
  Button,
  DialogActions,
  DialogContent,
  Divider,
  Stack,
  Typography,
} from "@mui/material";
import { FileArchive, Info, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import type { BackupPreview } from "@maus-inc/desktop-native-apis";
import { useAppStore } from "../../store";
import { getBackupRepo } from "../../repos";
import { formatBytes } from "../../utils/format-bytes.utils";
import { getLogger } from "../../utils/log.utils";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { BackupPasswordField } from "./BackupPasswordField";
import {
  BackupDialogSection,
  BackupFileField,
  BackupInlineNote,
} from "./BackupDialogFields";
import { BackupWarningAlert } from "./BackupWarningAlert";
import { BackupDialogShell } from "./BackupDialogShell";
import { ConsequenceList } from "./ConsequenceList";
import { useBackupProgress } from "./useBackupProgress";
import { BackupProgress, type BackupProgressState } from "./BackupProgress";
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

const formatCreatedAt = (preview: BackupPreview, intl: IntlShape): string => {
  const createdAt = new Date(preview.createdAt);
  if (Number.isNaN(createdAt.getTime())) return preview.createdAt;
  return intl.formatDate(createdAt, {
    dateStyle: "medium",
    timeStyle: "short",
  });
};

const PLATFORM_LABELS = new Map([
  ["macos", "macOS"],
  ["windows", "Windows"],
  ["linux", "Linux"],
]);

const formatPlatform = (preview: BackupPreview): string =>
  PLATFORM_LABELS.get(preview.sourcePlatform) ?? preview.sourcePlatform;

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
    const cancelled = await cancelBackupOperation();
    if (!cancelled) {
      setErrorMessage(
        intl.formatMessage({
          defaultMessage:
            "mausVoice could not cancel the restore. It is still running.",
        }),
      );
    }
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

const RestorePreview = ({
  preview,
  confirmation,
  onConfirmation,
  disabled,
}: {
  preview: BackupPreview;
  confirmation: string;
  onConfirmation: (value: string) => void;
  disabled: boolean;
}) => {
  return (
    <Stack spacing={2.5}>
      <BackupDialogSection
        title={<FormattedMessage defaultMessage="This backup contains" />}
      >
        <BackupSummary counts={preview.counts} included={preview.included} />
      </BackupDialogSection>
      {!preview.included.frontend ? (
        <BackupInlineNote icon={<Info size={16} strokeWidth={1.9} />}>
          <FormattedMessage defaultMessage="This backup has no browser preferences. Your current preferences will be kept." />
        </BackupInlineNote>
      ) : null}
      {preview.compatibilityWarnings.length > 0 ? (
        <BackupWarningAlert>
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
            {preview.compatibilityWarnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </Stack>
        </BackupWarningAlert>
      ) : null}
      {preview.credentialIssues.length > 0 ? (
        <BackupWarningAlert>
          <FormattedMessage defaultMessage="These stored keys cannot be carried over. You will need to enter them again after restoring." />
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
            {preview.credentialIssues.map((issue, index) => (
              <li key={`${index}-${issue}`}>{issue}</li>
            ))}
          </Stack>
        </BackupWarningAlert>
      ) : null}
      <Divider />
      <ConfirmationField
        phrase={CONFIRMATION_PHRASE}
        value={confirmation}
        onChange={onConfirmation}
        disabled={disabled}
      />
    </Stack>
  );
};

const RestoreAlerts = ({
  controller,
}: {
  controller: RestoreBackupController;
}) => (
  <>
    {controller.progress ? (
      <BackupProgress state={controller.progress} />
    ) : null}
    {controller.cancelled ? (
      <Alert severity="info" variant="outlined">
        <FormattedMessage defaultMessage="The operation was cancelled. Your current profile was kept." />
      </Alert>
    ) : null}
    {controller.restartRequired ? (
      <Alert severity="error" variant="outlined">
        <FormattedMessage defaultMessage="Restart mausVoice before restoring another backup." />
      </Alert>
    ) : null}
    {controller.errorMessage ? (
      <Alert severity="error" variant="outlined">
        {controller.errorMessage}
      </Alert>
    ) : null}
  </>
);

const RestoreBackupBody = ({
  controller,
}: {
  controller: RestoreBackupController;
}) => {
  const intl = useIntl();
  const { archive, password, preview, inspecting, restoring, confirmation } =
    controller;

  if (preview) {
    return (
      <DialogContent dividers>
        <Stack spacing={3} sx={{ pt: 0.5 }}>
          <Stack spacing={0.75}>
            <Stack
              direction="row"
              spacing={1.5}
              sx={{ alignItems: "center", justifyContent: "space-between" }}
            >
              <Stack
                direction="row"
                spacing={1}
                sx={{ alignItems: "center", minWidth: 0 }}
              >
                <Box
                  aria-hidden
                  sx={{
                    display: "flex",
                    flexShrink: 0,
                    color: "text.secondary",
                  }}
                >
                  <FileArchive size={18} strokeWidth={1.9} />
                </Box>
                <Box sx={{ minWidth: 0 }}>
                  <Typography
                    variant="body2"
                    sx={{ fontWeight: 600, overflowWrap: "anywhere" }}
                  >
                    {archive}
                  </Typography>
                  <Typography
                    variant="caption"
                    sx={{ color: "text.secondary" }}
                  >
                    {formatBytes(preview.archiveSizeBytes)}
                  </Typography>
                </Box>
              </Stack>
              <Button
                size="small"
                onClick={controller.clearPreview}
                disabled={restoring}
                sx={{ flexShrink: 0 }}
              >
                <FormattedMessage defaultMessage="Change file" />
              </Button>
            </Stack>
            <Typography variant="caption" sx={{ color: "text.secondary" }}>
              <FormattedMessage
                defaultMessage="Created {date} on {platform}, with mausVoice {version}."
                values={{
                  date: formatCreatedAt(preview, intl),
                  platform: formatPlatform(preview),
                  version: preview.appVersion,
                }}
              />
            </Typography>
          </Stack>
          <Divider />
          <RestoreAlerts controller={controller} />
          <RestorePreview
            preview={preview}
            confirmation={confirmation}
            onConfirmation={controller.setConfirmation}
            disabled={restoring}
          />
        </Stack>
      </DialogContent>
    );
  }

  return (
    <DialogContent dividers>
      <Stack spacing={3} sx={{ pt: 0.5 }}>
        <ConsequenceList
          plain
          label={<FormattedMessage defaultMessage="Restoring will replace" />}
          items={[
            <FormattedMessage
              key="history"
              defaultMessage="History and recordings"
            />,
            <FormattedMessage
              key="preferences"
              defaultMessage="Preferences and writing styles"
            />,
            <FormattedMessage
              key="dictionary"
              defaultMessage="Dictionary terms"
            />,
            <FormattedMessage
              key="credentials"
              defaultMessage="Stored API keys"
            />,
          ]}
        />
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="This cannot be undone from inside mausVoice." />
        </Typography>
        <BackupFileField
          label={intl.formatMessage({ defaultMessage: "Backup file" })}
          placeholder={intl.formatMessage({
            defaultMessage: "Choose a .mvbackup file",
          })}
          value={archive ?? ""}
          chooseLabel={<FormattedMessage defaultMessage="Choose" />}
          onChoose={() => void controller.chooseArchive()}
          disabled={inspecting || restoring}
        />
        <BackupDialogSection
          title={<FormattedMessage defaultMessage="Password" />}
        >
          <BackupPasswordField
            value={password}
            onChange={controller.setPassword}
            disabled={restoring || inspecting}
            autoComplete="current-password"
            helperText={intl.formatMessage(
              { defaultMessage: "At least {count} characters." },
              { count: BACKUP_MIN_PASSWORD_LENGTH },
            )}
          />
          <BackupInlineNote icon={<LockKeyhole size={16} strokeWidth={1.9} />}>
            <FormattedMessage defaultMessage="The password is checked before anything is replaced." />
          </BackupInlineNote>
        </BackupDialogSection>
        <RestoreAlerts controller={controller} />
      </Stack>
    </DialogContent>
  );
};

const RestoreCancelButton = ({
  controller,
  busy,
}: {
  controller: RestoreBackupController;
  busy: boolean;
}) => (
  <Button onClick={busy ? () => void controller.cancel() : controller.close}>
    {busy ? (
      <FormattedMessage defaultMessage="Cancel operation" />
    ) : (
      <FormattedMessage defaultMessage="Cancel" />
    )}
  </Button>
);

const RestorePrimaryButton = ({
  controller,
  canInspect,
}: {
  controller: RestoreBackupController;
  canInspect: boolean;
}) => {
  const intl = useIntl();
  if (controller.preview) {
    return (
      <Button
        color="error"
        variant="contained"
        onClick={() => void controller.restore()}
        disabled={!controller.canRestore}
        aria-busy={controller.restoring || undefined}
      >
        {controller.restoring ? (
          <BusyButtonLabel
            label={intl.formatMessage({
              defaultMessage: "Restoring backup",
            })}
          >
            <FormattedMessage defaultMessage="Restore this backup" />
          </BusyButtonLabel>
        ) : (
          <FormattedMessage defaultMessage="Restore this backup" />
        )}
      </Button>
    );
  }

  return (
    <Button
      variant="contained"
      onClick={() => void controller.inspect()}
      disabled={!canInspect}
      aria-busy={controller.inspecting || undefined}
    >
      {controller.inspecting ? (
        <BusyButtonLabel
          label={intl.formatMessage({
            defaultMessage: "Checking backup",
          })}
        >
          <FormattedMessage defaultMessage="Check backup" />
        </BusyButtonLabel>
      ) : (
        <FormattedMessage defaultMessage="Check backup" />
      )}
    </Button>
  );
};

const RestoreBackupActions = ({
  controller,
}: {
  controller: RestoreBackupController;
}) => {
  const busy = controller.inspecting || controller.restoring;
  const canInspect =
    controller.archive !== null &&
    Array.from(controller.password).length >= BACKUP_MIN_PASSWORD_LENGTH &&
    !busy &&
    !controller.restartRequired;

  return (
    <DialogActions>
      <RestoreCancelButton controller={controller} busy={busy} />
      <RestorePrimaryButton controller={controller} canInspect={canInspect} />
    </DialogActions>
  );
};

/**
 * Restore a portable archive over the current profile. The archive is inspected
 * first, so the person sees exactly what will replace their data before the
 * destructive step, and the destructive step asks them to type a confirmation.
 */
export const RestoreBackupDialog = () => {
  const open = useAppStore((state) => state.settings.restoreBackupDialogOpen);
  const controller = useRestoreBackupDialog(open);
  const busy = controller.inspecting || controller.restoring;

  return (
    <BackupDialogShell
      open={open}
      onClose={controller.close}
      closeDisabled={busy}
      title={<FormattedMessage defaultMessage="Restore from a backup" />}
    >
      <RestoreBackupBody controller={controller} />
      <RestoreBackupActions controller={controller} />
    </BackupDialogShell>
  );
};
