import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from "@mui/material";
import { openExternalUrl } from "../../utils/open-url.utils";
import { FormattedMessage } from "react-intl";
import { useId } from "react";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import { compactDialogOrShortQuery } from "../../styles/viewport";

type GpuMigrationDialogProps = {
  open: boolean;
  onClose: () => void;
};

export const GpuMigrationDialog = ({
  open,
  onClose,
}: GpuMigrationDialogProps) => {
  const titleId = useId();
  const handleOpenDownloadPage = () => {
    openExternalUrl(
      "https://maus-inc.github.io/mausVoice/",
      "the migration guide",
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
      sx={{
        [compactDialogOrShortQuery]: {
          "& .MuiDialog-paper": {
            margin: 1.5,
            width: "calc(100% - 24px)",
            maxHeight: "calc(100% - 24px)",
          },
        },
      }}
    >
      <DialogTitle id={titleId}>
        <FormattedMessage defaultMessage="The GPU app is being deprecated" />
      </DialogTitle>
      <DialogContent
        role="region"
        aria-labelledby={titleId}
        tabIndex={0}
        sx={{
          minHeight: 0,
          "@media (max-height: 420px)": { pb: 1.5 },
          "&:focus-visible": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid`,
            outlineColor: "primary.main",
            outlineOffset: -2,
          },
        }}
      >
        <Stack spacing={2} sx={{ mt: 0.5 }}>
          <Alert severity="warning" variant="outlined">
            <FormattedMessage defaultMessage="The GPU version of mausVoice will no longer receive updates." />
          </Alert>

          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Maintaining two separate apps made it harder to ship updates and created confusion about which version to use. To simplify things, we've combined them into a single Universal app that supports both CPU and GPU devices. Please switch to the Universal app to continue receiving updates." />
          </Typography>

          <Stack component="ol" spacing={1} sx={{ pl: 2, mb: 0 }}>
            <Typography
              component="li"
              variant="body2"
              sx={{
                color: "text.secondary",
              }}
            >
              <FormattedMessage defaultMessage="Uninstall the mausVoice GPU app." />
            </Typography>
            <Typography
              component="li"
              variant="body2"
              sx={{
                color: "text.secondary",
              }}
            >
              <FormattedMessage defaultMessage="Download the new Universal app from the link below." />
            </Typography>
            <Typography
              component="li"
              variant="body2"
              sx={{
                color: "text.secondary",
              }}
            >
              <FormattedMessage defaultMessage="Install and sign in with the same account" />
            </Typography>
          </Stack>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>
          <FormattedMessage defaultMessage="Later" />
        </Button>
        <Button onClick={handleOpenDownloadPage} variant="contained">
          <FormattedMessage defaultMessage="Open download page" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
