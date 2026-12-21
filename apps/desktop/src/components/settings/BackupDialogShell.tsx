import { Box, Dialog, DialogContent } from "@mui/material";
import { createContext, useContext, type ReactNode } from "react";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";
import { BackupStepRail } from "./BackupFlow";

const BackupTitleContext = createContext<string | undefined>(undefined);

/** A keyboard-scrollable, named body for every phase of either backup flow. */
export const BackupDialogContent = ({ children }: { children: ReactNode }) => {
  const titleId = useContext(BackupTitleContext);
  return (
    <DialogContent
      dividers
      role="region"
      aria-labelledby={titleId}
      tabIndex={0}
    >
      {children}
    </DialogContent>
  );
};

type BackupDialogShellProps = {
  open: boolean;
  onClose: () => void;
  closeDisabled: boolean;
  title: ReactNode;
  steps?: { labels: string[]; active: number };
  children: ReactNode;
};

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
      slotProps={{
        paper: {
          sx: {
            containerType: "inline-size",
            "@container (max-width: 220px)": {
              "& .MuiDialogContent-root": {
                flex: "0 0 auto",
                overflow: "visible",
              },
              "& .MuiDialogActions-root [data-backup-buttons]": {
                flexDirection: "column",
                alignItems: "stretch",
                width: "100%",
                ml: 0,
                "& > :not(style) ~ :not(style)": { ml: 0, mt: 1 },
              },
            },
            "@media (max-width: 480px) and (max-height: 500px)": {
              m: 1.5,
              width: "calc(100% - 24px)",
              maxHeight: "calc(100% - 24px)",
            },
          },
        },
      }}
    >
      <DialogTitleWithClose
        titleId={titleId}
        onClose={onClose}
        closeDisabled={closeDisabled}
        sx={{
          pb: steps ? 1 : undefined,
          "@media (max-width: 480px) and (max-height: 500px)": {
            px: 2,
            pt: 1,
            pb: 0.5,
            fontSize: "1.125rem",
            lineHeight: 1.25,
          },
        }}
      >
        {title}
      </DialogTitleWithClose>
      {steps ? (
        <Box
          sx={{
            px: 3,
            pb: 2,
            "@media (max-width: 480px) and (max-height: 500px)": {
              px: 2,
              pb: 0.5,
            },
          }}
        >
          <BackupStepRail steps={steps.labels} active={steps.active} />
        </Box>
      ) : null}
      <BackupTitleContext.Provider value={titleId}>
        {children}
      </BackupTitleContext.Provider>
    </Dialog>
  );
};
