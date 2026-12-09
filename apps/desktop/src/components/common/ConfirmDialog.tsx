import {
  Button,
  ButtonProps,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
} from "@mui/material";
import { useForkRef } from "@mui/material/utils";
import { ReactNode, useId, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { BusyButtonLabel } from "./BusyButtonLabel";

export type ConfirmDialogProps = {
  isOpen: boolean;
  title: ReactNode;
  content: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
  confirmButtonProps?: ButtonProps;
  cancelButtonProps?: ButtonProps;
  destructive?: boolean;
  busy?: boolean;
  /** Called after the closing transition, when focus has returned. */
  onExited?: () => void;
  /**
   * Names the progress indicator shown while `busy`. A string because it lands
   * in `aria-label`; `FormattedMessage` would render a node there.
   */
  busyLabel?: string;
};

type DialogActionsRowProps = Pick<
  ConfirmDialogProps,
  | "onCancel"
  | "onConfirm"
  | "confirmLabel"
  | "cancelLabel"
  | "confirmButtonProps"
  | "cancelButtonProps"
  | "destructive"
  | "busy"
  | "busyLabel"
>;

const DialogActionsRow = ({
  onCancel,
  onConfirm,
  confirmLabel,
  cancelLabel,
  confirmButtonProps,
  cancelButtonProps,
  destructive,
  busy,
  busyLabel,
}: DialogActionsRowProps) => {
  const intl = useIntl();
  const confirmContent = confirmLabel ?? (
    <FormattedMessage defaultMessage="Confirm" />
  );
  const cancelContent = cancelLabel ?? (
    <FormattedMessage defaultMessage="Cancel" />
  );
  const progressLabel =
    busyLabel ?? intl.formatMessage({ defaultMessage: "Working" });

  return (
    <DialogActions sx={{ px: 3, pb: 2 }}>
      <Button
        variant="text"
        onClick={onCancel}
        {...cancelButtonProps}
        disabled={busy || cancelButtonProps?.disabled}
      >
        {cancelContent}
      </Button>
      <Button
        variant="contained"
        color={destructive ? "error" : "primary"}
        onClick={onConfirm}
        {...confirmButtonProps}
        disabled={busy || confirmButtonProps?.disabled}
        // The label stays in the DOM while the button is busy. Replacing it
        // with a bare spinner left the button with no accessible name at all,
        // so a screen reader announced an unlabelled disabled control and the
        // user could not tell what is being confirmed. `aria-busy` and the
        // named progressbar carry the in-flight state instead.
        aria-busy={busy || undefined}
      >
        {busy ? (
          <BusyButtonLabel label={progressLabel}>
            {confirmContent}
          </BusyButtonLabel>
        ) : (
          confirmContent
        )}
      </Button>
    </DialogActions>
  );
};

export const ConfirmDialog = ({
  isOpen,
  title,
  content,
  onCancel,
  onConfirm,
  confirmLabel,
  cancelLabel,
  confirmButtonProps,
  cancelButtonProps,
  destructive,
  busy,
  busyLabel,
  onExited,
}: ConfirmDialogProps) => {
  const titleId = useId();
  const contentId = useId();
  const paperRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const mergedCancelRef = useForkRef(cancelRef, cancelButtonProps?.ref);

  return (
    <Dialog
      open={isOpen}
      onClose={busy ? undefined : onCancel}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={contentId}
      slotProps={{
        paper: { ref: paperRef },
        transition: {
          onExited,
          onEntered: () => {
            // Honor the requested safe action if the focus trap took the paper,
            // without overriding a control the user selected during entry.
            if (
              cancelButtonProps?.autoFocus &&
              !busy &&
              !cancelButtonProps.disabled &&
              document.activeElement === paperRef.current
            ) {
              cancelRef.current?.focus();
            }
          },
        },
      }}
    >
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <DialogContent dividers>
        <DialogContentText id={contentId}>{content}</DialogContentText>
      </DialogContent>
      <DialogActionsRow
        onCancel={onCancel}
        onConfirm={onConfirm}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        confirmButtonProps={confirmButtonProps}
        cancelButtonProps={{ ...cancelButtonProps, ref: mergedCancelRef }}
        destructive={destructive}
        busy={busy}
        busyLabel={busyLabel}
      />
    </Dialog>
  );
};
