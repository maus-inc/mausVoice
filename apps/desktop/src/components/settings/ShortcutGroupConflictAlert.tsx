import { Alert, Button, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { shortcutRetryButtonSx } from "../common/shortcut-retry.styles";

type ShortcutGroupConflictAlertProps = {
  reloading: boolean;
  reloadFailed: boolean;
  partialLanguageSave?: boolean;
  onReload: () => void;
};

export const ShortcutGroupConflictAlert = ({
  reloading,
  reloadFailed,
  partialLanguageSave = false,
  onReload,
}: ShortcutGroupConflictAlertProps) => (
  <Alert
    severity="warning"
    variant="outlined"
    data-testid="shortcut-group-conflict"
    sx={{
      flexWrap: "wrap",
      "& .MuiAlert-message": { flex: "1 1 120px" },
      "& .MuiAlert-action": { ml: "auto" },
    }}
    action={
      <Button
        color="inherit"
        size="small"
        onClick={onReload}
        disabled={reloading}
        aria-busy={reloading || undefined}
        sx={shortcutRetryButtonSx}
      >
        {reloadFailed ? (
          <FormattedMessage defaultMessage="Try again" />
        ) : (
          <FormattedMessage defaultMessage="Reload shortcuts" />
        )}
      </Button>
    }
  >
    <FormattedMessage defaultMessage="Shortcuts changed elsewhere. Reloading replaces your unsaved edits." />
    {partialLanguageSave && (
      <>
        {" "}
        <FormattedMessage defaultMessage="Some language changes may already be saved." />
      </>
    )}
    {reloadFailed && (
      <Typography variant="body2">
        <FormattedMessage defaultMessage="Could not load shortcuts" />
      </Typography>
    )}
  </Alert>
);
