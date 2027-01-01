import { Box, Button, CircularProgress } from "@mui/material";
import { getVersion } from "@tauri-apps/api/app";
import { useCallback } from "react";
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

  const checkedAtLabel = formatMediumDateTime(lastCheckedAt);

  const statusMessage = (() => {
    if (isChecking) {
      return <FormattedMessage defaultMessage="Checking for updates…" />;
    }
    if (status === "downloading") {
      return <FormattedMessage defaultMessage="Downloading update..." />;
    }
    if (status === "awaitingInstall" || status === "installing") {
      return <FormattedMessage defaultMessage="Installing update..." />;
    }
    if (status === "error" && errorMessage) {
      // A failed check leaves no version to act on; a failed download or
      // install keeps the offer, so the row reports what actually went wrong.
      return availableVersion ? (
        <Box component="span">{errorMessage}</Box>
      ) : (
        <FormattedMessage defaultMessage="Could not check for updates. Check your connection and try again." />
      );
    }
    if (availableVersion) {
      return (
        <FormattedMessage
          defaultMessage="Version {version} is available."
          values={{ version: availableVersion }}
        />
      );
    }
    if (upToDateConfirmed) {
      return <FormattedMessage defaultMessage="You're up to date." />;
    }
    if (checkedAtLabel) {
      return (
        <FormattedMessage
          defaultMessage="Last checked {timestamp}."
          values={{ timestamp: checkedAtLabel }}
        />
      );
    }
    return <FormattedMessage defaultMessage="Not checked yet." />;
  })();

  const actionLabel = hasUpdate ? (
    operationActive ? (
      <FormattedMessage defaultMessage="View progress" />
    ) : (
      <FormattedMessage defaultMessage="View update" />
    )
  ) : (
    <FormattedMessage defaultMessage="Check now" />
  );

  return (
    <SettingRow
      settingKey="software_update"
      title={<FormattedMessage defaultMessage="Software update" />}
      icon={<CircleArrowUp {...settingGlyphProps} />}
      description={
        <>
          {versionLabel}.{" "}
          <Box
            component="span"
            role="status"
            sx={{
              color:
                status === "error" && !availableVersion
                  ? "error.main"
                  : "inherit",
            }}
          >
            {statusMessage}
          </Box>
        </>
      }
      control={
        <Button
          size="small"
          variant="outlined"
          onClick={handleAction}
          // A check already running is the only state that makes the control
          // inert. An update in progress switches it to "View progress", which
          // must stay clickable: it is the way back to the dialog.
          disabled={isChecking}
          aria-busy={isChecking}
          startIcon={
            isChecking ? (
              <CircularProgress size={14} color="inherit" aria-hidden="true" />
            ) : null
          }
        >
          {actionLabel}
        </Button>
      }
    />
  );
};
