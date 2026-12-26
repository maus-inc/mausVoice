import { Button, Container, Stack } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { FormattedMessage } from "react-intl";
import { useNavigate } from "react-router-dom";
import { resetTip } from "../../actions/onboarding.actions";
import { useAppStore } from "../../store";
import { inkVar } from "../../styles/palette";
import { getIsAssistantModeEnabled } from "../../utils/assistant-mode.utils";
import {
  ONBOARDING_TIPS,
  tipAction,
  type OnboardingTipId,
  type TipAction,
} from "../../utils/tips";
import { CollapsingHeaderPage } from "../common/CollapsingHeaderPage";
import {
  TIP_COPY,
  TIP_ICONS,
  TipCardFrame,
  tipActionButtonSx,
} from "../onboarding/TipCard";

/**
 * Recessed surface styling for dismissed tips on the Help page.
 *
 * Dropping the card onto the `level0` canvas with a dashed hairline and a
 * slightly softened title makes dismissed tips distinct from active `level1`
 * cards without whole-card opacity, which pushed secondary body copy below
 * WCAG AA contrast and dimmed the "Show again" control.
 */
const dismissedTipCardSx: SxProps<Theme> = (theme) => ({
  bgcolor: "transparent",
  borderStyle: "dashed",
  borderColor: inkVar(0.18),
  "& [data-tip-title='true']": { color: inkVar(0.76) },
  "& [data-tip-icon='true']": { color: inkVar(0.48) },
  ...theme.applyStyles("dark", {
    borderColor: inkVar(0.18),
    "& [data-tip-title='true']": { color: inkVar(0.76) },
    "& [data-tip-icon='true']": { color: inkVar(0.48) },
  }),
});

const showAgainButtonSx: SxProps<Theme> = (theme) => ({
  ...tipActionButtonSx(theme),
  fontWeight: 500,
  px: 1.25,
  color: "text.secondary",
  "&:hover": {
    color: "text.primary",
    bgcolor: "action.hover",
  },
});

type TipCopy = (typeof TIP_COPY)[keyof typeof TIP_COPY];

/**
 * The row under a tip's body: the action that leads to the feature, and for
 * a dismissed tip the way back. The page decides whether the row exists at
 * all; this decides only what is in it.
 */
const TipActions = ({
  action,
  copy,
  tipId,
  isDismissed,
}: {
  action: TipAction | null;
  copy: TipCopy;
  tipId: OnboardingTipId;
  isDismissed: boolean;
}) => {
  const navigate = useNavigate();
  return (
    <>
      {action && (
        <Button
          size="small"
          variant="outlined"
          onClick={() => navigate(action.href)}
          sx={tipActionButtonSx}
        >
          {action.isSetup ? (copy.setupAction ?? copy.action) : copy.action}
        </Button>
      )}
      {isDismissed && (
        <Button
          size="small"
          variant="text"
          onClick={() => resetTip(tipId)}
          sx={showAgainButtonSx}
        >
          <FormattedMessage defaultMessage="Show again" />
        </Button>
      )}
    </>
  );
};

export default function HelpPage() {
  const dismissed = useAppStore((s) => s.local.dismissedTipIds ?? []);
  // The listing shows every tip, including the ones for features that are off.
  // The switch is read here rather than hidden in the card: a tip is how
  // someone learns the feature exists, so it stays, and its action leads to the
  // row that turns the feature on instead of the route that feature owns.
  const assistantModeEnabled = useAppStore(getIsAssistantModeEnabled);
  const features = { assistantModeEnabled };

  return (
    <CollapsingHeaderPage
      title={<FormattedMessage defaultMessage="Help and onboarding" />}
      subtitle={
        <FormattedMessage defaultMessage="Short guides for the features first run skips. Dismissed tips can be shown again here." />
      }
      subtitleSx={{ maxWidth: "56ch" }}
    >
      <Container maxWidth="sm" sx={{ pb: 8 }}>
        <Stack spacing={1.5}>
          {ONBOARDING_TIPS.map((tip) => {
            const copy = TIP_COPY[tip.id];
            const isDismissed = dismissed.includes(tip.id);
            const action = tipAction(tip, features);
            const hasActions = Boolean(action) || isDismissed;
            return (
              <TipCardFrame
                key={tip.id}
                icon={TIP_ICONS[tip.id]}
                title={copy.title}
                body={copy.body}
                headingLevel="h2"
                // Dismissed tips recede onto the canvas with a dashed hairline
                // rather than dimming the whole card via opacity, keeping copy
                // and actions legible while separating them from active tips.
                sx={isDismissed ? dismissedTipCardSx : undefined}
                actions={
                  hasActions ? (
                    <TipActions
                      action={action}
                      copy={copy}
                      tipId={tip.id}
                      isDismissed={isDismissed}
                    />
                  ) : undefined
                }
              />
            );
          })}
        </Stack>
      </Container>
    </CollapsingHeaderPage>
  );
}
