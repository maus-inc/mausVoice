import { DeleteForeverOutlined } from "@mui/icons-material";
import SaveIcon from "@mui/icons-material/Save";
import { Button, DialogActions } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { BusyButtonLabel } from "../common/BusyButtonLabel";

const DeleteToneButton = ({
  isBusy,
  onDelete,
}: {
  isBusy: boolean;
  onDelete: () => void;
}) => (
  <Button
    variant="text"
    onClick={onDelete}
    disabled={isBusy}
    color="warning"
    sx={{ mr: "auto" }}
    startIcon={<DeleteForeverOutlined />}
  >
    <FormattedMessage defaultMessage="Delete" />
  </Button>
);

const SaveToneButton = ({
  isBusy,
  isSaving,
  canSave,
  onSave,
}: {
  isBusy: boolean;
  isSaving: boolean;
  canSave: boolean;
  onSave: () => void;
}) => (
  <Button
    variant="contained"
    startIcon={isSaving ? undefined : <SaveIcon />}
    onClick={onSave}
    disabled={isBusy || !canSave}
    aria-busy={isSaving || undefined}
  >
    {isSaving ? (
      <BusyButtonLabel>
        <FormattedMessage defaultMessage="Save changes" />
      </BusyButtonLabel>
    ) : (
      <FormattedMessage defaultMessage="Save changes" />
    )}
  </Button>
);

export const ToneEditActions = ({
  readOnly,
  isBusy,
  isSaving = false,
  canSave,
  onDelete,
  onClose,
  onSave,
}: {
  readOnly: boolean;
  isBusy: boolean;
  isSaving?: boolean;
  canSave: boolean;
  onDelete: () => void;
  onClose: () => void;
  onSave: () => void;
}) => (
  <DialogActions sx={{ px: 3, pb: 2 }}>
    {!readOnly && <DeleteToneButton isBusy={isBusy} onDelete={onDelete} />}
    <Button variant="text" onClick={onClose} disabled={isBusy}>
      <FormattedMessage defaultMessage="Cancel" />
    </Button>
    <SaveToneButton
      isBusy={isBusy}
      isSaving={isSaving}
      canSave={canSave}
      onSave={onSave}
    />
  </DialogActions>
);
