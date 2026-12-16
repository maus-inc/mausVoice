import {
  Button,
  DialogActions,
  DialogContent,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import { FolderOpen, LockKeyhole } from "lucide-react";
import {
  type MutableRefObject,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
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
import { SettingSection } from "../common/SettingSection";
import { BackupPasswordField } from "./BackupPasswordField";
import {
  BackupDialogSection,
  BackupFileField,
  BackupInlineNote,
} from "./BackupDialogFields";
import { BackupDialogShell } from "./BackupDialogShell";
import {
  BackupCoverageList,
  BackupFlowHeader,
  BackupFooterHint,
  BackupNotice,
  BackupNoticeList,
  BackupOperationStage,
} from "./BackupFlow";
import { useBackupProgress } from "./useBackupProgress";
import type { BackupProgressState } from "./BackupProgress";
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

type CreateBackupStep = "destination" | "password";

const INITIAL_CREATE_FORM: CreateBackupForm = {
  destination: null,
  replaceExisting: false,
  includeModels: true,
  password: "",
  confirmation: "",
};

type PickDestinationDeps = {
  pickingRef: MutableRefObject<boolean>;
  setPicking: (picking: boolean) => void;
  onChosen: (chosen: { path: string; replaceExisting: boolean }) => void;
  onError: (message: string) => void;
  pickerErrorMessage: () => string;
};

const pickBackupDestination = async ({
  pickingRef,
  setPicking,
  onChosen,
  onError,
  pickerErrorMessage,
}: PickDestinationDeps) => {
  if (pickingRef.current) return;
  pickingRef.current = true;
  setPicking(true);
  try {
    const chosen = await getBackupRepo().pickDestination();
    if (chosen) onChosen(chosen);
  } catch (error) {
    onError(error instanceof Error ? error.message : pickerErrorMessage());
  } finally {
    pickingRef.current = false;
    setPicking(false);
  }
};

type CreateBackupDeps = {
  destination: string | null;
  password: string;
  includeModels: boolean;
  replaceExisting: boolean;
  canCreate: boolean;
  busyRef: MutableRefObject<boolean>;
  setBusy: (busy: boolean) => void;
  setErrorMessage: (message: string | null) => void;
  setCancelled: (cancelled: boolean) => void;
  setResult: (result: BackupCreateResult | null) => void;
  setProgress: (progress: BackupProgressState | null) => void;
  clearPassword: () => void;
};

const createBackup = async ({
  destination,
  password,
  includeModels,
  replaceExisting,
  canCreate,
  busyRef,
  setBusy,
  setErrorMessage,
  setCancelled,
  setResult,
  setProgress,
  clearPassword,
}: CreateBackupDeps) => {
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
    clearPassword();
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

type CancelBackupDeps = {
  busyRef: MutableRefObject<boolean>;
  setErrorMessage: (message: string | null) => void;
  cancelOperation: () => Promise<boolean>;
  stillRunningMessage: () => string;
};

const cancelBackup = async ({
  busyRef,
  setErrorMessage,
  cancelOperation,
  stillRunningMessage,
}: CancelBackupDeps) => {
  const cancelled = await cancelOperation();
  if (!cancelled && busyRef.current) {
    setErrorMessage(stillRunningMessage());
  }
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
  const [step, setStep] = useState<CreateBackupStep>("destination");
  const [busy, setBusy] = useState(false);
  const [pickingDestination, setPickingDestination] = useState(false);
  const [progress, setProgress] = useState<BackupProgressState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<BackupCreateResult | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const busyRef = useRef(false);
  const pickingDestinationRef = useRef(false);

  useEffect(() => {
    setPickingDestination(false);
    pickingDestinationRef.current = false;
    if (!open) {
      setForm((current) => ({ ...current, password: "", confirmation: "" }));
      return;
    }
    setForm({ ...INITIAL_CREATE_FORM });
    setStep("destination");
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
    setStep("destination");
    setResult(null);
    setErrorMessage(null);
    setCancelled(false);
    setProgress(null);
    setPickingDestination(false);
    pickingDestinationRef.current = false;
  };

  const chooseDestination = () =>
    pickBackupDestination({
      pickingRef: pickingDestinationRef,
      setPicking: setPickingDestination,
      onChosen: (chosen) => {
        updateForm({
          destination: chosen.path,
          replaceExisting: chosen.replaceExisting,
        });
        setErrorMessage(null);
        setResult(null);
        setCancelled(false);
      },
      onError: setErrorMessage,
      pickerErrorMessage: () =>
        intl.formatMessage({
          defaultMessage: "Could not open the file picker.",
        }),
    });

  const passwordLongEnough =
    Array.from(password).length >= BACKUP_MIN_PASSWORD_LENGTH;
  const passwordsMatch = password === confirmation;
  const canContinue = !busy && destination !== null;
  const canCreate = canContinue && passwordLongEnough && passwordsMatch;

  const cancel = () =>
    cancelBackup({
      busyRef,
      setErrorMessage,
      cancelOperation: cancelBackupOperation,
      stillRunningMessage: () =>
        intl.formatMessage({
          defaultMessage:
            "mausVoice could not stop the backup. It is still running.",
        }),
    });

  const create = () =>
    createBackup({
      destination,
      password,
      includeModels,
      replaceExisting,
      canCreate,
      busyRef,
      setBusy,
      setErrorMessage,
      setCancelled,
      setResult,
      setProgress,
      clearPassword: () => updateForm({ password: "", confirmation: "" }),
    });

  return {
    open,
    step,
    destination,
    includeModels,
    password,
    confirmation,
    busy,
    pickingDestination,
    progress,
    errorMessage,
    result,
    cancelled,
    canContinue,
    canCreate,
    setIncludeModels: (includeModels: boolean) => updateForm({ includeModels }),
    setPassword: (password: string) => updateForm({ password }),
    setConfirmation: (confirmation: string) => updateForm({ confirmation }),
    goToPassword: () => {
      if (destination === null) return;
      setStep("password");
      setErrorMessage(null);
    },
    goToDestination: () => {
      setStep("destination");
      setErrorMessage(null);
    },
    close,
    reset,
    chooseDestination,
    create,
    cancel,
  };
};

type CreateBackupController = ReturnType<typeof useCreateBackupDialog>;

const CreateBackupResultView = ({
  result,
  headingRef,
}: {
  result: BackupCreateResult;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) => {
  const intl = useIntl();
  const [revealFailed, setRevealFailed] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const warnings = [...result.warnings];
  if (
    result.counts.missingRecordings > 0 &&
    !warnings.some((warning) => /recording/i.test(warning))
  ) {
    warnings.push(
      intl.formatMessage(
        {
          defaultMessage:
            "{count, plural, one {# recording was already missing when this backup was made.} other {# recordings were already missing when this backup was made.}}",
        },
        { count: result.counts.missingRecordings },
      ),
    );
  }

  return (
    <Stack spacing={2.5}>
      <BackupNotice
        tone="success"
        title={<FormattedMessage defaultMessage="Backup ready" />}
        titleRef={headingRef}
      >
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
          <Typography
            variant="body2"
            role="alert"
            sx={{ color: "error.main", mt: 1 }}
          >
            <FormattedMessage defaultMessage="mausVoice could not open the folder. Open it yourself to find the file." />
          </Typography>
        ) : null}
      </BackupNotice>
      <BackupSummary
        counts={result.counts}
        included={result.included}
        sizeBytes={result.sizeBytes}
        showMissingRecordings={
          !warnings.some((warning) => /recording/i.test(warning))
        }
      />
      {!result.included.frontend ? (
        <BackupNotice
          tone="info"
          title={
            <FormattedMessage defaultMessage="Preferences were not included" />
          }
        >
          <FormattedMessage defaultMessage="Your history and files are still in the backup. Restoring it keeps the preferences already on this computer." />
        </BackupNotice>
      ) : null}
      {warnings.length > 0 ? (
        <BackupNotice
          tone="warning"
          title={
            <FormattedMessage defaultMessage="Some items need attention" />
          }
        >
          <BackupNoticeList items={warnings} />
        </BackupNotice>
      ) : null}
    </Stack>
  );
};

const CreateBackupDestinationStep = ({
  controller,
  headingRef,
}: {
  controller: CreateBackupController;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) => {
  const intl = useIntl();
  const { destination, includeModels, busy, pickingDestination } = controller;
  return (
    <>
      <BackupFlowHeader
        title={<FormattedMessage defaultMessage="Choose where it goes" />}
        description={
          <FormattedMessage defaultMessage="One encrypted file with everything mausVoice stores for you on this computer." />
        }
        headingRef={headingRef}
      />
      <BackupFileField
        label={intl.formatMessage({ defaultMessage: "Save to" })}
        placeholder={intl.formatMessage({
          defaultMessage: "Choose a folder and file name",
        })}
        value={destination ?? ""}
        chooseLabel={<FormattedMessage defaultMessage="Choose" />}
        onChoose={() => void controller.chooseDestination()}
        disabled={busy || pickingDestination}
      />
      <SettingSection
        titleComponent="h3"
        title={<FormattedMessage defaultMessage="Include downloaded models" />}
        description={
          <FormattedMessage defaultMessage="Adds several gigabytes. Without them, mausVoice downloads what it needs after restoring." />
        }
        action={
          <Switch
            checked={includeModels}
            onChange={(event) =>
              controller.setIncludeModels(event.target.checked)
            }
            disabled={busy}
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
      <BackupDialogSection
        title={<FormattedMessage defaultMessage="What's included" />}
      >
        <BackupCoverageList
          items={[
            <FormattedMessage
              key="history"
              defaultMessage="History and recordings"
            />,
            <FormattedMessage
              key="preferences"
              defaultMessage="Preferences and writing styles"
            />,
            <FormattedMessage key="dictionary" defaultMessage="Dictionary" />,
            <FormattedMessage
              key="credentials"
              defaultMessage="Stored API keys"
            />,
            ...(includeModels
              ? [
                  <FormattedMessage
                    key="models"
                    defaultMessage="Downloaded models"
                  />,
                ]
              : []),
          ]}
        />
      </BackupDialogSection>
    </>
  );
};

const CreateBackupPasswordStep = ({
  controller,
  headingRef,
}: {
  controller: CreateBackupController;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) => {
  const intl = useIntl();
  const { destination, includeModels, password, confirmation, busy } =
    controller;
  const showMismatch = confirmation.length > 0 && password !== confirmation;
  return (
    <>
      <BackupFlowHeader
        title={<FormattedMessage defaultMessage="Protect the file" />}
        description={
          <FormattedMessage defaultMessage="This password is the only way to open the backup. Store it somewhere safe." />
        }
        headingRef={headingRef}
      />
      <Stack spacing={1.5}>
        <BackupPasswordField
          value={password}
          onChange={controller.setPassword}
          disabled={busy}
          autoComplete="new-password"
          helperText={intl.formatMessage(
            { defaultMessage: "At least {count} characters." },
            { count: BACKUP_MIN_PASSWORD_LENGTH },
          )}
        />
        <BackupPasswordField
          value={confirmation}
          onChange={controller.setConfirmation}
          disabled={busy}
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
          <FormattedMessage defaultMessage="mausVoice cannot recover this password. Without it, the backup cannot be opened." />
        </BackupInlineNote>
      </Stack>
      <BackupDialogSection
        title={<FormattedMessage defaultMessage="Saving to" />}
      >
        <Stack spacing={0.5}>
          <Typography
            variant="body2"
            sx={{ overflowWrap: "anywhere", fontWeight: 600 }}
          >
            {destination}
          </Typography>
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            {includeModels ? (
              <FormattedMessage defaultMessage="Downloaded models included." />
            ) : (
              <FormattedMessage defaultMessage="Downloaded models not included." />
            )}
          </Typography>
        </Stack>
      </BackupDialogSection>
    </>
  );
};

const CreateBackupOperationView = ({
  controller,
  headingRef,
}: {
  controller: CreateBackupController;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) => (
  <DialogContent dividers>
    <Stack spacing={3}>
      <BackupOperationStage
        title={<FormattedMessage defaultMessage="Saving your backup" />}
        description={
          <FormattedMessage defaultMessage="mausVoice is packing your data into one encrypted file. Keep the app open." />
        }
        state={controller.progress}
        headingRef={headingRef}
      />
      {controller.errorMessage ? (
        <BackupNotice tone="error">{controller.errorMessage}</BackupNotice>
      ) : null}
    </Stack>
  </DialogContent>
);

const CreateBackupBody = ({
  controller,
  headingRef,
  operationHeadingRef,
  resultHeadingRef,
}: {
  controller: CreateBackupController;
  headingRef: RefObject<HTMLHeadingElement | null>;
  operationHeadingRef: RefObject<HTMLHeadingElement | null>;
  resultHeadingRef: RefObject<HTMLHeadingElement | null>;
}) => {
  if (controller.result) {
    return (
      <DialogContent dividers>
        <CreateBackupResultView
          result={controller.result}
          headingRef={resultHeadingRef}
        />
      </DialogContent>
    );
  }

  if (controller.busy) {
    return (
      <CreateBackupOperationView
        controller={controller}
        headingRef={operationHeadingRef}
      />
    );
  }

  return (
    <DialogContent dividers>
      <Stack spacing={3} sx={{ pt: 0.5 }}>
        {controller.step === "destination" ? (
          <CreateBackupDestinationStep
            controller={controller}
            headingRef={headingRef}
          />
        ) : (
          <CreateBackupPasswordStep
            controller={controller}
            headingRef={headingRef}
          />
        )}
        {controller.cancelled ? (
          <BackupNotice tone="info">
            <FormattedMessage defaultMessage="Backup cancelled. No file was saved." />
          </BackupNotice>
        ) : null}
        {controller.errorMessage ? (
          <BackupNotice tone="error">{controller.errorMessage}</BackupNotice>
        ) : null}
      </Stack>
    </DialogContent>
  );
};

const CreateBackupActions = ({
  controller,
}: {
  controller: CreateBackupController;
}) => {
  const intl = useIntl();
  const hint = (() => {
    if (controller.result) return null;
    if (controller.busy) {
      return intl.formatMessage({
        defaultMessage: "No file is saved if you stop.",
      });
    }
    if (controller.step === "destination") {
      return controller.destination
        ? intl.formatMessage({
            defaultMessage: "Next, protect the file with a password.",
          })
        : intl.formatMessage({
            defaultMessage: "Choose where to save the file.",
          });
    }
    return null;
  })();

  return (
    <DialogActions sx={{ justifyContent: "space-between", gap: 2 }}>
      <BackupFooterHint>{hint}</BackupFooterHint>
      <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
        <CreateBackupActionButtons controller={controller} />
      </Stack>
    </DialogActions>
  );
};

const CreateBackupActionButtons = ({
  controller,
}: {
  controller: CreateBackupController;
}) => {
  if (controller.result) {
    return (
      <>
        <Button onClick={controller.reset}>
          <FormattedMessage defaultMessage="Create another" />
        </Button>
        <Button variant="contained" onClick={controller.close}>
          <FormattedMessage defaultMessage="Done" />
        </Button>
      </>
    );
  }
  if (controller.busy) {
    return (
      <Button onClick={() => void controller.cancel()}>
        <FormattedMessage defaultMessage="Stop backup" />
      </Button>
    );
  }
  if (controller.step === "destination") {
    return (
      <>
        <Button onClick={controller.close}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          variant="contained"
          onClick={controller.goToPassword}
          disabled={!controller.canContinue}
        >
          <FormattedMessage defaultMessage="Continue" />
        </Button>
      </>
    );
  }
  return (
    <>
      <Button onClick={controller.goToDestination}>
        <FormattedMessage defaultMessage="Back" />
      </Button>
      <Button
        variant="contained"
        onClick={() => void controller.create()}
        disabled={!controller.canCreate}
      >
        <FormattedMessage defaultMessage="Create backup" />
      </Button>
    </>
  );
};

/**
 * Create a portable archive. The native command owns the archive format and the
 * encryption; this dialog collects the three things it cannot decide alone:
 * where the file goes, whether large models travel with it, and the password.
 */
export const CreateBackupDialog = () => {
  const intl = useIntl();
  const open = useAppStore((state) => state.settings.createBackupDialogOpen);
  const controller = useCreateBackupDialog(open);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const operationHeadingRef = useRef<HTMLHeadingElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!open) return;
    if (controller.result) resultHeadingRef.current?.focus();
    else if (controller.busy) operationHeadingRef.current?.focus();
    else headingRef.current?.focus();
  }, [open, controller.busy, controller.result, controller.step]);

  return (
    <BackupDialogShell
      open={open}
      onClose={controller.close}
      closeDisabled={controller.busy}
      title={<FormattedMessage defaultMessage="Create a backup" />}
      steps={
        controller.result || controller.busy
          ? undefined
          : {
              labels: [
                intl.formatMessage({ defaultMessage: "Where it goes" }),
                intl.formatMessage({ defaultMessage: "Protect it" }),
              ],
              active: controller.step === "destination" ? 0 : 1,
            }
      }
    >
      <CreateBackupBody
        controller={controller}
        headingRef={headingRef}
        operationHeadingRef={operationHeadingRef}
        resultHeadingRef={resultHeadingRef}
      />
      <CreateBackupActions controller={controller} />
    </BackupDialogShell>
  );
};
