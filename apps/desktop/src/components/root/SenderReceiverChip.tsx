import { ArrowOutwardRounded, SouthWestRounded } from "@mui/icons-material";
import { Chip, Stack, Tooltip } from "@mui/material";
import { useRef, useState, type ReactElement } from "react";
import { useIntl } from "react-intl";
import { useAppStore } from "../../store";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import {
  getActiveRemoteTarget,
  getRemoteReceiverStatus,
} from "../../utils/device.utils";
import { getMyUserPreferences } from "../../utils/user.utils";

const statusChipSx = {
  height: 22,
  display: { xs: "none", sm: "inline-flex" },
  "&:focus-visible": {
    outline: `${FOCUS_OUTLINE_WIDTH} solid`,
    outlineColor: "primary.main",
    outlineOffset: 2,
  },
} as const;

const RemoteStatusChip = ({
  title,
  label,
  icon,
}: {
  title: string;
  label: string;
  icon: ReactElement;
}) => {
  const chipRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      describeChild
      title={title}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={(event) => {
        if (
          event.type === "mouseleave" &&
          document.activeElement === chipRef.current
        )
          return;
        setOpen(false);
      }}
    >
      <Chip
        ref={chipRef}
        size="small"
        tabIndex={0}
        variant="outlined"
        icon={icon}
        label={label}
        sx={statusChipSx}
      />
    </Tooltip>
  );
};

export const SenderReceiverChip = () => {
  const intl = useIntl();
  const [activeRemoteTarget, remoteReceiverEnabled] = useAppStore((state) => [
    getActiveRemoteTarget(state),
    getRemoteReceiverStatus(state)?.enabled ?? false,
  ]);
  const remoteOutputEnabled = useAppStore(
    (state) => getMyUserPreferences(state)?.remoteOutputEnabled ?? false,
  );

  const showSender = remoteOutputEnabled && activeRemoteTarget;
  const showReceiver = remoteReceiverEnabled;

  if (!showSender && !showReceiver) return null;

  return (
    <Stack direction="row" spacing={0.5}>
      {showSender && (
        <RemoteStatusChip
          title={intl.formatMessage(
            { defaultMessage: "Sending to {name}" },
            { name: activeRemoteTarget.name },
          )}
          icon={<ArrowOutwardRounded />}
          label={intl.formatMessage({ defaultMessage: "Sender" })}
        />
      )}
      {showReceiver && (
        <RemoteStatusChip
          title={intl.formatMessage({
            defaultMessage: "Receiver is listening for remote transcripts",
          })}
          icon={<SouthWestRounded />}
          label={intl.formatMessage({ defaultMessage: "Receiver" })}
        />
      )}
    </Stack>
  );
};
