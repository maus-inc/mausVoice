import { Box } from "@mui/material";
import type { ReactNode } from "react";

/**
 * A quiet card for a statement that explains the mode around it, rather than a
 * control. It carries the same face as the settings cards beside it, so the
 * sentence does not float between controls, and no heading level of its own.
 */
export const SettingsNoticeCard = ({
  icon,
  children,
}: {
  icon?: ReactNode;
  children: ReactNode;
}) => (
  <Box
    sx={{
      display: "flex",
      alignItems: "flex-start",
      gap: 1.5,
      p: 2,
      border: 1,
      borderColor: "divider",
      borderRadius: 1,
      bgcolor: "level1",
    }}
  >
    {icon && (
      <Box sx={{ color: "text.secondary", display: "flex", pt: 0.25 }}>
        {icon}
      </Box>
    )}
    {children}
  </Box>
);
