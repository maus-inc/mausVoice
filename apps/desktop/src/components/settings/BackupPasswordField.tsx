import { IconButton, InputAdornment, TextField } from "@mui/material";
import { Eye, EyeOff } from "lucide-react";
import type { Ref } from "react";
import { useIntl } from "react-intl";
import { clampBackupPassword } from "./backup-dialog.utils";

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
  visible: boolean;
  onVisibleChange: (visible: boolean) => void;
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
  visible,
  onVisibleChange,
}: BackupPasswordFieldProps) => {
  const intl = useIntl();
  const label =
    labelProp ?? intl.formatMessage({ defaultMessage: "Backup password" });

  return (
    <TextField
      inputRef={inputRef}
      fullWidth
      size="small"
      label={label}
      type={visible ? "text" : "password"}
      value={value}
      onChange={(event) => {
        const next = clampBackupPassword(event.target.value);
        if (next.length === 0 && visible) onVisibleChange(false);
        onChange(next);
      }}
      disabled={disabled}
      required={required}
      autoComplete={autoComplete}
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      helperText={helperText}
      error={error}
      slotProps={{
        input: {
          // Edge and WebView2 draw their own reveal control inside a password
          // input. This field already has one, so the native glyph is hidden
          // rather than shown beside it.
          sx: { "& input::-ms-reveal": { display: "none" } },
          endAdornment: (
            <InputAdornment position="end">
              <IconButton
                size="small"
                edge="end"
                onClick={() => onVisibleChange(!visible)}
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
