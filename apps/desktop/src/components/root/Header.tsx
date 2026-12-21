import { CircleUser } from "lucide-react";
import { getIdentifier } from "@tauri-apps/api/app";
import { Box, Button, Stack, Typography } from "@mui/material";
import { useId, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useAsyncData } from "../../hooks/async.hooks";
import { useIsOnboarded, useMyProfileImage } from "../../hooks/user.hooks";
import { produceAppState, useAppStore } from "../../store";
import { getEffectivePlan, planToDisplayName } from "../../utils/member.utils";
import { getMyUser, getMyUserFirstName } from "../../utils/user.utils";
import {
  MenuPopoverBuilder,
  type MenuPopoverItem,
} from "../common/MenuPopover";
import { UserAvatar } from "../common/UserAvatar";
import { GpuMigrationDialog } from "./GpuMigrationDialog";
import { SenderReceiverChip } from "./SenderReceiverChip";

type BaseHeaderProps = {
  logo?: React.ReactNode;
  leftContent?: React.ReactNode;
  rightContent?: React.ReactNode;
};

const BaseHeader = ({ logo, leftContent, rightContent }: BaseHeaderProps) => {
  const hasContent = logo || leftContent || rightContent;
  if (!hasContent) {
    return null;
  }

  return (
    <Stack
      direction="row"
      sx={{
        justifyContent: "space-between",
        alignItems: "center",
        py: 0.4,
        px: { xs: 1, sm: 1.5 },
        minHeight: 36,
        mx: { xs: 0.5, sm: 1 },
        mb: 0.4,
      }}
    >
      {logo ? <Box sx={{ py: 0.25, pr: 1 }}>{logo}</Box> : null}
      {leftContent}
      <Box sx={{ flexGrow: 1 }} />
      {rightContent}
    </Stack>
  );
};

export const AppHeader = () => {
  const intl = useIntl();
  const profileTriggerId = useId();
  const isOnboarded = useIsOnboarded();
  const planName = useAppStore((state) =>
    planToDisplayName(getEffectivePlan(state)),
  );

  const myFullName = useAppStore((state) => {
    const user = getMyUser(state);
    return user?.name || "";
  });
  const myName = useAppStore(getMyUserFirstName);

  // Use a single fallback for both the chip label and the avatar initials so
  // they never disagree (e.g. "Guest" / "G", not "Guest" / "U" from the old
  // "Unknown" fallback). It goes through intl because it is rendered as
  // user-facing header text, not an internal identifier.
  const guestName = intl.formatMessage({ defaultMessage: "Guest" });
  const displayName = myName || myFullName || guestName;
  const initialsSource = myFullName || displayName;
  const profileImage = useMyProfileImage();
  const identifierData = useAsyncData(getIdentifier, []);
  const isGpuBuild =
    identifierData.state === "success" &&
    identifierData.data.split(".").includes("gpu");
  const [gpuMigrationDialogOpen, setGpuMigrationDialogOpen] = useState(false);

  const sharedRightMenuItems: MenuPopoverItem[] = [
    {
      id: "profile",
      kind: "listItem",
      title: <FormattedMessage defaultMessage="My profile" />,
      onClick: ({ closeThen }) => {
        closeThen(() => {
          produceAppState((draft) => {
            draft.settings.profileDialogOpen = true;
          });
        });
      },
      leading: <CircleUser size={20} strokeWidth={1.9} />,
    },
  ];

  let rightContent: React.ReactNode;
  if (isOnboarded) {
    rightContent = (
      <Stack
        direction="row"
        sx={{
          alignItems: "center",
          gap: 1,
        }}
      >
        {isGpuBuild && (
          <Button
            onClick={() => setGpuMigrationDialogOpen(true)}
            variant="contained"
            sx={{
              fontWeight: 600,
              fontSize: 13,
              px: 1.5,
              py: 0.75,
            }}
          >
            <FormattedMessage defaultMessage="GPU App Deprecation | Upgrade Now" />
          </Button>
        )}
        <MenuPopoverBuilder
          compactViewportFallback
          menuAriaLabelledBy={profileTriggerId}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
          transformOrigin={{ vertical: "top", horizontal: "right" }}
          items={sharedRightMenuItems}
        >
          {({ ref, open, isOpen }) => (
            <Button
              ref={ref}
              id={profileTriggerId}
              aria-label={intl.formatMessage({ defaultMessage: "My profile" })}
              title={intl.formatMessage({ defaultMessage: "My profile" })}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              onClick={open}
              sx={{
                display: "flex",
                flexShrink: 1,
                minWidth: { xs: 40, sm: 0 },
                minHeight: { xs: 40, sm: 0 },
                maxWidth: "min(320px, 40vw)",
                px: { xs: 0.75, sm: 1 },
                flexDirection: "row",
                alignItems: "center",
                gap: 1.5,
              }}
            >
              <UserAvatar name={initialsSource} src={profileImage} size={24} />
              <Stack
                spacing={0.5}
                sx={{
                  textAlign: "left",
                  minWidth: 0,
                  display: { xs: "none", sm: "flex" },
                }}
              >
                <Typography
                  noWrap
                  variant="subtitle1"
                  sx={{
                    fontWeight: 500,
                    fontFamily: "var(--font-display)",
                    fontSize: "0.85rem",
                    letterSpacing: "0.01em",
                    lineHeight: 1,
                  }}
                >
                  {displayName}
                </Typography>
                <Typography
                  variant="caption"
                  color="textSecondary"
                  sx={{ fontSize: "0.68rem", lineHeight: 1 }}
                >
                  {planName}
                </Typography>
              </Stack>
            </Button>
          )}
        </MenuPopoverBuilder>
      </Stack>
    );
  }

  const left = (
    <Stack
      direction="row"
      spacing={1.25}
      sx={{
        alignItems: "center",
        minWidth: 0,
      }}
    >
      <SenderReceiverChip />
    </Stack>
  );

  return (
    <>
      <BaseHeader leftContent={left} rightContent={rightContent} />
      <GpuMigrationDialog
        open={gpuMigrationDialogOpen}
        onClose={() => setGpuMigrationDialogOpen(false)}
      />
    </>
  );
};
