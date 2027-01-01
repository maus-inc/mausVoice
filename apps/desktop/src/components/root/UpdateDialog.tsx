import { ArrowUpwardOutlined } from "@mui/icons-material";
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  Typography,
} from "@mui/material";
import { openExternalUrl } from "../../utils/open-url.utils";
import { LAYERS } from "../../styles/layers";
import { isReadOnlyFilesystemInstallError } from "@maus-inc/desktop-utils";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import { ReleaseNotesMarkdown } from "./ReleaseNotesMarkdown";
import {
  cancelUpdateDownload,
  closeUpdateDialog,
  dismissUpdateDialog,
  installAvailableUpdate,
  retryAvailableUpdate,
} from "../../actions/updater.actions";
import { UpdaterStatus } from "../../state/updater.state";
import { useAppStore } from "../../store";
import { formatMediumDateTime, formatSize } from "../../utils/format.utils";
import { ChangelogDialog } from "./ChangelogDialog";

/**
 * Whether the app will restart on its own once the transfer lands.
 *
 * A failure or an unaccepted offer restarts nothing, so the sentence that
 * promises a restart is tied to the phases where one is actually coming.
 */
const restartsWhenFinished = (status: UpdaterStatus): boolean =>
  status === "downloading" ||
  status === "awaitingInstall" ||
  status === "installing";

const getDownloadPercent = (
  downloadProgress: number | null | undefined,
): number | null => {
  if (downloadProgress == null) {
    return null;
  }
  const clamped = Math.max(0, Math.min(1, downloadProgress));
  return Math.round(clamped * 100);
};

const getProgressLabel = (
  downloadedBytes: number | null | undefined,
  totalBytes: number | null | undefined,
  intl: IntlShape,
): string | null => {
  if (downloadedBytes == null || totalBytes == null || totalBytes <= 0) {
    return null;
  }
  return intl.formatMessage(
    {
      defaultMessage: "{downloaded} of {total}",
    },
    {
      downloaded: formatSize(downloadedBytes),
      total: formatSize(totalBytes),
    },
  );
};

const PhaseLabel = ({
  installing,
  requiresManualInstall,
}: {
  installing: boolean;
  requiresManualInstall: boolean;
}) => {
  if (!installing) {
    return <FormattedMessage defaultMessage="Downloading update..." />;
  }
  return requiresManualInstall ? (
    <FormattedMessage defaultMessage="Opening installer..." />
  ) : (
    <FormattedMessage defaultMessage="Installing update..." />
  );
};

const ByteCountLabel = ({
  progressLabel,
  percent,
}: {
  progressLabel: string | null;
  percent: number | null;
}) => {
  if (!progressLabel) {
    return null;
  }
  return (
    <Typography
      variant="caption"
      sx={{
        color: "text.secondary",
        fontVariantNumeric: "tabular-nums",
      }}
    >
      {progressLabel}
      {percent != null ? ` (${percent}%)` : ""}
    </Typography>
  );
};

const UpdateProgress = ({
  status,
  requiresManualInstall,
  percent,
  progressLabel,
}: {
  status: UpdaterStatus;
  requiresManualInstall: boolean;
  percent: number | null;
  progressLabel: string | null;
}) => {
  const installing = status === "installing";

  return (
    <Stack spacing={1}>
      <LinearProgress
        variant={
          installing || percent == null ? "indeterminate" : "determinate"
        }
        value={installing ? undefined : (percent ?? undefined)}
      />
      <Stack
        direction="row"
        spacing={1}
        sx={{
          justifyContent: "space-between",
        }}
      >
        {/*
          Only the phase is announced. The byte counts beside it change several
          times a second during a transfer, and a live region over them turns
          the progress bar into a stream of interruptions for anyone on a screen
          reader.
        */}
        <Typography
          variant="caption"
          role="status"
          sx={{
            color: "text.secondary",
          }}
        >
          <PhaseLabel
            installing={installing}
            requiresManualInstall={requiresManualInstall}
          />
        </Typography>
        {installing ? null : (
          <ByteCountLabel progressLabel={progressLabel} percent={percent} />
        )}
      </Stack>
    </Stack>
  );
};

