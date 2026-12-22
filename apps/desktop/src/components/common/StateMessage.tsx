import { Box, Stack, Typography, type StackProps } from "@mui/material";
import type { ReactNode } from "react";

export type StateMessageDensity = "page" | "compact";

export type StateMessageProps = Omit<StackProps, "children" | "title"> & {
  /** Decorative figure above the title. `EmptyStateArt` supplies the set. */
  art?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /**
   * `page` fills a routed page body with an `h2` and page spacing. `compact`
   * fits a narrow panel or a rail, where a display heading would shout.
   */
  density?: StateMessageDensity;
};

const densitySx = (density: StateMessageDensity) =>
  density === "compact"
    ? { px: 1.5, py: 0, spacing: 0.75 }
    : { px: 2, py: 2, spacing: 1.5 };

/**
 * Shared layout for the state that replaces a list or pane body once the
 * surface has settled: a heading that names the state, a sentence that
 * explains it, and at most one action. `EmptyState` and `ListLoadErrorState`
 * differ only in the action they offer, so they share this frame instead of
 * each drawing their own copy of it.
 */
export const StateMessage = ({
  art,
  title,
  description,
  action,
  density = "page",
  sx,
  ...stackProps
}: StateMessageProps) => {
  const { px, py, spacing } = densitySx(density);
  return (
    <Stack
      data-state-message=""
      data-density={density}
      spacing={spacing}
      sx={[
        { alignItems: "center", px, py, textAlign: "center" },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
      {...stackProps}
    >
      {art}
      {density === "compact" ? (
        <Typography component="p" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
      ) : (
        <Typography variant="h6" component="h2" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
      )}
      {description ? (
        <Box
          sx={{
            typography: "body2",
            color: "text.secondary",
            maxWidth: density === "compact" ? "none" : "46ch",
          }}
        >
          {description}
        </Box>
      ) : null}
      {action}
    </Stack>
  );
};
