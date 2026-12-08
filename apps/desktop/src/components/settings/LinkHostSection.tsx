import {
  Alert,
  Button,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type {
  LinkDevice,
  LinkHostStatus,
  LinkPairingRequest,
} from "../../repos/link-host.repo";
import { linkHostRepo } from "../../repos/link-host.repo";
import { SettingSection } from "../common/SettingSection";

const EVT_LINK_PAIRING_REQUEST = "link_pairing_request";

function shortFingerprint(value: string): string {
  return (
    value
      .toUpperCase()
      .match(/.{1,4}/g)
      ?.slice(0, 4)
      .join(" ") ?? value
  );
}

function scopesLabel(scopes: string[]): string {
  return scopes.join(", ");
}

function LinkPairingRequestAlert({
  request,
  busy,
  onApprove,
}: Readonly<{
  request: LinkPairingRequest;
  busy: boolean;
  onApprove: (approved: boolean) => void;
}>) {
  return (
    <Alert
      severity="info"
      action={
        <Stack direction="row" spacing={1}>
          <Button
            size="small"
            variant="contained"
            onClick={() => onApprove(true)}
            disabled={busy}
          >
            <FormattedMessage defaultMessage="Approve" />
          </Button>
          <Button
            size="small"
            variant="text"
            onClick={() => onApprove(false)}
            disabled={busy}
          >
            <FormattedMessage defaultMessage="Reject" />
          </Button>
        </Stack>
      }
    >
      <FormattedMessage
        defaultMessage="{name} ({platform}) wants {scopes}"
        values={{
          name: request.deviceName,
          platform: request.platform,
          scopes: scopesLabel(request.scopes),
        }}
      />
    </Alert>
  );
}

function LinkDeviceRow({
  device,
  editing,
  draftName,
  busy,
  onDraftName,
  onStartEdit,
  onCancelEdit,
  onSave,
  onRevoke,
}: Readonly<{
  device: LinkDevice;
  editing: boolean;
  draftName: string;
  busy: boolean;
  onDraftName: (value: string) => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSave: () => void;
  onRevoke: () => void;
}>) {
  const intl = useIntl();
  return (
    <Stack
      direction="row"
      spacing={1}
      sx={{ alignItems: "center", justifyContent: "space-between" }}
    >
      <Stack spacing={0} sx={{ minWidth: 0, flex: 1 }}>
        {editing ? (
          <TextField
            size="small"
            autoFocus
            value={draftName}
            onChange={(event) => onDraftName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") onSave();
              if (event.key === "Escape") onCancelEdit();
            }}
            slotProps={{
              htmlInput: {
                "aria-label": intl.formatMessage({
                  defaultMessage: "Device name",
                }),
              },
            }}
          />
        ) : (
          <Typography variant="body2">{device.name}</Typography>
        )}
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          {scopesLabel(device.scopes)}
        </Typography>
      </Stack>
      <Stack direction="row" spacing={0.5}>
        {editing ? (
          <>
            <Button
              size="small"
              variant="text"
              onClick={onSave}
              disabled={busy || draftName.trim().length === 0}
            >
              <FormattedMessage defaultMessage="Save" />
            </Button>
            <Button
              size="small"
              variant="text"
              onClick={onCancelEdit}
              disabled={busy}
            >
              <FormattedMessage defaultMessage="Cancel" />
            </Button>
          </>
        ) : (
          <>
            <Button
              size="small"
              variant="text"
              onClick={onStartEdit}
              disabled={busy}
            >
              <FormattedMessage defaultMessage="Rename" />
            </Button>
            <Button
              size="small"
              variant="text"
              color="error"
              onClick={onRevoke}
              disabled={busy}
            >
              <FormattedMessage defaultMessage="Revoke" />
            </Button>
          </>
        )}
      </Stack>
    </Stack>
  );
}