const UpdateStatusAlerts = ({
  status,
  requiresManualInstall,
  errorMessage,
  showManualInstallerAction,
  onOpenManualInstaller,
}: {
  status: UpdaterStatus;
  requiresManualInstall: boolean;
  errorMessage: string | null;
  showManualInstallerAction: boolean;
  onOpenManualInstaller: () => void;
}) => {
  if (status === "awaitingInstall") {
    return (
      <Alert severity="info" variant="outlined">
        <FormattedMessage defaultMessage="The update is downloaded and verified. mausVoice will install it as soon as your current task finishes." />
      </Alert>
    );
  }

  if (status === "installing") {
    return requiresManualInstall ? (
      <Alert severity="success" variant="outlined">
        <FormattedMessage defaultMessage="The installer has been opened. Follow the prompts to complete the update, then relaunch mausVoice." />
      </Alert>
    ) : (
      <Alert severity="info" variant="outlined">
        <FormattedMessage defaultMessage="Installation in progress. mausVoice may restart automatically when finished." />
      </Alert>
    );
  }

  if (status === "error" && errorMessage) {
    return (
      <Alert
        severity="error"
        variant="outlined"
        action={
          showManualInstallerAction ? (
            <Button color="error" size="small" onClick={onOpenManualInstaller}>
              <FormattedMessage defaultMessage="Download installer" />
            </Button>
          ) : undefined
        }
      >
        <Stack spacing={1}>
          <Typography variant="body2">{errorMessage}</Typography>
          {showManualInstallerAction && (
            <Typography variant="body2">
              <FormattedMessage defaultMessage="Your operating system is preventing mausVoice from modifying files in its current install location. Use the download button to get the latest installer, then run it to complete the update manually." />
            </Typography>
          )}
        </Stack>
      </Alert>
    );
  }

  return null;
};

/**
 * The dialog's buttons, one set per phase.
 *
 * The download runs in the native layer, not in this window, so nothing here
 * blocks on it: while a transfer is running the choice is between leaving it
 * running and stopping it, and neither one keeps the window open. That is the
 * difference from the previous dialog, which disabled both buttons and refused
 * to close until the transfer finished.
 */
const UpdateDialogActions = ({
  status,
  requiresManualInstall,
  onClose,
  onDismiss,
  onInstall,
  onCancelDownload,
  onRetry,
}: {
  status: UpdaterStatus;
  requiresManualInstall: boolean;
  onClose: () => void;
  onDismiss: () => void;
  onInstall: () => void;
  onCancelDownload: () => void;
  onRetry: () => void;
}) => {
  if (status === "downloading" && !requiresManualInstall) {
    return (
      <>
        <Button onClick={onCancelDownload}>
          <FormattedMessage defaultMessage="Cancel Download" />
        </Button>
        <Button variant="contained" onClick={onClose}>
          <FormattedMessage defaultMessage="Continue in Background" />
        </Button>
      </>
    );
  }

  if (status === "awaitingInstall" || status === "installing") {
    return (
      <Button onClick={onClose}>
        <FormattedMessage defaultMessage="Close" />
      </Button>
    );
  }

  if (status === "error") {
    return (
      <>
        <Button onClick={onDismiss}>
          <FormattedMessage defaultMessage="Later" />
        </Button>
        <Button variant="contained" onClick={onRetry}>
          <FormattedMessage defaultMessage="Retry" />
        </Button>
      </>
    );
  }

  if (status === "available" || status === "cancelled") {
    return (
      <>
        <Button onClick={onDismiss}>
          <FormattedMessage defaultMessage="Later" />
        </Button>
        <Button
          variant="contained"
          onClick={onInstall}
          endIcon={<ArrowUpwardOutlined />}
        >
          <FormattedMessage defaultMessage="Download & Install" />
        </Button>
      </>
    );
  }

  return (
    <Button onClick={onClose}>
      <FormattedMessage defaultMessage="Close" />
    </Button>
  );
};

