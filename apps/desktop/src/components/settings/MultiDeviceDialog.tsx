import type { SelectChangeEvent } from "@mui/material";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import type {
  PairedRemoteDevice,
  RemoteDevicePlatform,
  RemoteDeviceRole,
  RemoteReceiverStatus,
} from "@maus-inc/types";
import {
  ChangeEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import { showErrorSnackbar, showSnackbar } from "../../actions/app.actions";
import { sendRemoteTestOutput } from "../../actions/remote-output.actions";
import {
  buildRemotePairingInvite,
  pairWithRemoteInvite,
} from "../../actions/remote-pairing.actions";
import {
  deletePairedRemoteDevice,
  upsertPairedRemoteDevice,
} from "../../actions/paired-remote-device.actions";
import {
  startRemoteReceiver,
  refreshRemoteReceiverStatus,
  stopRemoteReceiver,
} from "../../actions/remote-receiver.actions";
import {
  setRemoteOutputEnabled,
  setRemoteReceiverAutoStart,
  setRemoteReceiverPort,
  setRemoteTargetDeviceId,
} from "../../actions/user.actions";
import {
  getRemoteReceiverStatus,
  listPairedRemoteDevices,
} from "../../utils/device.utils";
import { produceAppState, useAppStore } from "../../store";
import { logOnRejection } from "../../utils/promise.utils";
import { isLocalDataClearRequested } from "../../utils/local-data-write-gate";
import { getMyUserPreferences } from "../../utils/user.utils";
import { SettingSection } from "../common/SettingSection";
import { withSelectListboxLabel } from "../common/chromeMenu";
import { revealFeedback } from "./reveal-feedback";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";

const ReceiverStatusDetails = ({
  receiverStatus,
}: {
  receiverStatus: RemoteReceiverStatus;
}) => {
  const lastDeliveryTimeLabel = receiverStatus.lastDeliveryAt
    ? new Date(receiverStatus.lastDeliveryAt).toLocaleString()
    : null;
  const lastTargetLooksLikeMausVoice =
    receiverStatus.lastTargetClassName === "Tauri Window";
  const lastTargetMissingEditableField =
    receiverStatus.lastTargetEditable === false &&
    receiverStatus.lastDeliveryStatus === "failed";

  return (
    <Stack spacing={0.5} sx={{ mt: -1 }}>
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
        }}
      >
        <FormattedMessage
          defaultMessage="Device ID: {deviceId}"
          values={{ deviceId: receiverStatus.deviceId }}
        />
      </Typography>
      {receiverStatus.enabled && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
          }}
        >
          <FormattedMessage
            defaultMessage="Connect address: {address}:{port}"
            values={{
              address: receiverStatus.listenAddress ?? "127.0.0.1",
              port: receiverStatus.port ?? "unknown",
            }}
          />
        </Typography>
      )}
      {receiverStatus.lastSenderDeviceId && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
          }}
        >
          <FormattedMessage
            defaultMessage="Last sender: {senderId}"
            values={{ senderId: receiverStatus.lastSenderDeviceId }}
          />
        </Typography>
      )}
      {receiverStatus.lastDeliveryStatus && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
          }}
        >
          {lastDeliveryTimeLabel ? (
            <FormattedMessage
              defaultMessage="Last delivery: {status} at {timestamp}"
              values={{
                status: receiverStatus.lastDeliveryStatus,
                timestamp: lastDeliveryTimeLabel,
              }}
            />
          ) : (
            <FormattedMessage
              defaultMessage="Last delivery: {status}"
              values={{ status: receiverStatus.lastDeliveryStatus }}
            />
          )}
        </Typography>
      )}
      {receiverStatus.lastError && (
        <Typography
          variant="caption"
          sx={{
            color: "error.main",
            wordBreak: "break-word",
          }}
        >
          <FormattedMessage
            defaultMessage="Last error: {message}"
            values={{ message: receiverStatus.lastError }}
          />
        </Typography>
      )}
      {(receiverStatus.lastTargetClassName ||
        receiverStatus.lastTargetTitle) && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            wordBreak: "break-word",
          }}
        >
          <FormattedMessage
            defaultMessage="Last target: {className}{title}"
            values={{
              className: receiverStatus.lastTargetClassName ?? "unknown class",
              title: receiverStatus.lastTargetTitle
                ? ` (${receiverStatus.lastTargetTitle})`
                : "",
            }}
          />
        </Typography>
      )}
      {lastTargetLooksLikeMausVoice && (
        <Typography
          variant="caption"
          sx={{
            color: "warning.main",
            wordBreak: "break-word",
          }}
        >
          <FormattedMessage defaultMessage="The last delivery targeted the mausVoice window itself. Focus the destination app on the receiver machine before sending text." />
        </Typography>
      )}
      {lastTargetMissingEditableField && (
        <Typography
          variant="caption"
          sx={{
            color: "warning.main",
            wordBreak: "break-word",
          }}
        >
          <FormattedMessage defaultMessage="The last target window was active, but no editable text field was focused. Click back into the destination text field on the receiver machine before sending text." />
        </Typography>
      )}
    </Stack>
  );
};

const RemoteTargetDetails = ({
  selectedRemoteTarget,
}: {
  selectedRemoteTarget: PairedRemoteDevice;
}) => {
  return (
    <Stack spacing={0.5} sx={{ mt: -1 }}>
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
          overflowWrap: "anywhere",
        }}
      >
        <FormattedMessage
          defaultMessage="Active receiver: {name}"
          values={{ name: selectedRemoteTarget.name }}
        />
      </Typography>
      {selectedRemoteTarget.lastKnownAddress && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            wordBreak: "break-word",
          }}
        >
          <FormattedMessage
            defaultMessage="Receiver address: {address}"
            values={{ address: selectedRemoteTarget.lastKnownAddress }}
          />
        </Typography>
      )}
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
          overflowWrap: "anywhere",
        }}
      >
        <FormattedMessage
          defaultMessage="Receiver device ID: {deviceId}"
          values={{ deviceId: selectedRemoteTarget.id }}
        />
      </Typography>
    </Stack>
  );
};