function LinkHostRuntime({
  status,
  pin,
  busy,
  onStartPairing,
  onCancelPairing,
}: Readonly<{
  status: LinkHostStatus;
  pin: string | null;
  busy: boolean;
  onStartPairing: () => void;
  onCancelPairing: () => void;
}>) {
  return (
    <Stack spacing={1}>
      <Stack spacing={0.5}>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage
            defaultMessage="Address: {address}:{port}"
            values={{
              address: status.addresses[0] ?? "127.0.0.1",
              port: status.port,
            }}
          />
        </Typography>
        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage
            defaultMessage="Certificate fingerprint: {fingerprint}"
            values={{
              fingerprint: shortFingerprint(status.fingerprintSha256),
            }}
          />
        </Typography>
      </Stack>
      <Stack direction="row" spacing={1}>
        <Button
          size="small"
          variant="outlined"
          onClick={onStartPairing}
          disabled={busy || pin !== null}
        >
          <FormattedMessage defaultMessage="Pair a phone" />
        </Button>
        {pin && (
          <Button size="small" variant="text" onClick={onCancelPairing}>
            <FormattedMessage defaultMessage="Cancel pairing" />
          </Button>
        )}
      </Stack>
      {pin && (
        <Stack spacing={0.5}>
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Enter this PIN on the phone" />
          </Typography>
          <Typography
            variant="h4"
            sx={{
              letterSpacing: "0.3em",
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {pin}
          </Typography>
        </Stack>
      )}
    </Stack>
  );
}

function LinkDeviceList({
  devices,
  editingId,
  draftName,
  busy,
  onDraftName,
  onStartEdit,
  onCancelEdit,
  onSave,
  onRevoke,
}: Readonly<{
  devices: LinkDevice[];
  editingId: string | null;
  draftName: string;
  busy: boolean;
  onDraftName: (value: string) => void;
  onStartEdit: (device: LinkDevice) => void;
  onCancelEdit: () => void;
  onSave: (deviceId: string) => void;
  onRevoke: (deviceId: string) => void;
}>) {
  return (
    <Stack spacing={1}>
      {devices
        .filter((device) => !device.revokedAt)
        .map((device) => (
          <LinkDeviceRow
            key={device.deviceId}
            device={device}
            editing={editingId === device.deviceId}
            draftName={draftName}
            busy={busy}
            onDraftName={onDraftName}
            onStartEdit={() => onStartEdit(device)}
            onCancelEdit={onCancelEdit}
            onSave={() => onSave(device.deviceId)}
            onRevoke={() => onRevoke(device.deviceId)}
          />
        ))}
    </Stack>
  );
}

export const LinkHostSection = () => {
  const intl = useIntl();
  const [status, setStatus] = useState<LinkHostStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const [request, setRequest] = useState<LinkPairingRequest | null>(null);
  const [devices, setDevices] = useState<LinkDevice[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  const refresh = async () => {
    const next = await linkHostRepo.status();
    setStatus(next);
    setDevices(await linkHostRepo.listDevices());
  };

  useEffect(() => {
    refresh().catch(() => undefined);
    const unlisten = listen<LinkPairingRequest>(
      EVT_LINK_PAIRING_REQUEST,
      (event) => setRequest(event.payload),
    );
    return () => {
      unlisten.then((dispose) => dispose());
    };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = () => {
    if (status?.running) {
      void run(async () => {
        await linkHostRepo.stop();
        setPin(null);
        setRequest(null);
      });
    } else {
      void run(async () => {
        await linkHostRepo.start();
      });
    }
  };

  const handleStartPairing = () => {
    void run(async () => {
      setPin(await linkHostRepo.startPairing());
    });
  };

  const handleApprove = (approved: boolean) => {
    if (!request) return;
    void run(async () => {
      await linkHostRepo.approvePairing(request.deviceId, approved);
      setRequest(null);
      if (approved) setPin(null);
    });
  };

  const handleRename = (deviceId: string) => {
    const name = draftName.trim();
    if (!name) return;
    void run(async () => {
      await linkHostRepo.renameDevice(deviceId, name);
      setEditingId(null);
      setDraftName("");
    });
  };

  const handleRevoke = (deviceId: string) => {
    void run(async () => {
      await linkHostRepo.revokeDevice(deviceId);
    });
  };

  return (
    <Stack spacing={2}>
      <SettingSection
        title={<FormattedMessage defaultMessage="Secure phone link" />}
        description={
          <FormattedMessage defaultMessage="Pair the Android companion over a pinned TLS connection. The phone never becomes your keyboard; it delivers text to this desktop through the floating overlay." />
        }
        action={
          <Switch
            edge="end"
            checked={status?.running ?? false}
            slotProps={{
              input: {
                "aria-label": intl.formatMessage({
                  defaultMessage: "Secure phone link",
                }),
              },
            }}
            disabled={busy}
            onChange={handleToggle}
          />
        }
      />
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {status?.running && (
        <LinkHostRuntime
          status={status}
          pin={pin}
          busy={busy}
          onStartPairing={handleStartPairing}
          onCancelPairing={() => {
            setPin(null);
            void linkHostRepo.cancelPairing();
          }}
        />
      )}

      {request && (
        <LinkPairingRequestAlert
          request={request}
          busy={busy}
          onApprove={handleApprove}
        />
      )}

      <LinkDeviceList
        devices={devices}
        editingId={editingId}
        draftName={draftName}
        busy={busy}
        onDraftName={setDraftName}
        onStartEdit={(device) => {
          setEditingId(device.deviceId);
          setDraftName(device.name);
        }}
        onCancelEdit={() => setEditingId(null)}
        onSave={handleRename}
        onRevoke={handleRevoke}
      />
    </Stack>
  );
};
