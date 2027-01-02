import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  Stack,
  Typography,
} from "@mui/material";
import { FormattedMessage } from "react-intl";
import { produceAppState, useAppStore } from "../../store";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";
import { AudioTransmissionDisclosure } from "./AudioTransmissionDisclosure";
import { AITranscriptionConfiguration } from "./AITranscriptionConfiguration";

export const AITranscriptionDialog = () => {
  const titleId = useDialogTitleId();
  const open = useAppStore((state) => state.settings.aiTranscriptionDialogOpen);

  const closeDialog = () => {
    produceAppState((draft) => {
      draft.settings.aiTranscriptionDialogOpen = false;
    });
  };

  return (
    <Dialog
      open={open}
      onClose={closeDialog}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
    >
      <DialogTitleWithClose onClose={closeDialog} titleId={titleId}>
        <FormattedMessage defaultMessage="AI transcription" />
      </DialogTitleWithClose>
      <DialogContent dividers>
        <Stack
          spacing={3}
          sx={{
            alignItems: "flex-start",
          }}
        >
          <Typography
            variant="body1"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Decide how mausVoice should transcribe your recordings, locally on your machine or through a connected provider." />
          </Typography>
          <AITranscriptionConfiguration />
          <AudioTransmissionDisclosure />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={closeDialog}>
          <FormattedMessage defaultMessage="Done" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
