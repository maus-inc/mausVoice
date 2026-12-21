import { RADIUS_CARD, RADIUS_INPUT } from "../../styles/radii";
import { ArrowRight, Check, RefreshCw, TriangleAlert } from "lucide-react";
import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import type { RefObject } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { cssTransition, duration } from "../../styles/motion";
import { ink } from "../../styles/palette";
import { flatCtaShadowSx, hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import { HotkeyBadge } from "../common/HotkeyBadge";
import { KeyPressSimulator } from "../common/KeyPressSimulator";
import {
  BackButton,
  DualPaneLayout,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";
import { useHotkeyCapture } from "./useHotkeyCapture";

const KeybindingPromptHeading = ({
  isListening,
  listenerUnavailable,
  comboCurrentlyHeld,
  shortcutDetected,
}: {
  isListening: boolean;
  listenerUnavailable: boolean;
  comboCurrentlyHeld: boolean;
  shortcutDetected: boolean;
}) => {
  if (isListening) {
    return (
      <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
        <FormattedMessage defaultMessage="Press your hotkey combo, then release" />
      </Typography>
    );
  }
  if (listenerUnavailable) {
    return (
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: "warning.main" }}
      >
        <TriangleAlert size={16} strokeWidth={2} aria-hidden="true" />
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          <FormattedMessage defaultMessage="Listener unavailable" />
        </Typography>
      </Stack>
    );
  }
  if (comboCurrentlyHeld || shortcutDetected) {
    return (
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <Check size={16} strokeWidth={2.2} aria-hidden="true" />
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          <FormattedMessage defaultMessage="Shortcut detected" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
      <Box
        component="span"
        sx={{ "@media (forced-colors: active)": { display: "none" } }}
      >
        <FormattedMessage defaultMessage="Does the key light up green when pressed?" />
      </Box>
      <Box
        component="span"
        sx={{
          display: "none",
          "@media (forced-colors: active)": { display: "inline" },
        }}
      >
        <FormattedMessage defaultMessage="Does the shortcut highlight when pressed?" />
      </Box>
    </Typography>
  );
};

const KeycapWell = ({
  isListening,
  keysHeld,
  currentKeys,
}: {
  isListening: boolean;
  keysHeld: string[];
  currentKeys: string[];
}) => (
  <Box
    sx={{
      bgcolor: "level2",
      borderRadius: RADIUS_INPUT,
      px: 3,
      py: 3.5,
      display: "flex",
      justifyContent: "center",
      alignItems: "center",
      minHeight: 196,
      border: "2px solid",
      borderColor: isListening ? "primary.main" : "transparent",
    }}
  >
    {isListening ? (
      keysHeld.length > 0 ? (
        <KeyPressSimulator keys={keysHeld} />
      ) : (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Press your new key combo..." />
        </Typography>
      )
    ) : (
      <KeyPressSimulator keys={currentKeys} />
    )}
  </Box>
);

const KeybindingsCard = ({
  boxRef,
  isListening,
  listenerUnavailable,
  comboCurrentlyHeld,
  shortcutDetected,
  keysHeld,
  currentKeys,
  isDark,
  onChangeShortcut,
  onBlur,
}: {
  boxRef: RefObject<HTMLDivElement | null>;
  isListening: boolean;
  listenerUnavailable: boolean;
  comboCurrentlyHeld: boolean;
  shortcutDetected: boolean;
  keysHeld: string[];
  currentKeys: string[];
  isDark: boolean;
  onChangeShortcut: () => void;
  onBlur: (e: React.FocusEvent) => void;
}) => (
  <Stack
    ref={boxRef}
    tabIndex={0}
    onBlur={onBlur}
    spacing={2.5}
    sx={(theme) => ({
      bgcolor: "level1",
      borderRadius: RADIUS_CARD,
      border: isDark ? hairline.dark(0.08) : hairline.light(0.07),
      boxShadow: isDark
        ? `0 18px 40px -24px ${ink(0.75)}`
        : `0 16px 36px -24px ${ink(0.16)}`,
      p: 3.5,
      maxWidth: 400,
      width: "100%",
      outlineOffset: 4,
      "&:focus-visible": {
        outline: `2px solid ${theme.vars.palette.text.primary}`,
      },
    })}
  >
    <KeybindingPromptHeading
      isListening={isListening}
      listenerUnavailable={listenerUnavailable}
      comboCurrentlyHeld={comboCurrentlyHeld}
      shortcutDetected={shortcutDetected}
    />

    <KeycapWell
      isListening={isListening}
      keysHeld={keysHeld}
      currentKeys={currentKeys}
    />

    <Stack
      direction="row"
      spacing={1}
      sx={{ alignItems: "center", justifyContent: "space-between" }}
    >
      <Typography variant="caption" sx={{ color: "text.secondary" }}>
        {isListening ? (
          <FormattedMessage defaultMessage="Press Escape to cancel recording." />
        ) : (
          <FormattedMessage defaultMessage="Hold to test" />
        )}
      </Typography>
      <Button
        size="small"
        variant="text"
        onClick={onChangeShortcut}
        disabled={isListening}
        sx={{ color: "text.primary", fontWeight: 540 }}
      >
        <FormattedMessage defaultMessage="Change hotkey" />
      </Button>
    </Stack>
  </Stack>
);

export const KeybindingsForm = () => {
  const intl = useIntl();
  const isDark = useIsDarkMode();
  const capture = useHotkeyCapture(intl);

  const canConfirm =
    !capture.isListening &&
    capture.shortcutDetected &&
    !capture.listenerUnavailable;

  const actions = (
    <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
      <Button
        variant="text"
        onClick={() => {
          trackButtonClick("onboarding_hotkey_skip");
          goToOnboardingPage("micCheck", "skip");
        }}
        disabled={capture.isListening}
        sx={{ color: "text.secondary" }}
      >
        <FormattedMessage defaultMessage="Skip for now" />
      </Button>
      <Button
        variant="contained"
        onClick={() => {
          trackButtonClick("onboarding_hotkey_works");
          goToOnboardingPage("micCheck");
        }}
        endIcon={<ArrowRight size={16} strokeWidth={1.85} />}
        disabled={!canConfirm}
        sx={(theme) => ({
          borderRadius: RADIUS_INPUT,
          px: 2.5,
          py: 1,
          fontWeight: 560,
          letterSpacing: "-0.01em",
          whiteSpace: "nowrap",
          transition: cssTransition("transform", duration.instant),
          ...flatCtaShadowSx(theme),
          "&:active": { boxShadow: "none", transform: "scale(0.975)" },
        })}
      >
        <FormattedMessage defaultMessage="It works" />
      </Button>
    </Stack>
  );

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={actions}
      hideActionsBelowMd
    >
      <Stack spacing={2.5}>
        <OnboardingFormHeader
          title={
            <FormattedMessage defaultMessage="Test your keyboard shortcut" />
          }
          subtitle={
            <FormattedMessage
              defaultMessage="Hold {recommendedKey} to dictate from any app."
              values={{
                recommendedKey: (
                  <HotkeyBadge
                    key="recommended-key"
                    keys={capture.defaultCombos[0] ?? []}
                    appearance="classic"
                    sx={{ verticalAlign: "middle", mx: 0.4, mt: "-2px" }}
                  />
                ),
              }}
            />
          }
        />

        {capture.listenerUnavailable && (
          <Alert
            severity="warning"
            sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
            action={
              <Button
                color="inherit"
                size="small"
                disabled={capture.retryingListener}
                startIcon={<RefreshCw size={13} strokeWidth={1.9} />}
                onClick={() => void capture.handleRetryListener()}
              >
                <FormattedMessage defaultMessage="Retry" />
              </Button>
            }
          >
            <FormattedMessage defaultMessage="The global keyboard listener is not active right now. Check Accessibility access, retry, or skip for now." />
          </Alert>
        )}

        {capture.listenerDegraded && (
          <Alert
            severity="info"
            sx={{ boxShadow: "none", borderRadius: RADIUS_INPUT }}
          >
            <FormattedMessage defaultMessage="Running in compatibility listen mode. Shortcuts work, though some apps may also receive the keypress." />
          </Alert>
        )}
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      flex={[0.92, 1.08]}
      left={form}
      right={
        <KeybindingsCard
          boxRef={capture.boxRef}
          isListening={capture.isListening}
          listenerUnavailable={capture.listenerUnavailable}
          comboCurrentlyHeld={capture.comboCurrentlyHeld}
          shortcutDetected={capture.shortcutDetected}
          keysHeld={capture.keysHeld}
          currentKeys={capture.currentKeys}
          isDark={isDark}
          onChangeShortcut={capture.handleChangeShortcut}
          onBlur={capture.handleBlur}
        />
      }
      narrowActions={actions}
      stackBelowMd
    />
  );
};
