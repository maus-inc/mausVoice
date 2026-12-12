import { Alert } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { settingGlyphProps } from "./setting-row-chassis";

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
    role="status"
    icon={<TriangleAlert {...settingGlyphProps} />}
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
