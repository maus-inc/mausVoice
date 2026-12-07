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
      run(async () => {
        await linkHostRepo.stop();
        setPin(null);
        setRequest(null);
      });
    } else {
      run(async () => {
        await linkHostRepo.start();
      });
    }
  };

  const handleStartPairing = () => {
    run(async () => {
      setPin(await linkHostRepo.startPairing());
    });
  };

  const handleApprove = (approved: boolean) => {
    if (!request) return;
    run(async () => {
      await linkHostRepo.approvePairing(request.deviceId, approved);
      setRequest(null);
      if (approved) setPin(null);
    });
  };

  const handleRename = (deviceId: string) => {
    const name = draftName.trim();
    if (!name) return;
    run(async () => {
      await linkHostRepo.renameDevice(deviceId, name);
      setEditingId(null);
      setDraftName("");
    });
  };

  const handleRevoke = (deviceId: string) => {
    run(async () => {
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
      )}

      {status?.running && (
        <Stack direction="row" spacing={1} sx={{ pt: 0.5 }}>
          <Button
            size="small"
            variant="outlined"
            onClick={handleStartPairing}
            disabled={busy || pin !== null}
          >
            <FormattedMessage defaultMessage="Pair a phone" />
          </Button>
          {pin && (
            <Button
              size="small"
              variant="text"
              onClick={() => {
                setPin(null);
                void linkHostRepo.cancelPairing();
              }}
            >
              <FormattedMessage defaultMessage="Cancel pairing" />
            </Button>
          )}
        </Stack>
      )}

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

      {request && (
        <Alert
          severity="info"
          action={
            <Stack direction="row" spacing={1}>
              <Button
                size="small"
                variant="contained"
                onClick={() => handleApprove(true)}
                disabled={busy}
              >
                <FormattedMessage defaultMessage="Approve" />
              </Button>
              <Button
                size="small"
                variant="text"
                onClick={() => handleApprove(false)}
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
      )}

      {devices.filter((device) => !device.revokedAt).length > 0 && (
        <Stack spacing={1}>
          {devices
            .filter((device) => !device.revokedAt)
            .map((device) => (
              <Stack
                key={device.deviceId}
                direction="row"
                spacing={1}
                sx={{ alignItems: "center", justifyContent: "space-between" }}
              >
                <Stack spacing={0} sx={{ minWidth: 0, flex: 1 }}>
                  {editingId === device.deviceId ? (
                    <TextField
                      size="small"
                      autoFocus
                      value={draftName}
                      onChange={(event) => setDraftName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          handleRename(device.deviceId);
                        }
                        if (event.key === "Escape") {
                          setEditingId(null);
                        }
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
                  <Typography
                    variant="caption"
                    sx={{ color: "text.secondary" }}
                  >
                    {scopesLabel(device.scopes)}
                  </Typography>
                </Stack>
                <Stack direction="row" spacing={0.5}>
                  {editingId === device.deviceId ? (
                    <>
                      <Button
                        size="small"
                        variant="text"
                        onClick={() => handleRename(device.deviceId)}
                        disabled={busy || draftName.trim().length === 0}
                      >
                        <FormattedMessage defaultMessage="Save" />
                      </Button>
                      <Button
                        size="small"
                        variant="text"
                        onClick={() => setEditingId(null)}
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
                        onClick={() => {
                          setEditingId(device.deviceId);
                          setDraftName(device.name);
                        }}
                        disabled={busy}
                      >
                        <FormattedMessage defaultMessage="Rename" />
                      </Button>
                      <Button
                        size="small"
                        variant="text"
                        color="error"
                        onClick={() => handleRevoke(device.deviceId)}
                        disabled={busy}
                      >
                        <FormattedMessage defaultMessage="Revoke" />
                      </Button>
                    </>
                  )}
                </Stack>
              </Stack>
            ))}
        </Stack>
      )}
    </Stack>
  );
};
