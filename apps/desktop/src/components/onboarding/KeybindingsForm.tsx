import { RADIUS_CARD, RADIUS_INPUT, RADIUS_PILL } from "../../styles/radii";
import { ArrowRight, Check, RefreshCw, TriangleAlert } from "lucide-react";
import { Alert, Box, Button, Stack, Typography } from "@mui/material";
import type { RefObject } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { cssTransition, duration } from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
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

const KeybindingStatusLine = ({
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
      <Typography
        variant="caption"
        sx={{
          color: "text.primary",
          fontWeight: 560,
          letterSpacing: "0.01em",
        }}
      >
        <FormattedMessage defaultMessage="Press your new shortcut, then release" />
      </Typography>
    );
  }
  if (listenerUnavailable) {
    return (
      <Stack
        direction="row"
        spacing={0.6}
        sx={{ alignItems: "center", color: "warning.main" }}
      >
        <TriangleAlert size={13} strokeWidth={2} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Listener unavailable" />
        </Typography>
      </Stack>
    );
  }
  if (comboCurrentlyHeld || shortcutDetected) {
    return (
      <Stack
        direction="row"
        spacing={0.6}
        sx={{ alignItems: "center", color: "success.main" }}
      >
        <Check size={14} strokeWidth={2.2} aria-hidden="true" />
        <Typography variant="caption" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Shortcut detected" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Typography
      variant="caption"
      sx={{ color: "text.secondary", fontWeight: 500 }}
    >
      <FormattedMessage defaultMessage="Hold your shortcut to test" />
    </Typography>
  );
};

const KeycapPreview = ({
  isListening,
  keysHeld,
  currentKeys,
  isDark,
}: {
  isListening: boolean;
  keysHeld: string[];
  currentKeys: string[];
  isDark: boolean;
}) => {
  if (isListening) {
    return keysHeld.length > 0 ? (
      <KeyPressSimulator keys={keysHeld} />
    ) : (
      <Typography variant="body2" sx={{ color: "text.secondary" }}>
        <FormattedMessage defaultMessage="Press your new key combo..." />
      </Typography>
    );
  }

  return (
    <>
      <KeyPressSimulator keys={currentKeys} />
      <Box
        aria-hidden="true"
        sx={{
          mt: 1.5,
          width: currentKeys.length === 1 ? 132 : 200,
          height: 18,
          borderRadius: "50%",
          background: isDark
            ? `radial-gradient(closest-side, ${ink(0.65)}, transparent)`
            : `radial-gradient(closest-side, ${ink(0.18)}, transparent)`,
        }}
      />
    </>
  );
};

const KeybindingsStage = ({
  boxRef,
  isListening,
  listenerUnavailable,
  comboCurrentlyHeld,
  shortcutDetected,
  keysHeld,
  currentKeys,
  isDark,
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
  onBlur: (e: React.FocusEvent) => void;
}) => (
  <Stack
    ref={boxRef}
    tabIndex={0}
    onBlur={onBlur}
    spacing={3.5}
    sx={(theme) => ({
      alignItems: "center",
      justifyContent: "center",
      width: "100%",
      py: 2,
      outlineOffset: 4,
      borderRadius: RADIUS_CARD,
      "&:focus-visible": {
        outline: `2px solid ${theme.vars.palette.text.primary}`,
      },
    })}
  >
    <Stack
      direction="row"
      spacing={0.6}
      sx={{
        alignItems: "center",
        px: 1.25,
        py: 0.45,
        borderRadius: RADIUS_PILL,
        bgcolor: isDark ? highlight(0.06) : ink(0.05),
        border: isDark ? hairline.dark(0.08) : hairline.light(0.06),
      }}
    >
      <KeybindingStatusLine
        isListening={isListening}
        listenerUnavailable={listenerUnavailable}
        comboCurrentlyHeld={comboCurrentlyHeld}
        shortcutDetected={shortcutDetected}
      />
    </Stack>

    <Box
      sx={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        minHeight: 210,
        width: "100%",
        maxWidth: 320,
        borderRadius: RADIUS_CARD,
        bgcolor: isDark ? highlight(0.03) : highlight(0.75),
        border: isDark ? hairline.dark(0.08) : hairline.light(0.07),
        boxShadow: isDark
          ? `inset 0 1px 0 ${highlight(0.06)}`
          : `inset 0 1px 0 ${highlight(0.95)}`,
        px: 3,
        py: 4,
      }}
    >
      <KeycapPreview
        isListening={isListening}
        keysHeld={keysHeld}
        currentKeys={currentKeys}
        isDark={isDark}
      />
    </Box>

    <Typography
      variant="caption"
      sx={{
        color: "text.secondary",
        textAlign: "center",
        maxWidth: 300,
        lineHeight: 1.45,
      }}
    >
      {isListening ? (
        <FormattedMessage defaultMessage="Press Escape to cancel recording." />
      ) : (
        <FormattedMessage defaultMessage="Release after the keycap presses down to verify." />
      )}
    </Typography>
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
              defaultMessage="Hold {recommendedKey} to dictate from any app. Press it now to confirm it registers."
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

        {!capture.shortcutDetected && !capture.listenerUnavailable && (
          <Typography
            variant="caption"
            sx={{ color: "text.secondary", lineHeight: 1.5 }}
          >
            <FormattedMessage defaultMessage="Pressing your shortcut enables It works. Some system-reserved keys (such as Globe/Fn or OS shortcuts) cannot be captured by desktop apps." />
          </Typography>
        )}

        <Box>
          <Button
            size="small"
            variant="text"
            onClick={capture.handleChangeShortcut}
            disabled={capture.isListening}
            sx={{ ml: -0.75, px: 0.75, color: "text.secondary" }}
          >
            <FormattedMessage defaultMessage="Change hotkey" />
          </Button>
        </Box>
      </Stack>
    </OnboardingFormLayout>
  );

  return (
    <DualPaneLayout
      flex={[0.98, 1.02]}
      left={form}
      right={
        <KeybindingsStage
          boxRef={capture.boxRef}
          isListening={capture.isListening}
          listenerUnavailable={capture.listenerUnavailable}
          comboCurrentlyHeld={capture.comboCurrentlyHeld}
          shortcutDetected={capture.shortcutDetected}
          keysHeld={capture.keysHeld}
          currentKeys={capture.currentKeys}
          isDark={isDark}
          onBlur={capture.handleBlur}
        />
      }
      narrowActions={actions}
      stackBelowMd
      rightSx={{
        backgroundImage: isDark
          ? `radial-gradient(70% 56% at 50% 42%, ${highlight(0.06)} 0%, transparent 72%)`
          : `radial-gradient(70% 56% at 50% 42%, ${highlight(0.92)} 0%, transparent 74%)`,
      }}
    />
  );
};