const pairFeedbackFocusSx = {
  "&:focus-visible": {
    outline: `${FOCUS_OUTLINE_WIDTH} solid`,
    outlineColor: "text.primary",
    outlineOffset: "-2px",
  },
} as const;

const PairDeviceFeedback = ({
  validationError,
  saveError,
  role,
  errorRef,
}: {
  validationError: boolean;
  saveError: boolean;
  role: RemoteDeviceRole;
  errorRef: RefObject<HTMLDivElement | null>;
}) => {
  if (saveError) {
    return (
      <Alert
        ref={errorRef}
        severity="error"
        tabIndex={0}
        sx={pairFeedbackFocusSx}
      >
        <FormattedMessage defaultMessage="Could not finish saving. Check your trusted devices before trying again." />
      </Alert>
    );
  }
  if (!validationError) return null;
  return (
    <Alert ref={errorRef} severity="error">
      {role === "receiver" ? (
        <FormattedMessage defaultMessage="Name, device ID, receiver address, and shared secret are required." />
      ) : (
        <FormattedMessage defaultMessage="Name, device ID, and shared secret are required." />
      )}
    </Alert>
  );
};

const usePairFeedbackReveal = (
  validationError: boolean,
  saveError: boolean,
) => {
  const errorRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (saveError) revealFeedback(contentRef.current, errorRef.current);
  }, [saveError]);
  useEffect(() => {
    if (validationError)
      errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [validationError]);
  return { errorRef, contentRef };
};

