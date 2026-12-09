import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type { BackupCreateResult } from "@maus-inc/desktop-native-apis";
import { useAppStore } from "../../store";
import { getBackupRepo } from "../../repos";
import {
  readApplicationStorage,
  readPersistedLocalState,
} from "../../utils/backup-storage.utils";
import { formatBytes } from "../../utils/format-bytes.utils";
import { getLogger } from "../../utils/log.utils";
import {
  useDialogTitleId,
  DialogTitleWithClose,
} from "../common/DialogTitleWithClose";
import { BackupPasswordField } from "./BackupPasswordField";
import { useBackupProgress } from "./useBackupProgress";
import { BackupProgress, type BackupProgressState } from "./BackupProgress";
import { BackupSummary } from "./BackupSummary";
import {
  BACKUP_MIN_PASSWORD_LENGTH,
  backupErrorMessage,
  cancelBackupOperation,
  closeBackupDialog,
  isBackupCancellation,
} from "./backup-dialog.utils";

const useCreateBackupDialog = (open: boolean) => {
  const intl = useIntl();
  const [destination, setDestination] = useState<string | null>(null);
  const [includeModels, setIncludeModels] = useState(true);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<BackupProgressState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<BackupCreateResult | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setPassword("");
      setConfirmation("");
      return;
    }
    setDestination(null);
    setIncludeModels(true);
    setPassword("");
    setConfirmation("");
    setBusy(false);
    setProgress(null);
    setErrorMessage(null);
    setResult(null);
    setCancelled(false);
    busyRef.current = false;
  }, [open]);

  useBackupProgress(open, busyRef, setProgress);

  const close = () => {
    if (!busyRef.current) closeBackupDialog("createBackupDialogOpen");
  };

  const chooseDestination = async () => {
    try {
      const chosen = await getBackupRepo().pickDestination();
      if (chosen) {
        setDestination(chosen);
        setErrorMessage(null);
        setResult(null);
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

  const passwordLongEnough =
    Array.from(password).length >= BACKUP_MIN_PASSWORD_LENGTH;
  const passwordsMatch = password === confirmation;
  const showMismatch = confirmation.length > 0 && !passwordsMatch;
  const canCreate =
    !busy && destination !== null && passwordLongEnough && passwordsMatch;

  const create = async () => {
    if (!canCreate || busyRef.current || destination === null) return;
    busyRef.current = true;
    setBusy(true);
    setErrorMessage(null);
    setCancelled(false);
    setResult(null);
    setProgress({ stage: "preparing", processedBytes: 0, totalBytes: 0 });
    try {
      const created = await getBackupRepo().create({
        destination,
        password,
        includeModels,
        frontendState: readPersistedLocalState(),
        applicationStorage: readApplicationStorage(),
      });
      setResult(created);
      setPassword("");
      setConfirmation("");
      setProgress(null);
    } catch (error) {
      const message = backupErrorMessage(error);
      if (isBackupCancellation(message)) {
        setCancelled(true);
      } else {
        getLogger().error("Failed to create a backup", error);
        setErrorMessage(message);
      }
      setProgress(null);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return {
    open,
    destination,
    includeModels,
    password,
    confirmation,
    busy,
    progress,
    errorMessage,
    result,
    cancelled,
    showMismatch,
    canCreate,
    setIncludeModels,
    setPassword,
    setConfirmation,
    close,
    chooseDestination,
    create,
    cancel: cancelBackupOperation,
  };
};

type CreateBackupController = ReturnType<typeof useCreateBackupDialog>;

const CreateBackupResultView = ({ result }: { result: BackupCreateResult }) => (
  <Stack spacing={1.5}>
    <Alert severity="success" variant="outlined">
      <FormattedMessage
        defaultMessage="Backup saved to {path} ({size})."
        values={{
          path: result.path,
          size: formatBytes(result.sizeBytes),
        }}
      />
    </Alert>
    <BackupSummary counts={result.counts} included={result.included} />
    {!result.included.frontend ? (
      <Alert severity="warning" variant="outlined">
        <FormattedMessage defaultMessage="This backup does not include browser preferences. Your database and files are still in the backup." />
      </Alert>
    ) : null}
    {result.warnings.length > 0 ? (
      <Alert severity="warning" variant="outlined">
        <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
          {result.warnings.map((warning, index) => (
            <li key={`${index}-${warning}`}>{warning}</li>
          ))}
        </Stack>
      </Alert>
    ) : null}
  </Stack>
);

const CreateBackupBody = ({
  controller,
}: {
  controller: CreateBackupController;
}) => {
  const intl = useIntl();
  const {
    destination,
    includeModels,
    password,
    confirmation,
    busy,
    progress,
    errorMessage,
    result,
    cancelled,
    showMismatch,
  } = controller;
  const locked = busy || result !== null;

  return (
    <DialogContent>
      <Stack spacing={2.5} sx={{ mt: 1 }}>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="The backup is one encrypted file. Move it to another computer and restore it there to bring your history, recordings, preferences, dictionary, writing styles and stored API keys with you." />
        </Typography>
        <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
          <TextField
            fullWidth
            size="small"
            label={intl.formatMessage({ defaultMessage: "Save to" })}
            value={destination ?? ""}
            placeholder={intl.formatMessage({
              defaultMessage: "Choose a folder and file name",
            })}
            slotProps={{ htmlInput: { readOnly: true } }}
          />
          <Button
            variant="outlined"
            onClick={() => void controller.chooseDestination()}
            disabled={locked}
          >
            <FormattedMessage defaultMessage="Choose" />
          </Button>
        </Stack>
        <FormControlLabel
          control={
            <Switch
              checked={includeModels}
              onChange={(event) =>
                controller.setIncludeModels(event.target.checked)
              }
              disabled={locked}
            />
          }
          label={intl.formatMessage({
            defaultMessage: "Include downloaded models",
          })}
        />
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Models can be several gigabytes. Leaving them out keeps the backup small; mausVoice downloads them again after restoring." />
        </Typography>
        <BackupPasswordField
          value={password}
          onChange={controller.setPassword}
          disabled={locked}
          autoComplete="new-password"
          helperText={intl.formatMessage(
            { defaultMessage: "At least {count} characters." },
            { count: BACKUP_MIN_PASSWORD_LENGTH },
          )}
        />
        <BackupPasswordField
          value={confirmation}
          onChange={controller.setConfirmation}
          disabled={locked}
          autoComplete="new-password"
          label={intl.formatMessage({ defaultMessage: "Confirm password" })}
          helperText={
            showMismatch
              ? intl.formatMessage({
                  defaultMessage: "The passwords do not match.",
                })
              : undefined
          }
          error={showMismatch}
        />
        <Alert severity="info" variant="outlined">
          <FormattedMessage defaultMessage="There is no way to recover this password. Without it, the backup cannot be opened." />
        </Alert>
        {progress ? <BackupProgress state={progress} /> : null}
        {cancelled ? (
          <Alert severity="info" variant="outlined">
            <FormattedMessage defaultMessage="The backup was cancelled. No file was saved." />
          </Alert>
        ) : null}
        {errorMessage ? (
          <Alert severity="error" variant="outlined">
            {errorMessage}
          </Alert>
        ) : null}
        {result ? <CreateBackupResultView result={result} /> : null}
      </Stack>
    </DialogContent>
  );
};

const dismissAction = (controller: CreateBackupController) => {
  if (controller.result) {
    return (
      <Button onClick={controller.close}>
        <FormattedMessage defaultMessage="Close" />
      </Button>
    );
  }
  if (controller.busy) return null;
  return (
    <Button onClick={controller.close}>
      <FormattedMessage defaultMessage="Cancel" />
    </Button>
  );
};

const primaryAction = (controller: CreateBackupController) => {
  if (controller.result) return null;
  if (controller.busy) {
    return (
      <Button onClick={() => void controller.cancel()}>
        <FormattedMessage defaultMessage="Cancel backup" />
      </Button>
    );
  }
  return (
    <Button
      variant="contained"
      onClick={() => void controller.create()}
      disabled={!controller.canCreate}
    >
      <FormattedMessage defaultMessage="Create backup" />
    </Button>
  );
};

const CreateBackupActions = ({
  controller,
}: {
  controller: CreateBackupController;
}) => (
  <DialogActions>
    {dismissAction(controller)}
    {primaryAction(controller)}
  </DialogActions>
);

/**
 * Create a portable archive. The native command owns the archive format and the
 * encryption; this dialog collects the three things it cannot decide alone:
 * where the file goes, whether large models travel with it, and the password.
 */
export const CreateBackupDialog = () => {
  const titleId = useDialogTitleId();
  const open = useAppStore((state) => state.settings.createBackupDialogOpen);
  const controller = useCreateBackupDialog(open);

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
        closeDisabled={controller.busy}
      >
        <FormattedMessage defaultMessage="Create a backup" />
      </DialogTitleWithClose>
      <CreateBackupBody controller={controller} />
      <CreateBackupActions controller={controller} />
    </Dialog>
  );
};
