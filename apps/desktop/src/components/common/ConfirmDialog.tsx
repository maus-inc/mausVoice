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
import {
  type MouseEventHandler,
  type ReactNode,
  useId,
  useRef,
  type Ref,
} from "react";
import type { SxProps, Theme } from "@mui/material/styles";
import { FormattedMessage, useIntl } from "react-intl";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import { BusyButtonLabel } from "./BusyButtonLabel";
import {
  compactDialogContainerQuery,
  compactDialogQuery,
} from "../../styles/viewport";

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
  /** Use a viewport-bounded layout for confirmations in narrow viewports. */
  compactViewport?: boolean;
  /** Make a long explanation focusable and focus it when the dialog opens. */
  focusContentOnOpen?: boolean;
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

const isActionUnavailable = (busy: boolean | undefined, props?: ButtonProps) =>
  busy ||
  props?.["aria-disabled"] === true ||
  props?.["aria-disabled"] === "true";

const unavailableFocusSx = {
  '&[aria-disabled="true"]:focus-visible, &[aria-disabled="true"].Mui-focusVisible':
    {
      outline: `${FOCUS_OUTLINE_WIDTH} solid`,
      outlineColor: "primary.main",
      outlineOffset: 2,
    },
} as const;

const guardedAction =
  (
    busy: boolean | undefined,
    props: ButtonProps | undefined,
    action: () => void,
  ): MouseEventHandler<HTMLButtonElement> =>
  (event) => {
    if (isActionUnavailable(busy, props)) return;
    if (props?.onClick) props.onClick(event);
    else action();
  };

const unavailableStyle = (
  sx: SxProps<Theme> | undefined,
  contained: boolean,
): SxProps<Theme> => [
  ...(Array.isArray(sx) ? sx : [sx ?? {}]),
  contained
    ? {
        '&[aria-disabled="true"]': {
          color: "action.disabled",
          backgroundColor: "action.disabledBackground",
          boxShadow: "none",
          "&:hover": { backgroundColor: "action.disabledBackground" },
        },
      }
    : { '&[aria-disabled="true"]': { color: "action.disabled" } },
  unavailableFocusSx,
];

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
        {...cancelButtonProps}
        onClick={guardedAction(busy, cancelButtonProps, onCancel)}
        aria-disabled={
          busy || cancelButtonProps?.["aria-disabled"] || undefined
        }
        sx={unavailableStyle(cancelButtonProps?.sx, false)}
      >
        {cancelContent}
      </Button>
      <Button
        variant="contained"
        color={destructive ? "error" : "primary"}
        {...confirmButtonProps}
        onClick={guardedAction(busy, confirmButtonProps, onConfirm)}
        aria-disabled={
          busy || confirmButtonProps?.["aria-disabled"] || undefined
        }
        sx={unavailableStyle(confirmButtonProps?.sx, true)}
        // Keep the action focusable while busy; the handler above blocks it.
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

const compactPaperSx: SxProps<Theme> = {
  containerType: "inline-size",
  [compactDialogQuery]: {
    m: 1.5,
    width: "calc(100% - 24px)",
    maxHeight: "calc(100% - 24px)",
  },
  [compactDialogContainerQuery]: {
    "& .MuiDialogTitle-root": {
      flexShrink: 0,
      px: 1.5,
      py: 1,
      fontSize: "1rem",
      lineHeight: 1.25,
      overflowWrap: "anywhere",
    },
    "& .MuiDialogContent-root": {
      flex: "1 1 auto",
      minHeight: 0,
      overflowY: "auto",
      px: 1.5,
      py: 1,
      overflowWrap: "anywhere",
      "& .MuiDialogContentText-root": {
        fontSize: "0.875rem",
        lineHeight: 1.4,
      },
    },
    "& .MuiDialogActions-root": {
      flex: "0 0 auto",
      flexDirection: "column",
      alignItems: "stretch",
      gap: 0.25,
      px: 1.5,
      py: 0.25,
      "& > :not(style) ~ :not(style)": { ml: 0 },
      "& .MuiButton-root": {
        minWidth: 0,
        minHeight: "28px",
        px: 0.75,
        py: 0.25,
        fontSize: "0.8125rem",
        whiteSpace: "normal",
        overflowWrap: "anywhere",
      },
    },
  },
};

const dialogCloseHandler = (busy: boolean | undefined, onCancel: () => void) =>
  busy ? undefined : onCancel;

const dialogPaperStyle = (compactViewport: boolean) =>
  compactViewport ? compactPaperSx : undefined;

const focusOnDialogEntry = (
  paper: HTMLElement | null,
  content: HTMLElement | null,
  cancel: HTMLButtonElement | null,
  focusContent: boolean,
  focusCancel: boolean,
) => {
  if (document.activeElement !== paper) return;
  if (focusContent) content?.focus({ preventScroll: true });
  else if (focusCancel) cancel?.focus();
};

const ConfirmationContent = ({
  children,
  contentRef,
  titleId,
  contentId,
  focusContentOnOpen,
}: {
  children: ReactNode;
  contentRef: Ref<HTMLDivElement>;
  titleId: string;
  contentId: string;
  focusContentOnOpen: boolean;
}) => (
  <DialogContent
    ref={contentRef}
    dividers
    tabIndex={focusContentOnOpen ? 0 : undefined}
    role={focusContentOnOpen ? "region" : undefined}
    aria-labelledby={focusContentOnOpen ? titleId : undefined}
    aria-describedby={focusContentOnOpen ? contentId : undefined}
    sx={
      focusContentOnOpen
        ? {
            "&:focus-visible": {
              outline: `${FOCUS_OUTLINE_WIDTH} solid`,
              outlineColor: "primary.main",
              outlineOffset: -2,
            },
          }
        : undefined
    }
  >
    <DialogContentText id={contentId}>{children}</DialogContentText>
  </DialogContent>
);

const useConfirmationFocus = (
  focusContentOnOpen: boolean,
  busy: boolean | undefined,
  cancelButtonProps: ButtonProps | undefined,
) => {
  const paperRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const mergedCancelRef = useForkRef(cancelRef, cancelButtonProps?.ref);
  const onEntered = () => {
    // Do not override a control the user selected during entry.
    focusOnDialogEntry(
      paperRef.current,
      contentRef.current,
      cancelRef.current,
      focusContentOnOpen,
      Boolean(
        cancelButtonProps?.autoFocus && !busy && !cancelButtonProps.disabled,
      ),
    );
  };
  return { paperRef, contentRef, mergedCancelRef, onEntered };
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
  compactViewport = false,
  focusContentOnOpen = false,
}: ConfirmDialogProps) => {
  const titleId = useId();
  const contentId = useId();
  const { paperRef, contentRef, mergedCancelRef, onEntered } =
    useConfirmationFocus(focusContentOnOpen, busy, cancelButtonProps);

  return (
    <Dialog
      open={isOpen}
      onClose={dialogCloseHandler(busy, onCancel)}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      aria-describedby={contentId}
      slotProps={{
        paper: {
          ref: paperRef,
          sx: dialogPaperStyle(compactViewport),
        },
        transition: {
          onExited,
          onEntered,
        },
      }}
    >
      <DialogTitle id={titleId}>{title}</DialogTitle>
      <ConfirmationContent
        contentRef={contentRef}
        titleId={titleId}
        contentId={contentId}
        focusContentOnOpen={focusContentOnOpen}
      >
        {content}
      </ConfirmationContent>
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
