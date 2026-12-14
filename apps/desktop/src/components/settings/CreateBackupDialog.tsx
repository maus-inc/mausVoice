import {
  Alert,
  Box,
  Button,
  DialogActions,
  DialogContent,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import { CircleCheck, FolderOpen, LockKeyhole } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type { BackupCreateResult } from "@maus-inc/desktop-native-apis";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useAppStore } from "../../store";
import { getBackupRepo } from "../../repos";
import {
  readApplicationStorage,
  readPersistedLocalState,
} from "../../utils/backup-storage.utils";
import { formatBytes } from "../../utils/format-bytes.utils";
import { getLogger } from "../../utils/log.utils";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { SettingSection } from "../common/SettingSection";
import { BackupPasswordField } from "./BackupPasswordField";
import { settingGlyphProps } from "./setting-row-chassis";
import {
  BackupDialogSection,
  BackupFileField,
  BackupInlineNote,
} from "./BackupDialogFields";
import { BackupWarningAlert } from "./BackupWarningAlert";
import { BackupDialogShell } from "./BackupDialogShell";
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

type CreateBackupForm = {
  destination: string | null;
  replaceExisting: boolean;
  includeModels: boolean;
  password: string;
  confirmation: string;
};

const INITIAL_CREATE_FORM: CreateBackupForm = {
  destination: null,
  replaceExisting: false,
  includeModels: true,
  password: "",
  confirmation: "",
};

const useCreateBackupDialog = (open: boolean) => {
  const intl = useIntl();
  const [form, setForm] = useState<CreateBackupForm>(INITIAL_CREATE_FORM);
  const {
    destination,
    replaceExisting,
    includeModels,
    password,
    confirmation,
  } = form;
  const updateForm = (patch: Partial<CreateBackupForm>) =>
    setForm((current) => ({ ...current, ...patch }));
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<BackupProgressState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<BackupCreateResult | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setForm((current) => ({ ...current, password: "", confirmation: "" }));
      return;
    }
    setForm({ ...INITIAL_CREATE_FORM });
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

  const reset = () => {
    if (busyRef.current) return;
    setForm({ ...INITIAL_CREATE_FORM });
    setResult(null);
    setErrorMessage(null);
    setCancelled(false);
    setProgress(null);
  };

  const chooseDestination = async () => {
    try {
      const chosen = await getBackupRepo().pickDestination();
      if (chosen) {
        updateForm({
          destination: chosen.path,
          replaceExisting: chosen.replaceExisting,
        });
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

  const cancel = async () => {
    const cancelled = await cancelBackupOperation();
    if (!cancelled && busyRef.current) {
      setErrorMessage(
        intl.formatMessage({
          defaultMessage:
            "mausVoice could not cancel the backup. It is still running.",
        }),
      );
    }
  };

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
        replaceExisting,
        frontendState: readPersistedLocalState(),
        applicationStorage: readApplicationStorage(),
      });
      setResult(created);
      updateForm({ password: "", confirmation: "" });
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
    setIncludeModels: (includeModels: boolean) => updateForm({ includeModels }),
    setPassword: (password: string) => updateForm({ password }),
    setConfirmation: (confirmation: string) => updateForm({ confirmation }),
    close,
    reset,
    chooseDestination,
    create,
    cancel,
  };
};

type CreateBackupController = ReturnType<typeof useCreateBackupDialog>;

const BackupSavedStatus = ({ children }: { children: ReactNode }) => {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <Typography
      ref={headingRef}
      variant="subtitle1"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      tabIndex={-1}
      sx={{ fontWeight: 700 }}
    >
      {children}
    </Typography>
  );
};

