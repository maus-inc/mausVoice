import { Check, ExternalLink } from "lucide-react";
import { alpha, Button } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { getOnboardingStageSecondaryButtonSx } from "./onboarding-styles";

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
  const isDark = useIsDarkMode();
  if (isAuthorized) {
    return (
      <Button
        variant="outlined"
        color="success"
        startIcon={<Check size={16} strokeWidth={1.9} />}
        disabled
        sx={(theme) => ({
          alignSelf: "flex-start",
          minHeight: 40,
          px: 2,
          borderRadius:
            getOnboardingStageSecondaryButtonSx(isDark).borderRadius,
          "&.Mui-disabled": {
            color: (theme.vars ?? theme).palette.success.main,
            borderColor: alpha(theme.palette.success.main, isDark ? 0.35 : 0.3),
            bgcolor: alpha(theme.palette.success.main, isDark ? 0.1 : 0.06),
          },
        })}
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
      endIcon={<ExternalLink size={14} strokeWidth={1.9} />}
      sx={{
        ...getOnboardingStageSecondaryButtonSx(isDark),
        alignSelf: "flex-start",
        minHeight: 40,
        px: 2,
        typography: "body2",
        fontWeight: 540,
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
