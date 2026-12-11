import { Alert } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import type { ReactNode } from "react";

type BackupWarningAlertProps = {
  children: ReactNode;
  sx?: SxProps<Theme>;
};

export const BackupWarningAlert = ({
  children,
  sx,
}: BackupWarningAlertProps) => (
  <Alert
    severity="warning"
    variant="outlined"
    sx={[
      {
        "&.MuiAlert-root": {
          backgroundColor: "transparent",
          border: "1px dashed",
          borderColor:
            "color-mix(in srgb, var(--app-palette-warning-main) 55%, transparent)",
          boxShadow: "none",
        },
      },
      ...(Array.isArray(sx) ? sx : sx ? [sx] : []),
    ]}
  >
    {children}
  </Alert>
);
