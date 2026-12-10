import { Box, Button, Stack, TextField, Typography } from "@mui/material";
import type { ReactNode } from "react";

type BackupFileFieldProps = {
  label: string;
  placeholder: string;
  value: string;
  chooseLabel: ReactNode;
  onChoose: () => void;
  disabled?: boolean;
};

/**
 * The read-only path row shared by both backup flows.
 *
 * The button stays beside the field rather than inside it: a picker opens a
 * native dialog, and an adornment icon hides that consequence behind a glyph.
 */
export const BackupFileField = ({
  label,
  placeholder,
  value,
  chooseLabel,
  onChoose,
  disabled,
}: BackupFileFieldProps) => (
  <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
    <TextField
      fullWidth
      size="small"
      label={label}
      value={value}
      placeholder={placeholder}
      slotProps={{ htmlInput: { readOnly: true } }}
    />
    <Button
      variant="outlined"
      onClick={onChoose}
      disabled={disabled}
      sx={{ flexShrink: 0 }}
    >
      {chooseLabel}
    </Button>
  </Stack>
);

/**
 * A titled group inside a backup dialog.
 *
 * The dialog is one task with three decisions, so each decision gets a heading
 * and the fields that answer it. Without the headings the file picker, the
 * options and the password read as one undifferentiated form.
 */
export const BackupDialogSection = ({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) => (
  <Stack spacing={1.5}>
    <Box>
      <Typography variant="subtitle2" component="h3" sx={{ fontWeight: 700 }}>
        {title}
      </Typography>
      {description ? (
        <Typography
          variant="caption"
          component="p"
          sx={{ display: "block", mt: 0.5, color: "text.secondary" }}
        >
          {description}
        </Typography>
      ) : null}
    </Box>
    {children}
  </Stack>
);

/**
 * A quiet note inside a dialog, for a fact the person needs before acting but
 * that does not deserve an alert's colour or border.
 */
export const BackupInlineNote = ({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) => (
  <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start" }}>
    <Box
      aria-hidden
      sx={{
        display: "flex",
        flexShrink: 0,
        mt: "2px",
        color: "text.secondary",
      }}
    >
      {icon}
    </Box>
    <Typography variant="body2" sx={{ color: "text.secondary" }}>
      {children}
    </Typography>
  </Stack>
);
