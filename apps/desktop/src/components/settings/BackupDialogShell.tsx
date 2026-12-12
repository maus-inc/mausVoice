import { Dialog } from "@mui/material";
import type { ReactNode } from "react";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";

type BackupDialogShellProps = {
  open: boolean;
  onClose: () => void;
  closeDisabled: boolean;
  title: ReactNode;
  children: ReactNode;
};

/** The shared frame both backup flows use so their chrome stays identical. */
export const BackupDialogShell = ({
  open,
  onClose,
  closeDisabled,
  title,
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
      >
        {title}
      </DialogTitleWithClose>
      {children}
    </Dialog>
  );
};
