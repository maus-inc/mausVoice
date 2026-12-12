import { IconButton, InputAdornment, TextField } from "@mui/material";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState, type Ref } from "react";
import { useIntl } from "react-intl";
import { BACKUP_MAX_PASSWORD_LENGTH } from "./backup-dialog.utils";

export type BackupPasswordFieldProps = {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  autoComplete: "new-password" | "current-password";
  label?: string;
  helperText?: string;
  error?: boolean;
  required?: boolean;
  inputRef?: Ref<HTMLInputElement>;
};

/**
 * Password entry shared by both backup flows. The reveal control is a labelled
 * toggle, so it works for someone who never sees the eye glyph.
 */
export const BackupPasswordField = ({
  value,
  onChange,
  disabled,
  autoComplete,
  label: labelProp,
  helperText,
  error,
  required = true,
  inputRef,
}: BackupPasswordFieldProps) => {
  const intl = useIntl();
  const [visible, setVisible] = useState(false);
  const label =
    labelProp ?? intl.formatMessage({ defaultMessage: "Backup password" });

  useEffect(() => {
    if (value.length === 0) setVisible(false);
  }, [value]);

  return (
    <TextField
      inputRef={inputRef}
      fullWidth
      size="small"
      label={label}
      type={visible ? "text" : "password"}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      required={required}
      autoComplete={autoComplete}
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      helperText={helperText}
      error={error}
      slotProps={{
        htmlInput: { maxLength: BACKUP_MAX_PASSWORD_LENGTH },
        input: {
          endAdornment: (
            <InputAdornment position="end">
              <IconButton
                size="small"
                edge="end"
                onClick={() => setVisible((current) => !current)}
                aria-label={
                  visible
                    ? intl.formatMessage({ defaultMessage: "Hide password" })
                    : intl.formatMessage({ defaultMessage: "Show password" })
                }
                aria-pressed={visible}
                disabled={disabled}
              >
                {visible ? (
                  <EyeOff size={18} strokeWidth={1.9} />
                ) : (
                  <Eye size={18} strokeWidth={1.9} />
                )}
              </IconButton>
            </InputAdornment>
          ),
        },
      }}
    />
  );
};