const UpdateDialogHeader = ({
  headline,
  offeredChannel,
  currentVersionDescription,
  formattedDate,
}: {
  headline: ReactNode;
  offeredChannel: string | null;
  currentVersionDescription: string;
  formattedDate: string | null;
}) => (
  <Stack spacing={0.5}>
    <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
      <Typography
        variant="body1"
        sx={{
          fontWeight: 600,
        }}
      >
        {headline}
      </Typography>
      {offeredChannel === "beta" && (
        <Chip
          size="small"
          label={<FormattedMessage defaultMessage="Beta" />}
          color="warning"
          variant="outlined"
        />
      )}
    </Stack>
    <Typography
      variant="body2"
      sx={{
        color: "text.secondary",
      }}
    >
      {currentVersionDescription}
    </Typography>
    {formattedDate ? (
      <Typography
        variant="caption"
        sx={{
          color: "text.secondary",
        }}
      >
        <FormattedMessage
          defaultMessage="Released on {date}"
          values={{ date: formattedDate }}
        />
      </Typography>
    ) : null}
  </Stack>
);

const ReleaseNotesSection = ({ notes }: { notes: string }) => (
  <Stack spacing={1}>
    <Typography variant="body1">
      <FormattedMessage defaultMessage="What's new" />
    </Typography>
    <ReleaseNotesMarkdown>{notes}</ReleaseNotesMarkdown>
  </Stack>
);

// The headline names what the dialog is about in this phase. A failed transfer
// keeps the version it concerns but must not claim the package is ready: the
// alert below carries the reason, and the retry is the next step. A running
// install says so rather than claiming a package is still waiting to start.
const dialogHeadline = (status: UpdaterStatus, versionLabel: string) => {
  if (status === "awaitingInstall") {
    return (
      <FormattedMessage
        defaultMessage="{label} is ready to install."
        values={{ label: versionLabel }}
      />
    );
  }
  if (status === "installing") {
    return (
      <FormattedMessage
        defaultMessage="{label} is installing."
        values={{ label: versionLabel }}
      />
    );
  }
  if (status === "available" || status === "cancelled") {
    return (
      <FormattedMessage
        defaultMessage="{label} is available."
        values={{ label: versionLabel }}
      />
    );
  }
  return versionLabel;
};

const updateAvailableTitle = (
  <FormattedMessage defaultMessage="Update available" />
);
const manualInstallerTitle = (
  <FormattedMessage defaultMessage="Opening installer..." />
);

// One entry per phase, so the title is a lookup rather than a branch of its
// own. `installing` is the only phase with two titles: the manual macOS
// installer opens outside the app, everything else installs in place.
const dialogTitles: Record<UpdaterStatus, ReactNode> = {
  idle: updateAvailableTitle,
  checking: updateAvailableTitle,
  available: updateAvailableTitle,
  cancelled: updateAvailableTitle,
  downloading: <FormattedMessage defaultMessage="Download in progress" />,
  awaitingInstall: (
    <FormattedMessage defaultMessage="Update ready to install" />
  ),
  installing: <FormattedMessage defaultMessage="Install in progress" />,
  error: <FormattedMessage defaultMessage="Update failed" />,
};

// `alignSelf` keeps the label at the dialog's left edge: as a direct child of
// the column `Stack` the button would stretch to the full width and centre.
const PastReleasesButton = ({ onClick }: { onClick: () => void }) => (
  <Button
    size="small"
    variant="text"
    sx={{ px: 0, alignSelf: "flex-start" }}
    onClick={onClick}
  >
    <FormattedMessage defaultMessage="View past releases" />
  </Button>
);

const dialogTitle = (status: UpdaterStatus, requiresManualInstall: boolean) =>
  status === "installing" && requiresManualInstall
    ? manualInstallerTitle
    : dialogTitles[status];

