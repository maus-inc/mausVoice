import { Box, Button, Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { visuallyHidden } from "../../styles/a11y";

const shortcutRetryButtonSx = {
  whiteSpace: "nowrap",
  flexShrink: 0,
  "@media (any-pointer: coarse)": { minHeight: 48 },
} as const;

export const StartupError = ({
  reason,
}: {
  reason: "shortcuts" | "initialization";
}) => {
  const title =
    reason === "shortcuts" ? (
      <FormattedMessage defaultMessage="Could not load shortcuts" />
    ) : (
      <FormattedMessage defaultMessage="mausVoice is taking longer than expected to start." />
    );

  return (
    <Box
      sx={{
        width: "100%",
        height: "100%",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        px: 2,
      }}
    >
      <Stack spacing={2} sx={{ alignItems: "center", textAlign: "center" }}>
        <Typography variant="h6" component="h1">
          {title}
        </Typography>
        <Box component="span" role="alert" sx={visuallyHidden}>
          {title}
        </Box>
        <Typography variant="body2" color="text.secondary">
          <FormattedMessage defaultMessage="Try again, or restart mausVoice if the problem continues." />
        </Typography>
        {reason === "shortcuts" ? (
          <Button
            variant="contained"
            onClick={() => void loadHotkeys()}
            sx={shortcutRetryButtonSx}
          >
            <FormattedMessage defaultMessage="Try again" />
          </Button>
        ) : (
          <Button
            variant="contained"
            onClick={() => window.location.reload()}
            sx={shortcutRetryButtonSx}
          >
            <FormattedMessage defaultMessage="Reload app" />
          </Button>
        )}
      </Stack>
    </Box>
  );
};
