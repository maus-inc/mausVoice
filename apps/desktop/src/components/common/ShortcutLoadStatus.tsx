import { Button, Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { loadHotkeys } from "../../actions/hotkey.actions";
import type { AppState } from "../../state/app.state";
import { shortcutRetryButtonSx } from "./shortcut-retry.styles";

/** A non-ready snapshot must not look like an active default shortcut. */
export const ShortcutLoadStatus = ({
  status,
}: {
  status: AppState["settings"]["hotkeysStatus"];
}) => {
  if (status === "success") return null;
  return (
    <Stack
      direction="row"
      spacing={1}
      useFlexGap
      sx={{ alignItems: "center", flexWrap: "wrap" }}
    >
      <Typography variant="body2" color="text.secondary" role="status">
        {status === "error" ? (
          <FormattedMessage defaultMessage="Could not load shortcuts" />
        ) : (
          <FormattedMessage defaultMessage="Loading shortcuts" />
        )}
      </Typography>
      {status === "error" && (
        <Button
          size="small"
          onClick={() => void loadHotkeys()}
          sx={shortcutRetryButtonSx}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      )}
    </Stack>
  );
};
