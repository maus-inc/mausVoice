import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import type { BackupPreview } from "@maus-inc/desktop-native-apis";
import { useAppStore } from "../../store";
import { getBackupRepo } from "../../repos";
import { getLogger } from "../../utils/log.utils";
import {
  useDialogTitleId,
  DialogTitleWithClose,
} from "../common/DialogTitleWithClose";
import { BackupPasswordField } from "./BackupPasswordField";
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
  const busyRef = useRef(false);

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

  const canRestore =
    !restoring &&
    preview !== null &&
    preview.included.database &&
    preview.databaseSchemaSupported &&
    archive !== null &&
    confirmation.trim().toLowerCase() === CONFIRMATION_PHRASE;

  const applyOutcome = (outcome: RestoreBackupOutcome) => {
    if (outcome.status === "reloaded") {
      return;
    }
    if (outcome.status === "cancelled") {
      setCancelled(true);
    } else if (outcome.reason === "restored-not-finished") {
      setErrorMessage(
        intl.formatMessage({
          defaultMessage:
            "The restored profile is in place, but mausVoice could not finish. Restart mausVoice to continue.",
        }),
      );
    } else if (outcome.reason === "browser-rollback-failed") {
      setErrorMessage(
        intl.formatMessage({
          defaultMessage:
            "The previous profile was restored, but this window could not restore its settings. Restart mausVoice.",
        }),
      );
    } else if (outcome.message) {
      setErrorMessage(outcome.message);
    } else {
      setErrorMessage(
        intl.formatMessage({
          defaultMessage:
            "The restore did not finish. Try again or restart mausVoice.",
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
    busyRef.current = true;
    setRestoring(true);
    setErrorMessage(null);
    setCancelled(false);
    setProgress({ stage: "restoring", processedBytes: 0, totalBytes: 0 });
    try {
      applyOutcome(
        await restoreBackupProfile(archive, password, {
          sizeBytes: preview.archiveSizeBytes,
          modifiedMs: preview.archiveModifiedMs,
        }),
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
    setPassword: (value: string) => {
      setPassword(value);
      setPreview(null);
      setConfirmation("");
      setErrorMessage(null);
      setCancelled(false);
    },
    setConfirmation,
    chooseArchive,
    inspect,
    restore,
    cancel: cancelBackupOperation,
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
  const intl = useIntl();
  return (
    <Stack spacing={1.5}>
      <Typography variant="subtitle2">
        <FormattedMessage defaultMessage="This backup contains" />
      </Typography>
      <BackupSummary counts={preview.counts} included={preview.included} />
      {!preview.included.frontend ? (
        <Alert severity="info" variant="outlined">
          <FormattedMessage defaultMessage="This backup has no browser preferences. Your current preferences will be kept." />
        </Alert>
      ) : null}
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
      {preview.compatibilityWarnings.length > 0 ? (
        <Alert severity="warning" variant="outlined">
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
            {preview.compatibilityWarnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </Stack>
        </Alert>
      ) : null}
      {preview.credentialIssues.length > 0 ? (
        <Alert severity="warning" variant="outlined">
          <FormattedMessage defaultMessage="These stored keys cannot be carried over. You will need to enter them again after restoring." />
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
            {preview.credentialIssues.map((issue, index) => (
              <li key={`${index}-${issue}`}>{issue}</li>
            ))}
          </Stack>
        </Alert>
      ) : null}
      <ConfirmationField
        phrase={CONFIRMATION_PHRASE}
        value={confirmation}
        onChange={onConfirmation}
        disabled={disabled}
      />
    </Stack>
  );
};

const OpenBackupButton = ({
  controller,
}: {
  controller: RestoreBackupController;
}) => (
  <Button
    variant="contained"
    onClick={() => void controller.inspect()}
    disabled={
      controller.archive === null ||
      Array.from(controller.password).length < BACKUP_MIN_PASSWORD_LENGTH ||
      controller.inspecting ||
      controller.restoring
    }
  >
    <FormattedMessage defaultMessage="Open backup" />
  </Button>
);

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
  return (
    <DialogContent>
      <Stack spacing={2.5} sx={{ mt: 1 }}>
        <Alert severity="warning" variant="outlined">
          <FormattedMessage defaultMessage="Restoring replaces the history, recordings, preferences and stored API keys on this computer with the ones in the backup. This cannot be undone from inside mausVoice." />
        </Alert>
        <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
          <TextField
            fullWidth
            size="small"
            label={intl.formatMessage({ defaultMessage: "Backup file" })}
            value={archive ?? ""}
            placeholder={intl.formatMessage({
              defaultMessage: "Choose a .mvbackup file",
            })}
            slotProps={{ htmlInput: { readOnly: true } }}
          />
          <Button
            variant="outlined"
            onClick={() => void controller.chooseArchive()}
            disabled={inspecting || restoring}
          >
            <FormattedMessage defaultMessage="Choose" />
          </Button>
        </Stack>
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
        {!preview ? <OpenBackupButton controller={controller} /> : null}
        <RestoreAlerts controller={controller} />
        {preview ? (
          <RestorePreview
            preview={preview}
            confirmation={confirmation}
            onConfirmation={controller.setConfirmation}
            disabled={restoring}
          />
        ) : null}
      </Stack>
    </DialogContent>
  );
};

const RestoreBackupActions = ({
  controller,
}: {
  controller: RestoreBackupController;
}) => (
  <DialogActions>
    {controller.restoring || controller.inspecting ? null : (
      <Button onClick={controller.close}>
        <FormattedMessage defaultMessage="Cancel" />
      </Button>
    )}
    {controller.restoring || controller.inspecting ? (
      <Button onClick={() => void controller.cancel()}>
        <FormattedMessage defaultMessage="Cancel operation" />
      </Button>
    ) : (
      <Button
        color="error"
        variant="contained"
        onClick={() => void controller.restore()}
        disabled={!controller.canRestore}
      >
        <FormattedMessage defaultMessage="Restore this backup" />
      </Button>
    )}
  </DialogActions>
);

/**
 * Restore a portable archive over the current profile. The archive is inspected
 * first, so the person sees exactly what will replace their data before the
 * destructive step, and the destructive step asks them to type a confirmation.
 */
export const RestoreBackupDialog = () => {
  const titleId = useDialogTitleId();
  const open = useAppStore((state) => state.settings.restoreBackupDialogOpen);
  const controller = useRestoreBackupDialog(open);
  const busy = controller.inspecting || controller.restoring;

  return (
    <Dialog
      open={open}
      onClose={controller.close}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
    >
      <DialogTitleWithClose
        titleId={titleId}
        onClose={controller.close}
        closeDisabled={busy}
      >
        <FormattedMessage defaultMessage="Restore from a backup" />
      </DialogTitleWithClose>
      <RestoreBackupBody controller={controller} />
      <RestoreBackupActions controller={controller} />
    </Dialog>
  );
};
