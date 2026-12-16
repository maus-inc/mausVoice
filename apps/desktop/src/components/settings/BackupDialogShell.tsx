import { Box, Dialog } from "@mui/material";
import type { ReactNode } from "react";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";
import { BackupStepRail } from "./BackupFlow";

type BackupDialogShellProps = {
  open: boolean;
  onClose: () => void;
  closeDisabled: boolean;
  title: ReactNode;
  steps?: { labels: string[]; active: number };
  children: ReactNode;
};

/** The shared frame every backup flow uses so their chrome stays identical. */
export const BackupDialogShell = ({
  open,
  onClose,
  closeDisabled,
  title,
  steps,
  children,
}: BackupDialogShellProps) => {
  const titleId = useDialogTitleId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
    >
      <DialogTitleWithClose
        titleId={titleId}
        onClose={onClose}
        closeDisabled={closeDisabled}
        sx={{ pb: steps ? 1 : undefined }}
      >
        {title}
      </DialogTitleWithClose>
      {steps ? (
        <Box sx={{ px: 3, pb: 2 }}>
          <BackupStepRail steps={steps.labels} active={steps.active} />
        </Box>
      ) : null}
      {children}
    </Dialog>
  );
};
