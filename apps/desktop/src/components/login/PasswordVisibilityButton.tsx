import { IconButton } from "@mui/material";
import { Eye, EyeOff } from "lucide-react";
import { useIntl } from "react-intl";

export const PasswordVisibilityButton = ({
  visible,
  confirmation = false,
  onToggle,
}: {
  visible: boolean;
  confirmation?: boolean;
  onToggle: () => void;
}) => {
  const intl = useIntl();
  const label = visible
    ? confirmation
      ? intl.formatMessage({ defaultMessage: "Hide confirmation password" })
      : intl.formatMessage({ defaultMessage: "Hide password" })
    : confirmation
      ? intl.formatMessage({ defaultMessage: "Show confirmation password" })
      : intl.formatMessage({ defaultMessage: "Show password" });
  const Icon = visible ? EyeOff : Eye;
  return (
    <IconButton
      aria-label={label}
      aria-pressed={visible}
      onClick={onToggle}
      size="small"
    >
      <Icon size={18} strokeWidth={1.9} aria-hidden />
    </IconButton>
  );
};
