import {
  Box,
  Button,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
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
 * A switch row inside a dialog.
 *
 * It keeps the label, description and control on one line without borrowing the
 * settings-page card. The whole label is clickable, so the switch is not the
 * only target.
 */
export const BackupOptionRow = ({
  title,
  description,
  checked,
  onChange,
  disabled,
}: {
  title: ReactNode;
  description: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) => (
  <FormControlLabel
    control={
      <Switch
        size="small"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
      />
    }
    label={
      <Box>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        <Typography
          variant="caption"
          component="span"
          sx={{ display: "block", mt: 0.5, color: "text.secondary" }}
        >
          {description}
        </Typography>
      </Box>
    }
    labelPlacement="start"
    sx={{
      m: 0,
      width: "100%",
      justifyContent: "space-between",
      alignItems: "flex-start",
      gap: 2,
      py: 1.25,
      borderTop: 1,
      borderColor: "divider",
      "& .MuiFormControlLabel-label": { flex: 1 },
    }}
  />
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
