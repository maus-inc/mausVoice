import { Check, ExternalLink } from "lucide-react";
import { alpha, Button } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import {
  getOnboardingPrimaryButtonSx,
  getOnboardingStageSecondaryButtonSx,
  getOnboardingStatusColors,
} from "./onboarding-styles";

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
    const statusColors = getOnboardingStatusColors(isDark);
    return (
      <Button
        variant="outlined"
        color="success"
        startIcon={<Check size={16} strokeWidth={1.9} />}
        disabled
        sx={(theme) => {
          const successHex = isDark
            ? theme.palette.success.main
            : theme.palette.success.dark;
          return {
            alignSelf: "flex-start",
            minHeight: 40,
            px: 2,
            borderRadius:
              getOnboardingStageSecondaryButtonSx(isDark).borderRadius,
            "&.Mui-disabled": {
              color: statusColors.success,
              borderColor: alpha(successHex, isDark ? 0.42 : 0.36),
              bgcolor: alpha(successHex, isDark ? 0.12 : 0.08),
              "@media (forced-colors: active)": {
                color: "CanvasText",
                borderColor: "CanvasText",
                bgcolor: "Canvas",
              },
            },
          };
        }}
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
      variant="contained"
      onClick={onAllow}
      disabled={requesting}
      endIcon={
        isDenied ? <ExternalLink size={14} strokeWidth={1.9} /> : undefined
      }
      sx={(theme) => ({
        ...getOnboardingPrimaryButtonSx(isDark, theme),
        alignSelf: "flex-start",
      })}
    >
      {isDenied ? (
        <FormattedMessage defaultMessage="Open System Settings" />
      ) : (
        <FormattedMessage defaultMessage="Request permission" />
      )}
    </Button>
  );
};