const CreateBackupResultView = ({ result }: { result: BackupCreateResult }) => {
  const [revealFailed, setRevealFailed] = useState(false);
  const [revealing, setRevealing] = useState(false);
  return (
    <Stack spacing={3}>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: "flex-start" }}>
        <Box
          aria-hidden
          sx={{
            display: "flex",
            flexShrink: 0,
            mt: 0.25,
            color: "success.main",
          }}
        >
          <CircleCheck {...settingGlyphProps} />
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <BackupSavedStatus>
            <FormattedMessage defaultMessage="Backup saved" />
          </BackupSavedStatus>
          <Typography
            variant="body2"
            sx={{ color: "text.secondary", overflowWrap: "anywhere" }}
          >
            <FormattedMessage
              defaultMessage="Saved to {path} ({size})."
              values={{
                path: result.path,
                size: formatBytes(result.sizeBytes),
              }}
            />
          </Typography>
          <Button
            variant="text"
            size="small"
            startIcon={<FolderOpen size={18} strokeWidth={1.9} />}
            disabled={revealing}
            aria-busy={revealing || undefined}
            onClick={() => {
              if (revealing) return;
              setRevealFailed(false);
              setRevealing(true);
              void revealItemInDir(result.path)
                .catch((error) => {
                  getLogger().error("Failed to reveal the backup", error);
                  setRevealFailed(true);
                })
                .finally(() => setRevealing(false));
            }}
            sx={{ mt: 0.5, px: 0.5 }}
          >
            <FormattedMessage defaultMessage="Show in folder" />
          </Button>
          {revealFailed ? (
            <Alert severity="error" variant="outlined" sx={{ mt: 1 }}>
              <FormattedMessage defaultMessage="Could not show the backup in its folder. Open the folder yourself to find the file." />
            </Alert>
          ) : null}
        </Box>
      </Stack>
      <BackupDialogSection
        title={<FormattedMessage defaultMessage="This backup contains" />}
      >
        <BackupSummary counts={result.counts} included={result.included} />
      </BackupDialogSection>
      {!result.included.frontend ? (
        <BackupWarningAlert>
          <FormattedMessage defaultMessage="This backup does not include browser preferences. Your database and files are still in the backup." />
        </BackupWarningAlert>
      ) : null}
      {result.warnings.length > 0 ? (
        <BackupWarningAlert>
          <Stack component="ul" spacing={0.5} sx={{ m: 0, pl: 2 }}>
            {result.warnings.map((warning, index) => (
              <li key={`${index}-${warning}`}>{warning}</li>
            ))}
          </Stack>
        </BackupWarningAlert>
      ) : null}
    </Stack>
  );
};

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
  const locked = busy;

  if (result) {
    return (
      <DialogContent dividers>
        <CreateBackupResultView result={result} />
      </DialogContent>
    );
  }

  return (
    <DialogContent dividers>
      <Stack spacing={3} sx={{ pt: 0.5 }}>
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="The backup is one encrypted file. Move it to another computer and restore it there to bring your history, recordings, preferences, dictionary, writing styles and stored API keys with you." />
        </Typography>
        <BackupFileField
          label={intl.formatMessage({ defaultMessage: "Save to" })}
          placeholder={intl.formatMessage({
            defaultMessage: "Choose a folder and file name",
          })}
          value={destination ?? ""}
          chooseLabel={<FormattedMessage defaultMessage="Choose" />}
          onChoose={() => void controller.chooseDestination()}
          disabled={locked}
        />
        <BackupDialogSection
          title={<FormattedMessage defaultMessage="Password" />}
        >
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
          <BackupInlineNote icon={<LockKeyhole size={16} strokeWidth={1.9} />}>
            <FormattedMessage defaultMessage="There is no way to recover this password. Without it, the backup cannot be opened." />
          </BackupInlineNote>
        </BackupDialogSection>
        <BackupDialogSection
          title={<FormattedMessage defaultMessage="Options" />}
        >
          <SettingSection
            titleComponent="h4"
            title={
              <FormattedMessage defaultMessage="Include downloaded models" />
            }
            description={
              <FormattedMessage defaultMessage="Models can be several gigabytes. Leaving them out keeps the backup small. mausVoice downloads them again after restoring." />
            }
            action={
              <Switch
                checked={includeModels}
                onChange={(event) =>
                  controller.setIncludeModels(event.target.checked)
                }
                disabled={locked}
                slotProps={{
                  input: {
                    role: "switch",
                    "aria-label": intl.formatMessage({
                      defaultMessage: "Include downloaded models",
                    }),
                  },
                }}
              />
            }
            sx={{ alignItems: "flex-start" }}
          />
        </BackupDialogSection>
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
      </Stack>
    </DialogContent>
  );
};

const dismissAction = (controller: CreateBackupController) => {
  if (controller.result) {
    return (
      <Button onClick={controller.reset}>
        <FormattedMessage defaultMessage="Create another" />
      </Button>
    );
  }
  if (controller.busy) {
    return (
      <Button onClick={() => void controller.cancel()}>
        <FormattedMessage defaultMessage="Cancel backup" />
      </Button>
    );
  }
  return (
    <Button onClick={controller.close}>
      <FormattedMessage defaultMessage="Cancel" />
    </Button>
  );
};

const CreateBackupActions = ({
  controller,
}: {
  controller: CreateBackupController;
}) => {
  const intl = useIntl();

  return (
    <DialogActions>
      {dismissAction(controller)}
      {controller.result ? (
        <Button variant="contained" onClick={controller.close}>
          <FormattedMessage defaultMessage="Done" />
        </Button>
      ) : (
        <Button
          variant="contained"
          onClick={() => void controller.create()}
          disabled={!controller.canCreate}
          aria-busy={controller.busy || undefined}
        >
          {controller.busy ? (
            <BusyButtonLabel
              label={intl.formatMessage({
                defaultMessage: "Creating backup",
              })}
            >
              <FormattedMessage defaultMessage="Create backup" />
            </BusyButtonLabel>
          ) : (
            <FormattedMessage defaultMessage="Create backup" />
          )}
        </Button>
      )}
    </DialogActions>
  );
};

/**
 * Create a portable archive. The native command owns the archive format and the
 * encryption; this dialog collects the three things it cannot decide alone:
 * where the file goes, whether large models travel with it, and the password.
 */
export const CreateBackupDialog = () => {
  const open = useAppStore((state) => state.settings.createBackupDialogOpen);
  const controller = useCreateBackupDialog(open);

  return (
    <BackupDialogShell
      open={open}
      onClose={controller.close}
      closeDisabled={controller.busy}
      title={<FormattedMessage defaultMessage="Create a backup" />}
    >
      <CreateBackupBody controller={controller} />
      <CreateBackupActions controller={controller} />
    </BackupDialogShell>
  );
};