const PairDeviceDialog = ({
  open,
  editingDeviceId,
  form,
  addressLabel,
  addressHelperText,
  validationError,
  saveError,
  saving,
  onChange,
  onSave,
  onClose,
}: {
  open: boolean;
  editingDeviceId: string | null;
  form: PairForm;
  addressLabel: string;
  addressHelperText: string;
  validationError: boolean;
  saveError: boolean;
  saving: boolean;
  onChange: (patch: Partial<PairForm>) => void;
  onSave: () => void;
  onClose: () => void;
}) => {
  const intl = useIntl();
  const { contentRef, errorRef } = usePairFeedbackReveal(
    validationError,
    saveError,
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{ paper: { "aria-busy": saving || undefined } }}
    >
      <DialogTitle>
        {editingDeviceId ? (
          <FormattedMessage defaultMessage="Edit trusted device" />
        ) : (
          <FormattedMessage defaultMessage="Add trusted device" />
        )}
      </DialogTitle>
      <DialogContent ref={contentRef} dividers>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <TextField
            label={intl.formatMessage({ defaultMessage: "Device name" })}
            value={form.name}
            onChange={(event) => onChange({ name: event.target.value })}
            fullWidth
            disabled={saving}
          />
          <TextField
            label={intl.formatMessage({ defaultMessage: "Device ID" })}
            value={form.deviceId}
            onChange={(event) => onChange({ deviceId: event.target.value })}
            fullWidth
            disabled={saving}
          />
          <Select<RemoteDeviceRole>
            size="small"
            value={form.role}
            aria-label={intl.formatMessage({ defaultMessage: "Device role" })}
            MenuProps={withSelectListboxLabel(
              {},
              intl.formatMessage({ defaultMessage: "Device role" }),
            )}
            onChange={(event) =>
              onChange({ role: event.target.value as RemoteDeviceRole })
            }
            fullWidth
            disabled={saving}
          >
            <MenuItem value="receiver">
              {intl.formatMessage({ defaultMessage: "Receiver device" })}
            </MenuItem>
            <MenuItem value="sender">
              {intl.formatMessage({ defaultMessage: "Sender device" })}
            </MenuItem>
          </Select>
          <Select<RemoteDevicePlatform>
            size="small"
            value={form.platform}
            aria-label={intl.formatMessage({
              defaultMessage: "Device platform",
            })}
            MenuProps={withSelectListboxLabel(
              {},
              intl.formatMessage({
                defaultMessage: "Device platform",
              }),
            )}
            onChange={(event) =>
              onChange({
                platform: event.target.value as RemoteDevicePlatform,
              })
            }
            fullWidth
            disabled={saving}
          >
            <MenuItem value="windows">
              {intl.formatMessage({ defaultMessage: "Windows" })}
            </MenuItem>
            <MenuItem value="macos">
              {intl.formatMessage({ defaultMessage: "macOS" })}
            </MenuItem>
          </Select>
          <TextField
            label={addressLabel}
            helperText={addressHelperText}
            value={form.address}
            onChange={(event) => onChange({ address: event.target.value })}
            fullWidth
            disabled={saving}
          />
          <TextField
            label={intl.formatMessage({ defaultMessage: "Shared secret" })}
            helperText={intl.formatMessage({
              defaultMessage:
                "Use the same secret on both the sender and receiver device records.",
            })}
            value={form.secret}
            onChange={(event) => onChange({ secret: event.target.value })}
            fullWidth
            disabled={saving}
          />
          <PairDeviceFeedback
            validationError={validationError}
            saveError={saveError}
            role={form.role}
            errorRef={errorRef}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          variant="contained"
          onClick={onSave}
          aria-disabled={saving || undefined}
        >
          {saving ? (
            <FormattedMessage defaultMessage="Saving..." />
          ) : (
            <FormattedMessage defaultMessage="Save" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const ImportInviteDialog = ({
  open,
  inviteCodeDraft,
  pairingBusy,
  pairingError,
  onChangeInviteCode,
  onImport,
  onClose,
}: {
  open: boolean;
  inviteCodeDraft: string;
  pairingBusy: boolean;
  pairingError: boolean;
  onChangeInviteCode: (value: string) => void;
  onImport: () => void;
  onClose: () => void;
}) => {
  const intl = useIntl();
  const contentRef = useRef<HTMLDivElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (pairingError) revealFeedback(contentRef.current, feedbackRef.current);
  }, [pairingError]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      slotProps={{ paper: { "aria-busy": pairingBusy || undefined } }}
    >
      <DialogTitle>
        <FormattedMessage defaultMessage="Import pairing invite" />
      </DialogTitle>
      <DialogContent ref={contentRef} dividers>
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Paste the invite copied from the receiver machine. mausVoice will trust both devices automatically." />
          </Typography>
          <TextField
            label={intl.formatMessage({ defaultMessage: "Pairing invite" })}
            value={inviteCodeDraft}
            onChange={(event) => onChangeInviteCode(event.target.value)}
            multiline
            minRows={3}
            maxRows={8}
            fullWidth
            disabled={pairingBusy}
          />
          {pairingError && (
            <Alert
              ref={feedbackRef}
              severity="error"
              tabIndex={0}
              sx={pairFeedbackFocusSx}
            >
              <FormattedMessage defaultMessage="Pairing did not finish. Check trusted devices, the invite and receiver before retrying." />
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={pairingBusy}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          variant="contained"
          onClick={onImport}
          disabled={!inviteCodeDraft.trim()}
          aria-disabled={pairingBusy || undefined}
        >
          {pairingBusy ? (
            <FormattedMessage defaultMessage="Saving..." />
          ) : (
            <FormattedMessage defaultMessage="Pair" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const useRemoteReceiverPolling = (open: boolean) => {
  useEffect(() => {
    if (!open) {
      return;
    }

    void refreshRemoteReceiverStatus().catch(() => undefined);
    const intervalId = window.setInterval(() => {
      void refreshRemoteReceiverStatus().catch(() => undefined);
    }, 2000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [open]);
};

type ReceiverSettings = {
  receiverBusy: boolean;
  receiverPortDraft: string;
  hasPendingReceiverPortChange: boolean;
  receiverSummary: string;
  handleToggleReceiver: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleRemoteReceiverPortChange: (
    event: ChangeEvent<HTMLInputElement>,
  ) => void;
  handleApplyRemoteReceiverPort: () => Promise<void>;
  handleRemoteReceiverAutoStartChange: (
    event: ChangeEvent<HTMLInputElement>,
  ) => void;
  handleCopyInvite: () => Promise<void>;
};

const restoreReceiverSettings = async (
  previousPreference: number | null,
  previousPort: number | null,
  restartAttempted: boolean,
): Promise<boolean> => {
  let preferenceRestored = false;
  try {
    await setRemoteReceiverPort(previousPreference);
    preferenceRestored = true;
  } catch {
    // Attempt to restore the listener even if persisting the old port failed.
  }
  if (isLocalDataClearRequested()) return false;
  if (!restartAttempted) return preferenceRestored;
  try {
    const status = await startRemoteReceiver(previousPort);
    return (
      preferenceRestored &&
      status.enabled &&
      (previousPort == null || status.port === previousPort)
    );
  } catch {
    return false;
  }
};

/**
 * The receiver command codes the person can act on, mapped to their language.
 * Anything else passes through, because replacing an unexpected failure with a
 * vague sentence hides the cause the person needs to report.
 */
const RECEIVER_STOPPED_CODE = "receiver_stopped_while_starting";

const describeReceiverFailure = (error: unknown, intl: IntlShape): string => {
  const text = String(error);
  if (text.includes(RECEIVER_STOPPED_CODE)) {
    return intl.formatMessage({
      defaultMessage: "The receiver stopped while starting. Turn it on again.",
    });
  }
  return text;
};

const reportReceiverPortFailure = async (
  error: unknown,
  restartAttempted: boolean,
  previousPreference: number | null,
  previousPort: number | null,
  intl: IntlShape,
): Promise<void> => {
  if (isLocalDataClearRequested()) {
    showErrorSnackbar(describeReceiverFailure(error, intl));
    return;
  }
  const restored = await restoreReceiverSettings(
    previousPreference,
    previousPort,
    restartAttempted,
  );
  showErrorSnackbar(
    restored
      ? intl.formatMessage({
          defaultMessage:
            "Could not change the receiver port. Previous settings were restored.",
        })
      : intl.formatMessage({
          defaultMessage:
            "Could not restore the receiver or its saved port. Check its settings and try again.",
        }),
  );
};

const useReceiverSettings = ({
  open,
  receiverStatus,
  remoteReceiverPort,
}: {
  open: boolean;
  receiverStatus: RemoteReceiverStatus | null;
  remoteReceiverPort: number | null;
}): ReceiverSettings => {
  const intl = useIntl();
  const [receiverBusy, setReceiverBusy] = useState(false);
  const receiverBusyRef = useRef(false);
  const [receiverPortDraft, setReceiverPortDraft] = useState("");

  useEffect(() => {
    setReceiverPortDraft(
      remoteReceiverPort == null ? "" : String(remoteReceiverPort),
    );
  }, [remoteReceiverPort, open]);

  const handleToggleReceiver = async (event: ChangeEvent<HTMLInputElement>) => {
    if (receiverBusyRef.current) {
      return;
    }

    receiverBusyRef.current = true;
    setReceiverBusy(true);
    try {
      if (event.target.checked) {
        await startRemoteReceiver(remoteReceiverPort);
      } else {
        await stopRemoteReceiver();
      }
    } catch (error) {
      showErrorSnackbar(describeReceiverFailure(error, intl));
    } finally {
      receiverBusyRef.current = false;
      setReceiverBusy(false);
    }
  };

  const handleRemoteReceiverPortChange = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    setReceiverPortDraft(event.target.value);
  };

  const handleApplyRemoteReceiverPort = async () => {
    const raw = receiverPortDraft.trim();
    const nextValue = raw === "" ? null : Number(raw);
    if (
      raw !== "" &&
      (nextValue == null ||
        !Number.isInteger(nextValue) ||
        nextValue <= 0 ||
        nextValue > 65535)
    ) {
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Receiver port must be between 1 and 65535.",
        }),
      );
      return;
    }
    if (nextValue === (remoteReceiverPort ?? null)) {
      showSnackbar("Receiver port is already up to date.");
      return;
    }
    if (receiverBusyRef.current) {
      return;
    }

    receiverBusyRef.current = true;
    setReceiverBusy(true);
    let restartAttempted = false;
    try {
      await setRemoteReceiverPort(nextValue);
      setReceiverPortDraft(nextValue == null ? "" : String(nextValue));
      if (receiverStatus?.enabled) {
        restartAttempted = true;
        await stopRemoteReceiver();
        await startRemoteReceiver(nextValue);
        showSnackbar("Receiver port updated and receiver restarted.", {
          mode: "success",
        });
      } else {
        showSnackbar("Receiver port saved.", { mode: "success" });
      }
    } catch (error) {
      await reportReceiverPortFailure(
        error,
        restartAttempted,
        remoteReceiverPort,
        receiverStatus?.port ?? remoteReceiverPort,
        intl,
      );
      setReceiverPortDraft(raw);
    } finally {
      receiverBusyRef.current = false;
      setReceiverBusy(false);
    }
  };

  const handleRemoteReceiverAutoStartChange = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    logOnRejection(
      setRemoteReceiverAutoStart(event.target.checked),
      "multi-device settings: setRemoteReceiverAutoStart",
    );
  };

  const handleCopyInvite = async () => {
    if (!receiverStatus) {
      return;
    }

    const invite = buildRemotePairingInvite(receiverStatus);
    if (!invite) {
      showErrorSnackbar(
        "Enable the multi-device receiver first so mausVoice can generate an invite.",
      );
      return;
    }

    try {
      await navigator.clipboard.writeText(invite);
      showSnackbar("Multi-device pairing invite copied.", { mode: "success" });
    } catch (error) {
      showErrorSnackbar(describeReceiverFailure(error, intl));
    }
  };

  const receiverSummary = receiverStatus?.enabled
    ? intl.formatMessage(
        {
          defaultMessage:
            "Listening on {address}:{port}. Invite code is ready.",
        },
        {
          address: receiverStatus.listenAddress ?? "0.0.0.0",
          port: receiverStatus.port ?? "unknown",
        },
      )
    : intl.formatMessage({
        defaultMessage:
          "Enable receiver mode so paired senders can deliver final transcript text locally.",
      });

  const hasPendingReceiverPortChange =
    receiverPortDraft.trim() !==
    (remoteReceiverPort == null ? "" : String(remoteReceiverPort));

  return {
    receiverBusy,
    receiverPortDraft,
    hasPendingReceiverPortChange,
    receiverSummary,
    handleToggleReceiver,
    handleRemoteReceiverPortChange,
    handleApplyRemoteReceiverPort,
    handleRemoteReceiverAutoStartChange,
    handleCopyInvite,
  };
};

type SenderSettings = {
  testBusy: boolean;
  remoteTargetSummary: string;
  selectedRemoteTarget: PairedRemoteDevice | null;
  receiverDevices: PairedRemoteDevice[];
  handleToggleRemoteOutput: (event: ChangeEvent<HTMLInputElement>) => void;
  handleRemoteTargetDeviceChange: (event: SelectChangeEvent<string>) => void;
  handleSendTest: () => Promise<void>;
};

const useSenderSettings = ({
  remoteTargetDeviceId,
  pairedDevices,
}: {
  remoteTargetDeviceId: string | null;
  pairedDevices: PairedRemoteDevice[];
}): SenderSettings => {
  const intl = useIntl();
  const [testBusy, setTestBusy] = useState(false);
  const testBusyRef = useRef(false);

  const handleToggleRemoteOutput = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const enabled = event.target.checked;
    if (enabled && !remoteTargetDeviceId) {
      const firstReceiver =
        pairedDevices.find((device) => device.role === "receiver") ?? null;
      if (!firstReceiver) {
        showErrorSnackbar(
          intl.formatMessage({ defaultMessage: "Pair a receiver first." }),
        );
        return;
      }
      // Sequencing matters here. Enabling the output and naming its target are
      // one decision, and doing them independently meant a rejected target
      // write still left the switch on, so dictation audio broadcast to nothing
      // with no indication that anything was wrong.
      //
      // The catch reports nothing: `setRemoteTargetDeviceId` goes through
      // `updateUserPreferences`, which already showed its own localized
      // "Failed to save paired receiver selection" toast before rethrowing.
      // Re-reporting here stacked a second toast on top of it, rendering
      // `String(error)` as a raw `Error: <message>`.
      try {
        await setRemoteTargetDeviceId(firstReceiver.id);
      } catch {
        return;
      }
    }
    logOnRejection(
      setRemoteOutputEnabled(enabled),
      "multi-device settings: setRemoteOutputEnabled",
    );
  };

  const handleRemoteTargetDeviceChange = (event: SelectChangeEvent<string>) => {
    const deviceId = event.target.value || null;
    logOnRejection(
      setRemoteTargetDeviceId(deviceId),
      "multi-device settings: setRemoteTargetDeviceId",
    );
  };

  const handleSendTest = async () => {
    if (!remoteTargetDeviceId) {
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Select a paired receiver first.",
        }),
      );
      return;
    }
    if (testBusyRef.current) {
      return;
    }

    testBusyRef.current = true;
    setTestBusy(true);
    try {
      await sendRemoteTestOutput(remoteTargetDeviceId);
    } catch (error) {
      showErrorSnackbar(describeReceiverFailure(error, intl));
    } finally {
      testBusyRef.current = false;
      setTestBusy(false);
    }
  };

  const remoteTargetSummary = pairedDevices.some(
    (device) => device.role === "receiver",
  )
    ? intl.formatMessage({
        defaultMessage:
          "Route finalized dictation to a paired desktop instead of inserting locally.",
      })
    : intl.formatMessage({
        defaultMessage:
          "No paired multi-device targets yet. Pair a receiver before enabling cross-device output.",
      });
  const receiverDevices = pairedDevices.filter(
    (device) => device.role === "receiver",
  );
  const selectedRemoteTarget =
    receiverDevices.find((device) => device.id === remoteTargetDeviceId) ??
    null;

  return {
    testBusy,
    remoteTargetSummary,
    selectedRemoteTarget,
    receiverDevices,
    handleToggleRemoteOutput,
    handleRemoteTargetDeviceChange,
    handleSendTest,
  };
};

