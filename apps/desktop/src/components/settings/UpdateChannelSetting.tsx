import type { UpdateChannel } from "@maus-inc/types";
import { Box } from "@mui/material";
import { FormattedMessage, useIntl } from "react-intl";
import { useEffect, useRef, useState } from "react";
import { setUpdateChannel } from "../../actions/user.actions";
import { getAppState, useAppStore } from "../../store";
import { getMyUserPreferences } from "../../utils/user.utils";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { SegmentedControl } from "../common/SegmentedControl";
import { GitBranch } from "lucide-react";
import { SettingRow } from "./SettingRow";
import { settingGlyphProps } from "./setting-row-chassis";

const BetaChannelExplanation = ({
  updateStatus,
}: {
  updateStatus: "downloading" | "installing" | null;
}) => (
  <>
    <FormattedMessage defaultMessage="Beta builds arrive earlier but may carry rough edges. Returning to stable can wait until a newer stable release passes your beta version." />
    {updateStatus && (
      <Box component="span" role="status" sx={{ display: "block", mt: 1 }}>
        {updateStatus === "downloading" ? (
          <FormattedMessage defaultMessage="Downloading update..." />
        ) : (
          <FormattedMessage defaultMessage="Installing update..." />
        )}
      </Box>
    )}
  </>
);

// Restore to the selected tab only when the original opener became disabled.
// Do not override another control the user focused while the dialog was closing.
const useChannelFocusReturn = () => {
  const channelControlRef = useRef<HTMLDivElement>(null);
  const restoreSelectedTab = useRef(false);
  const focusFrame = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    },
    [],
  );

  const restoreFocusAfterCancel = () => {
    if (!restoreSelectedTab.current) return;
    // MUI's focus trap restores its opener as the exited dialog unmounts,
    // after onExited. Wait until that cleanup has had a chance to run.
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;
      const shouldRestore = restoreSelectedTab.current;
      restoreSelectedTab.current = false;
      const active = document.activeElement;
      const strandedOnDisabledTab =
        active instanceof HTMLButtonElement &&
        active.disabled &&
        channelControlRef.current?.contains(active);
      if (
        !shouldRestore ||
        (active !== document.body && !strandedOnDisabledTab)
      )
        return;
      channelControlRef.current
        ?.querySelector<HTMLElement>(
          '[role="tab"][aria-selected="true"]:not(:disabled)',
        )
        ?.focus();
    });
  };

  return { channelControlRef, restoreSelectedTab, restoreFocusAfterCancel };
};

export const UpdateChannelSetting = () => {
  const intl = useIntl();
  const channel = useAppStore(
    (state) => getMyUserPreferences(state)?.updateChannel ?? "stable",
  );
  const [pendingBeta, setPendingBeta] = useState(false);
  const { channelControlRef, restoreSelectedTab, restoreFocusAfterCancel } =
    useChannelFocusReturn();

  const [changing, setChanging] = useState(false);
  const changingRef = useRef(false);
  const updateStatus = useAppStore((state) => state.updater.status);
  const installing =
    updateStatus === "downloading" || updateStatus === "installing";
  const disabled = changing || installing;
  const installInProgress = () => {
    const status = getAppState().updater.status;
    return status === "downloading" || status === "installing";
  };
  const applyChannel = async (next: UpdateChannel) => {
    if (changingRef.current || installInProgress()) return;
    changingRef.current = true;
    setChanging(true);
    try {
      await setUpdateChannel(next);
    } catch {
      // The preference action already displayed its localized storage error.
    } finally {
      changingRef.current = false;
      setChanging(false);
    }
  };

  const handleChange = (next: UpdateChannel) => {
    if (changingRef.current || installInProgress()) return;
    if (next === "beta") {
      restoreSelectedTab.current = false;
      setPendingBeta(true);
      return;
    }
    void applyChannel(next);
  };

  const handleConfirmBeta = () => {
    if (changingRef.current || installInProgress()) return;
    // A pending save also disables the unselected opener until it settles.
    restoreSelectedTab.current = true;
    setPendingBeta(false);
    void applyChannel("beta");
  };

  const handleCancelBeta = () => {
    // The opener becomes disabled if an installation starts while the
    // confirmation is open. MUI cannot restore focus to a disabled tab.
    restoreSelectedTab.current = installInProgress();
    setPendingBeta(false);
  };

  return (
    <>
      <SettingRow
        settingKey="update_channel"
        title={<FormattedMessage defaultMessage="Update channel" />}
        icon={<GitBranch {...settingGlyphProps} />}
        description={
          <FormattedMessage defaultMessage="Stable ships tested releases. Beta offers prereleases early and may wait for a newer stable before switching back." />
        }
        control={
          <SegmentedControl<UpdateChannel>
            containerRef={channelControlRef}
            value={channel}
            onChange={handleChange}
            // Only the option the user is not on is disabled while a change or
            // an install is in flight. Disabling both left `SegmentedControl`
            // with no enabled option, and it falls back to the first tab, so a
            // beta user watched the control jump to "Stable" for the duration
            // of a download. `handleChange` still refuses the change, so the
            // persisted option stays selectable and the state cannot move.
            options={[
              {
                value: "stable",
                disabled: disabled && channel !== "stable",
                label: intl.formatMessage({
                  defaultMessage: "Stable",
                }),
              },
              {
                value: "beta",
                disabled: disabled && channel !== "beta",
                label: intl.formatMessage({
                  defaultMessage: "Beta",
                }),
              },
            ]}
            ariaLabel={intl.formatMessage({
              defaultMessage: "Update channel",
            })}
          />
        }
      />

      <ConfirmDialog
        compactViewport
        focusContentOnOpen
        isOpen={pendingBeta}
        confirmButtonProps={{ "aria-disabled": disabled || undefined }}
        title={<FormattedMessage defaultMessage="Join the beta channel?" />}
        content={
          <BetaChannelExplanation
            updateStatus={installing ? updateStatus : null}
          />
        }
        onCancel={handleCancelBeta}
        onExited={restoreFocusAfterCancel}
        onConfirm={handleConfirmBeta}
        confirmLabel={<FormattedMessage defaultMessage="Join beta" />}
      />
    </>
  );
};
