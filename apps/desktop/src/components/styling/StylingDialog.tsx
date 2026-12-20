import { Edit, PublicOutlined } from "@mui/icons-material";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { getRec } from "@maus-inc/utilities";
import { FormattedMessage, useIntl } from "react-intl";
import { openToneEditorDialog } from "../../actions/tone.actions";
import { produceAppState, useAppStore } from "../../store";
import { isToneReadOnly } from "../../utils/tone.utils";

const closeStylingDialog = () => {
  produceAppState((draft) => {
    draft.tones.viewingToneOpen = false;
  });
};

export const StylingDialog = () => {
  const intl = useIntl();
  const viewingToneId = useAppStore((state) => state.tones.viewingToneId);
  const tone = useAppStore((state) =>
    viewingToneId ? getRec(state.toneById, viewingToneId) : null,
  );
  const isOpen = useAppStore((state) => state.tones.viewingToneOpen);

  const isGlobal = tone?.isGlobal === true;
  const readOnly = tone ? isToneReadOnly(tone) : false;

  const handleEdit = () => {
    if (!viewingToneId) return;
    closeStylingDialog();
    openToneEditorDialog({ mode: "edit", toneId: viewingToneId });
  };

  return (
    <Dialog open={isOpen} onClose={closeStylingDialog} maxWidth="sm" fullWidth>
      <DialogTitle>
        <Stack
          direction="row"
          sx={{
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          {tone?.name}
          <Stack
            direction="row"
            spacing={0.5}
            sx={{
              alignItems: "center",
            }}
          >
            {isGlobal && (
              <Tooltip
                disableInteractive
                title={
                  <FormattedMessage defaultMessage="This style is managed by your organization." />
                }
              >
                <PublicOutlined fontSize="small" color="disabled" />
              </Tooltip>
            )}
            {!readOnly && (
              <Tooltip
                disableInteractive
                title={<FormattedMessage defaultMessage="Edit style" />}
              >
                <IconButton
                  size="small"
                  aria-label={intl.formatMessage({
                    defaultMessage: "Edit style",
                  })}
                  onClick={handleEdit}
                >
                  <Edit fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        </Stack>
      </DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>
          {tone?.promptTemplate}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="text" onClick={closeStylingDialog}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
