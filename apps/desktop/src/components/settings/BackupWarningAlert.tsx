import { Alert } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

type BackupWarningAlertProps = {
  children: ReactNode;
  sx?: SxProps<Theme>;
};

const toSxArray = (sx?: SxProps<Theme>) => {
  if (Array.isArray(sx)) return sx;
  if (sx) return [sx];
  return [];
};

export const BackupWarningAlert = ({
  children,
  sx,
}: BackupWarningAlertProps) => (
  <Alert
    severity="warning"
    variant="outlined"
    icon={<TriangleAlert size={22} strokeWidth={1.9} />}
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
      ...toSxArray(sx),
    ]}
  >
    {children}
  </Alert>
);
