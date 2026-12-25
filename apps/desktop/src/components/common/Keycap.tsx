/**
 * Source: siriwatknp/mui-treasury
 * apps/website/registry/components/keycap-01/keycap-01.tsx
 * Sized down for in-row badges (min 22 vs demo 64).
 */
import { Box, type BoxProps } from "@mui/material";
import { keycap, keycapPressed } from "../../styles/shadows";

export type KeycapProps = BoxProps<"span">;

export function Keycap({ sx, children, ...props }: KeycapProps) {
  return (
    <Box
      component="span"
      sx={[
        (theme) => ({
          minWidth: 22,
          minHeight: 22,
          // A keycap's own invariant: its box is never narrower than its label,
          // so text can never spill past the painted cap. minWidth replaces the
          // flexbox automatic minimum size, which is what makes this needed at
          // all. HotkeyBadge's flexWrap is what makes the invariant hold for
          // today's consumers, since line breaking uses hypothetical sizes and
          // never compresses a line. This keeps it true regardless, because a
          // caller can override that wrap through HotkeyBadge's sx.
          flexShrink: 0,
          px: 0.75,
          py: 0.25,
          borderRadius: 0.5,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "0.75rem",
          fontWeight: 650,
          lineHeight: 1,
          color: "text.primary",
          backgroundColor: theme.vars.palette.level1,
          boxShadow: keycap.light,
          "&:active": {
            transform: "translateY(2px)",
            boxShadow: keycapPressed.light,
          },
          ...theme.applyStyles("dark", {
            boxShadow: keycap.dark,
            "&:active": {
              transform: "translateY(2px)",
              boxShadow: keycapPressed.dark,
            },
          }),
        }),
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      {...props}
    >
      {children}
    </Box>
  );
}
