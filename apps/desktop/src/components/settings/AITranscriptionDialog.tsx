import { X } from "lucide-react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Typography,
} from "@mui/material";
import { FormattedMessage } from "react-intl";
import { produceAppState, useAppStore } from "../../store";
import { AudioTransmissionDisclosure } from "./AudioTransmissionDisclosure";
import { AITranscriptionConfiguration } from "./AITranscriptionConfiguration";

export const AITranscriptionDialog = () => {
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
      maxWidth="md"
      fullWidth
      slotProps={{ paper: { sx: { maxWidth: 795 } } }}
    >
      <DialogTitle sx={{ display: "flex", alignItems: "center", px: 5 }}>
        <FormattedMessage defaultMessage="AI transcription" />
        <IconButton
          aria-label="Close"
          onClick={closeDialog}
          size="small"
          sx={{ ml: "auto" }}
        >
          <X size={20} strokeWidth={1.9} />
        </IconButton>
      </DialogTitle>
      {/* The board draws its 713 px row inside a 795 px paper, and the paper border takes the other 2 px. */}
      <DialogContent dividers sx={{ px: 5 }}>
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
      <DialogActions sx={{ px: 5 }}>
        <Button onClick={closeDialog}>
          <FormattedMessage defaultMessage="Done" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