export const UpdateDialog = () => {
  const intl = useIntl();
  const dialogOpen = useAppStore((state) => state.updater.dialogOpen);
  const status = useAppStore((state) => state.updater.status);
  const availableVersion = useAppStore(
    (state) => state.updater.availableVersion,
  );
  const currentVersion = useAppStore((state) => state.updater.currentVersion);
  const releaseDate = useAppStore((state) => state.updater.releaseDate);
  const releaseNotes = useAppStore((state) => state.updater.releaseNotes);
  const manualInstallerUrl = useAppStore(
    (state) => state.updater.manualInstallerUrl,
  );
  const downloadProgress = useAppStore(
    (state) => state.updater.downloadProgress,
  );
  const downloadedBytes = useAppStore((state) => state.updater.downloadedBytes);
  const totalBytes = useAppStore((state) => state.updater.totalBytes);
  const errorMessage = useAppStore((state) => state.updater.errorMessage);
  const requiresManualInstall = useAppStore(
    (state) => state.updater.requiresManualInstall,
  );
  const offeredChannel = useAppStore((state) => state.updater.offeredChannel);
  const [changelogOpen, setChangelogOpen] = useState(false);

  const showProgress =
    status === "downloading" ||
    (status === "installing" && !requiresManualInstall);
  const showManualInstallerAction =
    status === "error" &&
    isReadOnlyFilesystemInstallError(errorMessage) &&
    Boolean(manualInstallerUrl);

  const versionLabel = availableVersion
    ? intl.formatMessage(
        {
          defaultMessage: "mausVoice {version}",
        },
        { version: availableVersion },
      )
    : intl.formatMessage({
        defaultMessage: "A mausVoice update",
      });

  const headline = dialogHeadline(status, versionLabel);
  const title = dialogTitle(status, requiresManualInstall);

  const formattedDate = useMemo(
    () => formatMediumDateTime(releaseDate),
    [releaseDate],
  );

  const percent = useMemo(
    () => getDownloadPercent(downloadProgress),
    [downloadProgress],
  );
  const progressLabel = useMemo(
    () => getProgressLabel(downloadedBytes, totalBytes, intl),
    [downloadedBytes, totalBytes, intl],
  );

  const currentVersionLabel =
    currentVersion ??
    intl.formatMessage({
      defaultMessage: "Unknown",
    });

  // Both sentences are written as separate literal calls so the extractor can
  // see each one; a defaultMessage chosen inside a ternary never reaches the
  // catalogs and ships as a missing message.
  const currentVersionDescription = restartsWhenFinished(status)
    ? intl.formatMessage(
        {
          defaultMessage:
            "You're currently on version {version}. The app will restart after the update finishes.",
        },
        { version: currentVersionLabel },
      )
    : intl.formatMessage(
        { defaultMessage: "You're currently on version {version}." },
        { version: currentVersionLabel },
      );

  const handleClose = useCallback(() => {
    closeUpdateDialog();
  }, []);

  const handleDismiss = useCallback(() => {
    dismissUpdateDialog();
  }, []);

  const handleInstall = useCallback(() => {
    void installAvailableUpdate();
  }, []);

  const handleRetry = useCallback(() => {
    void retryAvailableUpdate();
  }, []);

  const handleCancelDownload = useCallback(() => {
    void cancelUpdateDownload();
  }, []);

  const handleOpenManualInstaller = useCallback(() => {
    if (!manualInstallerUrl) {
      return;
    }
    openExternalUrl(manualInstallerUrl, "the manual download");
  }, [manualInstallerUrl]);

  return (
    <Dialog
      open={dialogOpen}
      onClose={handleClose}
      fullWidth
      maxWidth="sm"
      sx={{ zIndex: LAYERS.dialogRaised }}
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <UpdateDialogHeader
            headline={headline}
            offeredChannel={offeredChannel}
            currentVersionDescription={currentVersionDescription}
            formattedDate={formattedDate}
          />

          {releaseNotes ? <ReleaseNotesSection notes={releaseNotes} /> : null}

          <PastReleasesButton onClick={() => setChangelogOpen(true)} />

          {showProgress && (
            <UpdateProgress
              status={status}
              requiresManualInstall={requiresManualInstall}
              percent={percent}
              progressLabel={progressLabel}
            />
          )}

          <UpdateStatusAlerts
            status={status}
            requiresManualInstall={requiresManualInstall}
            errorMessage={errorMessage}
            showManualInstallerAction={showManualInstallerAction}
            onOpenManualInstaller={handleOpenManualInstaller}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <UpdateDialogActions
          status={status}
          requiresManualInstall={requiresManualInstall}
          onClose={handleClose}
          onDismiss={handleDismiss}
          onInstall={handleInstall}
          onCancelDownload={handleCancelDownload}
          onRetry={handleRetry}
        />
      </DialogActions>
      <ChangelogDialog
        open={changelogOpen}
        onClose={() => setChangelogOpen(false)}
      />
    </Dialog>
  );
};