type PairForm = {
  name: string;
  deviceId: string;
  address: string;
  secret: string;
  platform: RemoteDevicePlatform;
  role: RemoteDeviceRole;
};

const DEFAULT_PAIR_FORM: PairForm = {
  name: "",
  deviceId: "",
  address: "",
  secret: "",
  platform: "windows",
  role: "receiver",
};

const normalizePairForm = (form: PairForm) => {
  const name = form.name.trim();
  const deviceId = form.deviceId.trim();
  const address = form.address.trim();
  const secret = form.secret.trim();
  const requiresAddress = form.role === "receiver";
  if (!name || !deviceId || !secret || (requiresAddress && !address)) {
    return null;
  }
  return { name, deviceId, address, secret, requiresAddress };
};

type PairDialogState = {
  pairDialogOpen: boolean;
  editingDeviceId: string | null;
  form: PairForm;
  addressLabel: string;
  addressHelperText: string;
  validationError: boolean;
  saveError: boolean;
  saving: boolean;
  openPairDialog: (device?: PairedRemoteDevice) => void;
  closePairDialog: () => void;
  handleSaveManualPair: () => Promise<void>;
  updatePairForm: (patch: Partial<PairForm>) => void;
};

const usePairDialogState = (
  pairedDevices: PairedRemoteDevice[],
  remoteTargetDeviceId: string | null,
  remoteOutputEnabled: boolean,
): PairDialogState => {
  const intl = useIntl();
  const [pairDialogOpen, setPairDialogOpen] = useState(false);
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [form, setForm] = useState<PairForm>(DEFAULT_PAIR_FORM);
  const [validationError, setValidationError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const updatePairForm = (patch: Partial<PairForm>) => {
    setSaveError(false);
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const openPairDialog = (device?: PairedRemoteDevice) => {
    setValidationError(false);
    setSaveError(false);
    setEditingDeviceId(device?.id ?? null);
    setForm(
      device
        ? {
            name: device.name,
            deviceId: device.id,
            address: device.lastKnownAddress ?? "",
            secret: device.sharedSecret,
            platform: device.platform,
            role: device.role,
          }
        : DEFAULT_PAIR_FORM,
    );
    setPairDialogOpen(true);
  };

  const resetPairDialog = () => {
    setValidationError(false);
    setSaveError(false);
    setPairDialogOpen(false);
    setEditingDeviceId(null);
    setForm(DEFAULT_PAIR_FORM);
  };

  const closePairDialog = () => {
    if (!savingRef.current) resetPairDialog();
  };

  const handleSaveManualPair = async () => {
    if (savingRef.current) return;
    const normalized = normalizePairForm(form);
    setSaveError(false);
    if (!normalized) {
      setValidationError(true);
      return;
    }
    const { name, deviceId, address, secret, requiresAddress } = normalized;

    setValidationError(false);
    savingRef.current = true;
    setSaving(true);
    try {
      const existing = pairedDevices.find(
        (device) => device.id === (editingDeviceId ?? deviceId),
      );
      // Write the new pairing before retiring the old id, not after. Deleting
      // first meant a save that failed left the device unpaired with nothing to
      // recover: the secret it needed lived only in the row that had just been
      // removed. In this order the worst a failure can leave behind is a stale
      // extra pairing, which the list can show and the user can delete.
      await upsertPairedRemoteDevice({
        id: deviceId,
        name,
        platform: form.platform,
        role: form.role,
        sharedSecret: secret,
        pairedAt: existing?.pairedAt ?? new Date().toISOString(),
        lastSeenAt: existing?.lastSeenAt ?? null,
        lastKnownAddress: requiresAddress ? address : null,
        trusted: existing?.trusted ?? true,
      });
      if (editingDeviceId && editingDeviceId !== deviceId) {
        // Renaming a receiver is an upsert plus a delete of the old id, and the delete
        // is not neutral: `deletePairedRemoteDevice` clears `remoteTargetDeviceId` when
        // it matches, and setting the target to null also flips `remoteOutputEnabled`
        // false (user.actions.ts). So correcting the id of the receiver you are actually
        // sending to silently turned remote output off -- and the row was still listed,
        // so nothing looked broken.
        //
        // The re-point has to come AFTER the delete, and the reason is narrower than
        // "the delete would clear it again": `deletePairedRemoteDevice` reads the stored
        // target synchronously on its first line, while `setRemoteTargetDeviceId` writes
        // the store only after its own preference round trip. Set first, the delete would
        // still read the old id and clear it -- because our write had not landed yet. The
        // upsert above has already created the new row, so there is nothing to wait for.
        //
        // Reading the target from the caller rather than off the store keeps this handler
        // consistent with the rest of the file, which selects it once via `useAppStore`
        // and passes it down.
        const wasTheTarget = remoteTargetDeviceId === editingDeviceId;
        const wasOutputEnabled = remoteOutputEnabled;
        await deletePairedRemoteDevice(editingDeviceId);
        if (wasTheTarget) {
          await setRemoteTargetDeviceId(deviceId);
          // `setRemoteTargetDeviceId` is not a pure setter -- it also writes
          // `remoteOutputEnabled = Boolean(deviceId)`, which turns the output back on
          // (user.actions.ts:842-843). So without this the rename would trade one silent
          // surprise for the other: the user turns the switch off, corrects a typo in the
          // receiver's id, and dictation starts broadcasting to that device again with no
          // switch visibly moved. "Target selected, output off" is a normal state to be in
          // -- turning the output off calls `setRemoteOutputEnabled(false)`, which leaves
          // the target set (`:632`).
          //
          // The two are independent user decisions, so the rename moves the pointer and
          // restores the switch rather than letting the pointer write imply it.
          if (!wasOutputEnabled) {
            await setRemoteOutputEnabled(false);
          }
        }
      }
      resetPairDialog();
    } catch {
      setSaveError(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const addressLabel =
    form.role === "sender"
      ? intl.formatMessage({ defaultMessage: "Sender address (optional)" })
      : intl.formatMessage({ defaultMessage: "Receiver address" });

  const addressHelperText =
    form.role === "sender"
      ? intl.formatMessage({
          defaultMessage:
            "Optional for now. Only receiver targets need an address for delivery.",
        })
      : intl.formatMessage({
          defaultMessage: "Example: 192.168.1.25:43123",
        });

  return {
    pairDialogOpen,
    editingDeviceId,
    form,
    addressLabel,
    addressHelperText,
    validationError,
    saveError,
    saving,
    openPairDialog,
    closePairDialog,
    handleSaveManualPair,
    updatePairForm,
  };
};

type ImportInviteState = {
  importDialogOpen: boolean;
  inviteCodeDraft: string;
  pairingBusy: boolean;
  pairingError: boolean;
  setImportDialogOpen: (open: boolean) => void;
  setInviteCodeDraft: (value: string) => void;
  handleImportInvite: () => Promise<void>;
  closeImportDialog: () => void;
};

const useImportInviteState = (): ImportInviteState => {
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [inviteCodeDraft, setInviteCodeDraft] = useState("");
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState(false);
  const pairingBusyRef = useRef(false);

  const handleImportInvite = async () => {
    if (pairingBusyRef.current) {
      return;
    }

    pairingBusyRef.current = true;
    setPairingBusy(true);
    setPairingError(false);
    try {
      const device = await pairWithRemoteInvite(inviteCodeDraft);
      showSnackbar(`Paired with ${device.name}.`, { mode: "success" });
      setImportDialogOpen(false);
      setInviteCodeDraft("");
    } catch {
      setPairingError(true);
    } finally {
      pairingBusyRef.current = false;
      setPairingBusy(false);
    }
  };

  const closeImportDialog = () => {
    if (!pairingBusyRef.current) {
      setImportDialogOpen(false);
      setInviteCodeDraft("");
      setPairingError(false);
    }
  };

  return {
    importDialogOpen,
    inviteCodeDraft,
    pairingBusy,
    pairingError,
    setImportDialogOpen,
    setInviteCodeDraft: (value) => {
      setPairingError(false);
      setInviteCodeDraft(value);
    },
    handleImportInvite,
    closeImportDialog,
  };
};

const ReceiverSettingsSection = ({
  receiverStatus,
  receiverBusy,
  receiverPortDraft,
  hasPendingReceiverPortChange,
  remoteReceiverAutoStart,
  receiverSummary,
  onToggleReceiver,
  onPortChange,
  onApplyPort,
  onAutoStartChange,
  onCopyInvite,
  onImportInvite,
}: {
  receiverStatus: RemoteReceiverStatus | null;
  receiverBusy: boolean;
  receiverPortDraft: string;
  hasPendingReceiverPortChange: boolean;
  remoteReceiverAutoStart: boolean;
  receiverSummary: string;
  onToggleReceiver: (event: ChangeEvent<HTMLInputElement>) => void;
  onPortChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onApplyPort: () => void;
  onAutoStartChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onCopyInvite: () => void;
  onImportInvite: () => void;
}) => {
  const intl = useIntl();

  return (
    <>
      <SettingSection
        title={
          <FormattedMessage defaultMessage="Receive transcript from another device" />
        }
        description={receiverSummary}
        action={
          <Switch
            edge="end"
            checked={receiverStatus?.enabled ?? false}
            slotProps={{
              input: {
                "aria-label": intl.formatMessage({
                  defaultMessage: "Receive transcript from another device",
                }),
              },
            }}
            disabled={receiverBusy}
            onChange={onToggleReceiver}
          />
        }
      />

      {/* Outside the receiver-enabled gate on purpose. A sender imports an
          invite from the machine that *does* receive, and gating these on this
          machine's own receiver meant a sender could never reach the button.
          Copying does need the local receiver running, so that one button
          carries the condition itself. */}
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
        }}
      >
        <FormattedMessage defaultMessage="Use Copy invite on the receiver machine, then Import invite on the sender machine. Manual trusted-device entry still works as a fallback." />
      </Typography>
      <Stack direction="row" spacing={1} sx={{ pt: 0.5 }}>
        <Button
          size="small"
          variant="outlined"
          onClick={onCopyInvite}
          disabled={!(receiverStatus?.enabled ?? false)}
        >
          <FormattedMessage defaultMessage="Copy invite" />
        </Button>
        <Button size="small" variant="outlined" onClick={onImportInvite}>
          <FormattedMessage defaultMessage="Import invite" />
        </Button>
      </Stack>

      <SettingSection
        title={
          <FormattedMessage defaultMessage="Start receiver automatically" />
        }
        description={
          <FormattedMessage defaultMessage="When enabled, mausVoice will start the multi-device receiver automatically on launch using the saved receiver port." />
        }
        action={
          <Switch
            edge="end"
            checked={remoteReceiverAutoStart}
            slotProps={{
              input: {
                "aria-label": intl.formatMessage({
                  defaultMessage: "Start receiver automatically",
                }),
              },
            }}
            onChange={onAutoStartChange}
          />
        }
      />

      {(receiverStatus?.enabled ?? false) && (
        <>
          <SettingSection
            title={<FormattedMessage defaultMessage="Receiver port" />}
            description={
              <FormattedMessage defaultMessage="Leave blank to auto-assign a port, or set a fixed port and apply it immediately. If the receiver is running, mausVoice will restart it for you." />
            }
            action={
              <Stack
                direction="row"
                spacing={1}
                sx={{
                  alignItems: "center",
                }}
              >
                <TextField
                  size="small"
                  value={receiverPortDraft}
                  onChange={onPortChange}
                  placeholder={intl.formatMessage({
                    defaultMessage: "Auto",
                  })}
                  sx={{ width: 120 }}
                />
                <Button
                  size="small"
                  variant="outlined"
                  onClick={onApplyPort}
                  disabled={!hasPendingReceiverPortChange || receiverBusy}
                >
                  <FormattedMessage defaultMessage="Apply" />
                </Button>
              </Stack>
            }
          />

          {receiverStatus && (
            <ReceiverStatusDetails receiverStatus={receiverStatus} />
          )}
        </>
      )}
    </>
  );
};

const SenderSettingsSection = ({
  remoteOutputEnabled,
  remoteTargetSummary,
  receiverDevices,
  remoteTargetDeviceId,
  selectedRemoteTarget,
  testBusy,
  onToggleOutput,
  onTargetChange,
  onSendTest,
}: {
  remoteOutputEnabled: boolean;
  remoteTargetSummary: string;
  receiverDevices: PairedRemoteDevice[];
  remoteTargetDeviceId: string | null;
  selectedRemoteTarget: PairedRemoteDevice | null;
  testBusy: boolean;
  onToggleOutput: (event: ChangeEvent<HTMLInputElement>) => void;
  onTargetChange: (event: SelectChangeEvent<string>) => void;
  onSendTest: () => void;
}) => {
  const intl = useIntl();

  return (
    <>
      <SettingSection
        title={
          <FormattedMessage defaultMessage="Send transcript to another device" />
        }
        description={remoteTargetSummary}
        action={
          <Switch
            edge="end"
            checked={remoteOutputEnabled}
            slotProps={{
              input: {
                "aria-label": intl.formatMessage({
                  defaultMessage: "Send transcript to another device",
                }),
              },
            }}
            onChange={onToggleOutput}
          />
        }
      />

      {remoteOutputEnabled && (
        <>
          <SettingSection
            title={<FormattedMessage defaultMessage="Active receiver" />}
            stackOnSmallScreens
            description={
              <FormattedMessage defaultMessage="Choose which paired desktop should receive finalized dictation when sender mode is enabled." />
            }
            action={
              <Select<string>
                size="small"
                aria-label={intl.formatMessage({
                  defaultMessage: "Active receiver",
                })}
                MenuProps={withSelectListboxLabel(
                  {},
                  intl.formatMessage({
                    defaultMessage: "Active receiver",
                  }),
                )}
                value={remoteTargetDeviceId ?? ""}
                onChange={onTargetChange}
                sx={{ width: { xs: "100%", sm: 180 } }}
              >
                <MenuItem value="" disabled>
                  {intl.formatMessage({
                    defaultMessage: "Select a paired receiver",
                  })}
                </MenuItem>
                {receiverDevices.map((device) => (
                  <MenuItem key={device.id} value={device.id}>
                    <Typography noWrap sx={{ minWidth: 0 }}>
                      {device.name}
                    </Typography>
                  </MenuItem>
                ))}
              </Select>
            }
          />

          {selectedRemoteTarget && (
            <RemoteTargetDetails selectedRemoteTarget={selectedRemoteTarget} />
          )}

          <SettingSection
            title={<FormattedMessage defaultMessage="Transport test" />}
            description={
              <FormattedMessage defaultMessage="Send a fixed test message to the active receiver to verify transport without using dictation." />
            }
            action={
              <Button
                size="small"
                variant="outlined"
                onClick={onSendTest}
                disabled={!remoteTargetDeviceId || testBusy}
              >
                <FormattedMessage defaultMessage="Send test" />
              </Button>
            }
          />
        </>
      )}
    </>
  );
};

const TrustedDevicesSection = ({
  pairedDevices,
  onAddDevice,
  onEditDevice,
}: {
  pairedDevices: PairedRemoteDevice[];
  onAddDevice: () => void;
  onEditDevice: (device: PairedRemoteDevice) => void;
}) => {
  return (
    <>
      <SettingSection
        title={<FormattedMessage defaultMessage="Trusted devices" />}
        description={
          <FormattedMessage defaultMessage="Add a trusted device manually while invite pairing is available as the preferred path. Sender machines add receivers; receiver machines add senders." />
        }
        action={
          <Button size="small" variant="outlined" onClick={onAddDevice}>
            <FormattedMessage defaultMessage="Add device" />
          </Button>
        }
      />

      {pairedDevices.length > 0 && (
        <Stack spacing={1} sx={{ mt: -1 }}>
          {pairedDevices.map((device) => (
            <PairedDeviceRow
              key={device.id}
              device={device}
              onEdit={() => onEditDevice(device)}
            />
          ))}
        </Stack>
      )}
    </>
  );
};

export const MultiDeviceDialog = () => {
  const [
    open,
    remoteOutputEnabled,
    remoteTargetDeviceId,
    remoteReceiverPort,
    remoteReceiverAutoStart,
    pairedDevices,
    receiverStatus,
  ] = useAppStore((state) => {
    const prefs = getMyUserPreferences(state);
    return [
      state.settings.multiDeviceDialogOpen,
      prefs?.remoteOutputEnabled ?? false,
      prefs?.remoteTargetDeviceId ?? null,
      prefs?.remoteReceiverPort ?? null,
      prefs?.remoteReceiverAutoStart ?? false,
      listPairedRemoteDevices(state),
      getRemoteReceiverStatus(state),
    ] as const;
  });

  useRemoteReceiverPolling(open);

  const receiver = useReceiverSettings({
    open,
    receiverStatus,
    remoteReceiverPort,
  });
  const sender = useSenderSettings({
    remoteTargetDeviceId,
    pairedDevices,
  });
  const pair = usePairDialogState(
    pairedDevices,
    remoteTargetDeviceId,
    remoteOutputEnabled,
  );
  const invite = useImportInviteState();

  const handleClose = () => {
    produceAppState((draft) => {
      draft.settings.multiDeviceDialogOpen = false;
    });
  };

  return (
    <>
      <Dialog open={open} onClose={handleClose}>
        <DialogTitle>
          <FormattedMessage defaultMessage="Multi-device" />
        </DialogTitle>
        <DialogContent dividers sx={{ minWidth: "min(360px, 100%)" }}>
          <Stack spacing={3}>
            <ReceiverSettingsSection
              receiverStatus={receiverStatus}
              receiverBusy={receiver.receiverBusy}
              receiverPortDraft={receiver.receiverPortDraft}
              hasPendingReceiverPortChange={
                receiver.hasPendingReceiverPortChange
              }
              remoteReceiverAutoStart={remoteReceiverAutoStart}
              receiverSummary={receiver.receiverSummary}
              onToggleReceiver={receiver.handleToggleReceiver}
              onPortChange={receiver.handleRemoteReceiverPortChange}
              onApplyPort={receiver.handleApplyRemoteReceiverPort}
              onAutoStartChange={receiver.handleRemoteReceiverAutoStartChange}
              onCopyInvite={receiver.handleCopyInvite}
              onImportInvite={() => invite.setImportDialogOpen(true)}
            />
            <SenderSettingsSection
              remoteOutputEnabled={remoteOutputEnabled}
              remoteTargetSummary={sender.remoteTargetSummary}
              receiverDevices={sender.receiverDevices}
              remoteTargetDeviceId={remoteTargetDeviceId}
              selectedRemoteTarget={sender.selectedRemoteTarget}
              testBusy={sender.testBusy}
              onToggleOutput={sender.handleToggleRemoteOutput}
              onTargetChange={sender.handleRemoteTargetDeviceChange}
              onSendTest={() => void sender.handleSendTest()}
            />
            <TrustedDevicesSection
              pairedDevices={pairedDevices}
              onAddDevice={() => pair.openPairDialog()}
              onEditDevice={pair.openPairDialog}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleClose}>
            <FormattedMessage defaultMessage="Close" />
          </Button>
        </DialogActions>
      </Dialog>

      <PairDeviceDialog
        open={pair.pairDialogOpen}
        editingDeviceId={pair.editingDeviceId}
        form={pair.form}
        addressLabel={pair.addressLabel}
        addressHelperText={pair.addressHelperText}
        validationError={pair.validationError}
        saveError={pair.saveError}
        saving={pair.saving}
        onChange={pair.updatePairForm}
        onSave={() => void pair.handleSaveManualPair()}
        onClose={pair.closePairDialog}
      />

      <ImportInviteDialog
        open={invite.importDialogOpen}
        inviteCodeDraft={invite.inviteCodeDraft}
        pairingBusy={invite.pairingBusy}
        pairingError={invite.pairingError}
        onChangeInviteCode={invite.setInviteCodeDraft}
        onImport={() => void invite.handleImportInvite()}
        onClose={invite.closeImportDialog}
      />
    </>
  );
};

type PairedDeviceRowProps = {
  device: PairedRemoteDevice;
  onEdit: () => void;
};

const PairedDeviceRow = ({ device, onEdit }: PairedDeviceRowProps) => {
  const intl = useIntl();

  const handleCopy = async (value: string, successMessage: string) => {
    try {
      await navigator.clipboard.writeText(value);
      showSnackbar(successMessage, { mode: "success" });
    } catch (error) {
      showErrorSnackbar(describeReceiverFailure(error, intl));
    }
  };

  const handleDelete = async () => {
    try {
      await deletePairedRemoteDevice(device.id);
      showSnackbar(
        intl.formatMessage({ defaultMessage: "Trusted device deleted" }),
        { mode: "success" },
      );
    } catch (error) {
      showErrorSnackbar(describeReceiverFailure(error, intl));
    }
  };

  return (
    <Stack
      spacing={0.25}
      sx={{
        px: 1.5,
        py: 1,
        borderRadius: 1,
        backgroundColor: "level1",
        minWidth: 0,
      }}
    >
      <Typography
        variant="body2"
        sx={{
          fontWeight: 600,
        }}
      >
        {device.name}
      </Typography>
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
          wordBreak: "break-all",
        }}
      >
        <FormattedMessage
          defaultMessage="Device ID: {deviceId}"
          values={{ deviceId: device.id }}
        />
      </Typography>
      {device.lastKnownAddress && (
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            wordBreak: "break-all",
          }}
        >
          <FormattedMessage
            defaultMessage="Address: {address}"
            values={{ address: device.lastKnownAddress }}
          />
        </Typography>
      )}
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
          wordBreak: "break-word",
        }}
      >
        <FormattedMessage
          defaultMessage="Role: {role} • Platform: {platform}"
          values={{ role: device.role, platform: device.platform }}
        />
      </Typography>
      <Stack
        direction="row"
        sx={{
          justifyContent: "flex-end",
          pt: 0.5,
          flexWrap: "wrap",
          gap: 0.5,
        }}
      >
        <Button
          size="small"
          onClick={() =>
            void handleCopy(
              device.id,
              intl.formatMessage({ defaultMessage: "Device ID copied" }),
            )
          }
        >
          <FormattedMessage defaultMessage="Copy ID" />
        </Button>
        {device.lastKnownAddress && (
          <Button
            size="small"
            onClick={() =>
              void handleCopy(
                device.lastKnownAddress ?? "",
                intl.formatMessage({
                  defaultMessage: "Receiver address copied",
                }),
              )
            }
          >
            <FormattedMessage defaultMessage="Copy address" />
          </Button>
        )}
        <Button
          size="small"
          onClick={() =>
            void handleCopy(
              device.sharedSecret,
              intl.formatMessage({ defaultMessage: "Shared secret copied" }),
            )
          }
        >
          <FormattedMessage defaultMessage="Copy secret" />
        </Button>
        <Button size="small" onClick={onEdit}>
          <FormattedMessage defaultMessage="Edit" />
        </Button>
        <Button size="small" color="error" onClick={() => void handleDelete()}>
          <FormattedMessage defaultMessage="Delete" />
        </Button>
      </Stack>
    </Stack>
  );
};
