import { Box, Button, CircularProgress } from "@mui/material";
import { getVersion } from "@tauri-apps/api/app";
import { useCallback, type ReactNode } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  checkForAppUpdates,
  openUpdateDialog,
} from "../../actions/updater.actions";
import { useAsyncData } from "../../hooks/async.hooks";
import {
  hasPendingUpdate,
  isUpdateOperationActive,
} from "../../state/updater.state";
import { useAppStore } from "../../store";
import { formatMediumDateTime } from "../../utils/format.utils";
import { CircleArrowUp } from "lucide-react";
import { SettingRow } from "./SettingRow";
import { settingGlyphProps } from "./setting-row-chassis";

const CheckFailedMessage = () => (
  <FormattedMessage defaultMessage="Could not check for updates. Check your connection and try again." />
);

const ProgressMessage = ({ status }: { status: string }) => {
  if (status === "downloading") {
    return <FormattedMessage defaultMessage="Downloading update..." />;
  }
  if (status === "awaitingInstall") {
    return (
      <FormattedMessage defaultMessage="Update downloaded. It installs once the app is idle." />
    );
  }
  return <FormattedMessage defaultMessage="Installing update..." />;
};

const FailureMessage = ({
  errorMessage,
  availableVersion,
}: {
  errorMessage: string | null;
  availableVersion: string | null;
}) => {
  // A failed check leaves no version to act on; a failed download or install
  // keeps the offer, so the row reports what actually went wrong.
  if (!availableVersion || !errorMessage) {
    return <CheckFailedMessage />;
  }
  return <Box component="span">{errorMessage}</Box>;
};

const ReadyMessage = ({ availableVersion }: { availableVersion: string }) => (
  <FormattedMessage
    defaultMessage="Version {version} is available."
    values={{ version: availableVersion }}
  />
);

const LastCheckedMessage = ({ checkedAt }: { checkedAt: string }) => (
  <FormattedMessage
    defaultMessage="Last checked {timestamp}."
    values={{ timestamp: checkedAt }}
  />
);

type StatusLineProps = {
  status: string;
  isChecking: boolean;
  errorMessage: string | null;
  availableVersion: string | null;
  upToDateConfirmed: boolean;
  checkedAtLabel: string | null;
};

const StatusLine = ({
  status,
  isChecking,
  errorMessage,
  availableVersion,
  upToDateConfirmed,
  checkedAtLabel,
}: StatusLineProps): ReactNode => {
  if (isChecking) {
    return <FormattedMessage defaultMessage="Checking for updates…" />;
  }
  if (
    status === "downloading" ||
    status === "awaitingInstall" ||
    status === "installing"
  ) {
    return <ProgressMessage status={status} />;
  }
  if (status === "error") {
    return (
      <FailureMessage
        errorMessage={errorMessage}
        availableVersion={availableVersion}
      />
    );
  }
  if (availableVersion) {
    return <ReadyMessage availableVersion={availableVersion} />;
  }
  if (upToDateConfirmed) {
    return <FormattedMessage defaultMessage="You're up to date." />;
  }
  if (checkedAtLabel) {
    return <LastCheckedMessage checkedAt={checkedAtLabel} />;
  }
  return <FormattedMessage defaultMessage="Not checked yet." />;
};

const ActionLabel = ({
  hasUpdate,
  operationActive,
}: {
  hasUpdate: boolean;
  operationActive: boolean;
}) => {
  if (!hasUpdate) {
    return <FormattedMessage defaultMessage="Check now" />;
  }
  return operationActive ? (
    <FormattedMessage defaultMessage="View progress" />
  ) : (
    <FormattedMessage defaultMessage="View update" />
  );
};

const UpdateDescription = ({
  versionLabel,
  isFailure,
  children,
}: {
  versionLabel: string;
  isFailure: boolean;
  children: ReactNode;
}) => (
  <>
    {versionLabel}.{" "}
    <Box
      component="span"
      role="status"
      sx={{
        color: isFailure ? "error.main" : "inherit",
      }}
    >
      {children}
    </Box>
  </>
);

const UpdateActionButton = ({
  isChecking,
  hasUpdate,
  operationActive,
  onAction,
}: {
  isChecking: boolean;
  hasUpdate: boolean;
  operationActive: boolean;
  onAction: () => void;
}) => (
  <Button
    size="small"
    variant="outlined"
    onClick={onAction}
    // A check already running is the only state that makes the control inert.
    // An update in progress switches it to "View progress", which must stay
    // clickable: it is the way back to the dialog.
    disabled={isChecking}
    aria-busy={isChecking}
    startIcon={
      isChecking ? (
        <CircularProgress size={14} color="inherit" aria-hidden="true" />
      ) : null
    }
  >
    <ActionLabel hasUpdate={hasUpdate} operationActive={operationActive} />
  </Button>
);

export const UpdateSettingSection = () => {
  const intl = useIntl();
  const status = useAppStore((state) => state.updater.status);
  const availableVersion = useAppStore(
    (state) => state.updater.availableVersion,
  );
  const lastCheckedAt = useAppStore((state) => state.updater.lastCheckedAt);
  const upToDateConfirmed = useAppStore(
    (state) => state.updater.upToDateConfirmed,
  );
  const errorMessage = useAppStore((state) => state.updater.errorMessage);
  const hasUpdate = useAppStore((state) => hasPendingUpdate(state.updater));
  const operationActive = useAppStore((state) =>
    isUpdateOperationActive(state.updater.status),
  );
  const versionData = useAsyncData(getVersion, []);
  const installedVersion =
    versionData.state === "success" ? versionData.data : null;

  const isChecking = status === "checking";

  const handleAction = useCallback(() => {
    if (hasUpdate) {
      void openUpdateDialog();
      return;
    }
    void checkForAppUpdates({ userInitiated: true });
  }, [hasUpdate]);

  const versionLabel = installedVersion
    ? intl.formatMessage(
        { defaultMessage: "Version {version}" },
        { version: installedVersion },
      )
    : intl.formatMessage({ defaultMessage: "Version unavailable" });

  const checkedAtLabel = lastCheckedAt
    ? formatMediumDateTime(lastCheckedAt)
    : null;

  return (
    <SettingRow
      settingKey="software_update"
      title={<FormattedMessage defaultMessage="Software update" />}
      icon={<CircleArrowUp {...settingGlyphProps} />}
      description={
        <UpdateDescription
          versionLabel={versionLabel}
          isFailure={status === "error" && !availableVersion}
        >
          <StatusLine
            status={status}
            isChecking={isChecking}
            errorMessage={errorMessage}
            availableVersion={availableVersion}
            upToDateConfirmed={upToDateConfirmed}
            checkedAtLabel={checkedAtLabel}
          />
        </UpdateDescription>
      }
      control={
        <UpdateActionButton
          isChecking={isChecking}
          hasUpdate={hasUpdate}
          operationActive={operationActive}
          onAction={handleAction}
        />
      }
    />
  );
};
