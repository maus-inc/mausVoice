import { Button, IconButton, TextField } from "@mui/material";
import { ArrowLeft, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { setMode } from "../../actions/login.actions";
import { cssTransition, duration, easeOutQuint } from "../../styles/motion";
import { RADIUS_CONTROL } from "../../styles/radii";

type LoginEmailFieldProps = {
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
};

export const LoginEmailField = ({
  value,
  onChange,
  error,
}: LoginEmailFieldProps) => (
  <TextField
    label={<FormattedMessage defaultMessage="Email" />}
    type="email"
    autoComplete="email"
    fullWidth
    value={value}
    onChange={(event) => onChange(event.target.value)}
    error={!!error}
    helperText={error}
    size="small"
  />
);

type LoginPasswordFieldProps = {
  label: React.ReactNode;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  error?: string | null;
};

export const LoginPasswordField = ({
  label,
  value,
  onChange,
  autoComplete,
  error,
}: LoginPasswordFieldProps) => {
  const intl = useIntl();
  const [visible, setVisible] = useState(false);

  return (
    <TextField
      label={label}
      type={visible ? "text" : "password"}
      autoComplete={autoComplete}
      fullWidth
      value={value}
      onChange={(event) => onChange(event.target.value)}
      error={!!error}
      helperText={error}
      size="small"
      slotProps={{
        input: {
          endAdornment: (
            <IconButton
              onClick={() => setVisible((prev) => !prev)}
              aria-label={
                visible
                  ? intl.formatMessage({ defaultMessage: "Hide password" })
                  : intl.formatMessage({ defaultMessage: "Show password" })
              }
              size="small"
              edge="end"
            >
              {visible ? (
                <Eye size={16} strokeWidth={1.9} />
              ) : (
                <EyeOff size={16} strokeWidth={1.9} />
              )}
            </IconButton>
          ),
        },
      }}
    />
  );
};

export const LoginBackToSignInButton = () => (
  <Button
    type="button"
    size="small"
    startIcon={<ArrowLeft size={14} strokeWidth={1.9} />}
    onClick={() => setMode("signIn")}
    sx={{
      alignSelf: "center",
      color: "text.secondary",
      fontWeight: 500,
      borderRadius: RADIUS_CONTROL,
      px: 1.5,
      userSelect: "none",
      transition: cssTransition("color", duration.fast),
      "& .MuiButton-startIcon": {
        transition: cssTransition("transform", duration.fast, easeOutQuint),
      },
      "&:hover": { color: "text.primary", bgcolor: "transparent" },
      "&:hover .MuiButton-startIcon": { transform: "translateX(-2px)" },
    }}
  >
    <FormattedMessage defaultMessage="Back" />
  </Button>
);
