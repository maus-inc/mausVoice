import { RADIUS_INPUT } from "../../styles/radii";
import { Check, ExternalLink } from "lucide-react";
import { Button } from "@mui/material";
import { FormattedMessage } from "react-intl";

type PermissionAccessButtonProps = {
  isAuthorized: boolean;
  requesting: boolean;
  isDenied?: boolean;
  isRestricted?: boolean;
  onAllow: () => void;
};

/**
 * Shared grant/denied state button for the permission onboarding steps. When
 * the permission is already granted the button is a disabled confirmation;
 * when restricted by device policy no actionable Settings navigation is shown;
 * when denied it guides the user to System Settings; otherwise it opens the
 * system permission dialog.
 */
export const PermissionAccessButton = ({
  isAuthorized,
  requesting,
  isDenied = false,
  isRestricted = false,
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

  if (isRestricted) {
    return null;
  }

  return (
    <Button
      variant="outlined"
      onClick={onAllow}
      disabled={requesting}
      endIcon={<ExternalLink size={15} strokeWidth={1.9} />}
      sx={{
        alignSelf: "flex-start",
        borderRadius: RADIUS_INPUT,
      }}
    >
      {isDenied ? (
        <FormattedMessage defaultMessage="Open System Settings" />
      ) : (
        <FormattedMessage defaultMessage="Request permission" />
      )}
    </Button>
  );
};
