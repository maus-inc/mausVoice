import { FormattedMessage } from "react-intl";
import { ConfirmDialog } from "../common/ConfirmDialog";

export const ToneEditConfirmations = ({
  deleteOpen,
  discardOpen,
  isBusy,
  onCancelDelete,
  onDelete,
  onCancelDiscard,
  onDiscard,
}: {
  deleteOpen: boolean;
  discardOpen: boolean;
  isBusy: boolean;
  onCancelDelete: () => void;
  onDelete: () => void;
  onCancelDiscard: () => void;
  onDiscard: () => void;
}) => (
  <>
    <ConfirmDialog
      compactViewport
      focusContentOnOpen
      isOpen={deleteOpen}
      title={<FormattedMessage defaultMessage="Delete style" />}
      content={
        <FormattedMessage defaultMessage="Are you sure you want to delete this style?" />
      }
      onCancel={onCancelDelete}
      onConfirm={onDelete}
      busy={isBusy}
      confirmLabel={<FormattedMessage defaultMessage="Delete" />}
      confirmButtonProps={{ color: "error" }}
    />
    <ConfirmDialog
      compactViewport
      focusContentOnOpen
      isOpen={discardOpen}
      title={<FormattedMessage defaultMessage="Discard changes?" />}
      content={
        <FormattedMessage defaultMessage="You have unsaved changes. Closing now loses them." />
      }
      busy={isBusy}
      onCancel={onCancelDiscard}
      onConfirm={onDiscard}
      confirmLabel={<FormattedMessage defaultMessage="Discard" />}
      confirmButtonProps={{ color: "warning" }}
    />
  </>
);
