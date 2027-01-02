import { X } from "lucide-react";
import {
  Box,
  DialogTitle,
  IconButton,
  type SxProps,
  type Theme,
} from "@mui/material";
import type { SystemStyleObject } from "@mui/system";
import type { ReactNode } from "react";
import { useId } from "react";
import { useIntl } from "react-intl";
import {
  compactDialogQuery,
  compactDialogTightQuery,
} from "../../styles/viewport";

type DialogTitleWithCloseProps = {
  onClose: () => void;
  children: ReactNode;
  closeDisabled?: boolean;
  sx?: SxProps<Theme>;
  /**
   * ID for the title element, to be handed to the enclosing `Dialog`'s
   * `aria-labelledby`.
   *
   * A `DialogTitle` is not automatically the dialog's accessible name: without
   * `aria-labelledby` on the `Dialog`, assistive technology announces an unnamed
   * dialog and the user cannot tell which one just opened. `useDialogTitleId`
   * generates the id so each call site wires the two halves together.
   */
  titleId?: string;
};

export const useDialogTitleId = (): string => useId();

/**
 * Title metrics the settings dialogs use while they fill a compact window, so a
 * long title keeps its close button reachable at both compact heights.
 */
export const compactDialogTitleSx: SystemStyleObject<Theme> = {
  [compactDialogQuery]: {
    px: 2,
    pt: 1,
    pb: 0.5,
    fontSize: (theme: Theme) => theme.typography.titleMedium?.fontSize ?? 17,
    lineHeight: (theme: Theme) =>
      theme.typography.titleMedium?.lineHeight ?? 1.35,
  },
  [compactDialogTightQuery]: {
    px: 1.5,
    pt: 0.5,
    pb: 0.5,
    fontSize: (theme: Theme) => theme.typography.titleSmall?.fontSize ?? 15,
    lineHeight: (theme: Theme) =>
      theme.typography.titleSmall?.lineHeight ?? 1.35,
  },
};

export const DialogTitleWithClose = ({
  onClose,
  children,
  titleId,
  closeDisabled,
  sx,
}: DialogTitleWithCloseProps) => {
  const intl = useIntl();
  const generatedId = useId();
  const labelId = titleId ?? generatedId;
  return (
    <DialogTitle
      id={`${labelId}-container`}
      sx={[
        { display: "flex", alignItems: "center", gap: 1 },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box
        component="span"
        id={labelId}
        sx={{
          display: "inline-flex",
          alignItems: "center",
          gap: 1,
          minWidth: 0,
        }}
      >
        {children}
      </Box>
      <IconButton
        onClick={onClose}
        size="small"
        disabled={closeDisabled}
        sx={{ ml: "auto" }}
        aria-label={intl.formatMessage({ defaultMessage: "Close" })}
      >
        <X size={16} strokeWidth={2} />
      </IconButton>
    </DialogTitle>
  );
};
