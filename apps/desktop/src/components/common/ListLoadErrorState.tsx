import { Button, Stack, Typography } from "@mui/material";
import { ReactNode } from "react";
import { FormattedMessage } from "react-intl";

type ListLoadErrorStateProps = {
  title: ReactNode;
  onRetry: () => void;
};

/**
 * Shared error placeholder for list pages (`ScrollListPage`) when an initial
 * repository read fails. Keeps failure states distinct from settled empty
 * states and provides an explicit retry action (#406 §4).
 */
export const ListLoadErrorState = ({
  title,
  onRetry,
}: ListLoadErrorStateProps) => (
  <Stack
    role="status"
    data-testid="list-load-error-state"
    spacing={1.5}
    sx={{ alignItems: "center", px: 2 }}
  >
    <Typography variant="h6" component="h2" sx={{ textAlign: "center" }}>
      {title}
    </Typography>
    <Typography
      variant="body2"
      sx={{ color: "text.secondary", textAlign: "center" }}
    >
      <FormattedMessage defaultMessage="Try again, or restart mausVoice if the problem continues." />
    </Typography>
    <Button
      size="small"
      variant="outlined"
      onClick={onRetry}
      sx={{ textTransform: "none", borderRadius: 999 }}
    >
      <FormattedMessage defaultMessage="Try again" />
    </Button>
  </Stack>
);
