import { Stack, Typography, type StackProps } from "@mui/material";
import type { ReactNode } from "react";

export type StateMessageProps = Omit<StackProps, "children" | "title"> & {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
};

/**
 * Shared layout for the state that replaces a list or pane body once the
 * surface has settled: a heading that names the state, a sentence that
 * explains it, and at most one action. `EmptyState` and `ListLoadErrorState`
 * differ only in the action they offer, so they share this frame instead of
 * each drawing their own copy of it.
 */
export const StateMessage = ({
  title,
  description,
  action,
  sx,
  ...stackProps
}: StateMessageProps) => (
  <Stack
    spacing={1.5}
    sx={[
      { alignItems: "center", px: 2, py: 2, textAlign: "center" },
      ...(Array.isArray(sx) ? sx : [sx]),
    ]}
    {...stackProps}
  >
    <Typography variant="h6" component="h2" sx={{ fontWeight: 600 }}>
      {title}
    </Typography>
    {description ? (
      <Typography
        variant="body2"
        sx={{ color: "text.secondary", maxWidth: "46ch" }}
      >
        {description}
      </Typography>
    ) : null}
    {action}
  </Stack>
);
