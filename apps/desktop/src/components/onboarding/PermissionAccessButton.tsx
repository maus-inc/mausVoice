import { Check, ExternalLink } from "lucide-react";
import { Button } from "@mui/material";
import { FormattedMessage } from "react-intl";

type PermissionAccessButtonProps = {
  isAuthorized: boolean;
  requesting: boolean;
  isDeniedOrRestricted?: boolean;
  onAllow: () => void;
};

/**
 * Shared grant/denied state button for the permission onboarding steps. When
 * the permission is already granted the button is a disabled confirmation;
 * when denied/restricted it guides the user to System Settings; otherwise it
 * opens the system permission dialog.
 */
export const PermissionAccessButton = ({
  isAuthorized,
  requesting,
  isDeniedOrRestricted = false,
  onAllow,
}: PermissionAccessButtonProps) => {
  if (isAuthorized) {
    return (
      <Button
        variant="outlined"
        color="success"
        startIcon={<Check size={16} strokeWidth={2.2} />}
        disabled
        sx={{ alignSelf: "flex-start" }}
      >
        <FormattedMessage defaultMessage="Access granted" />
      </Button>
    );
  }

  return (
    <Button
      variant="outlined"
      onClick={onAllow}
      disabled={requesting}
      endIcon={<ExternalLink size={15} strokeWidth={1.9} />}
      sx={{ alignSelf: "flex-start" }}
    >
      {isDeniedOrRestricted ? (
        <FormattedMessage defaultMessage="Open System Settings" />
      ) : (
        <FormattedMessage defaultMessage="Allow access" />
      )}
    </Button>
  );
};
