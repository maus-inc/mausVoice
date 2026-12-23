import { RADIUS_INPUT } from "../../styles/radii";
import { ArrowRight, Check, RefreshCw, TriangleAlert } from "lucide-react";
import {
  Alert,
  Box,
  Button,
  Stack,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { motion } from "framer-motion";
import type { RefObject } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import {
  cssTransition,
  duration,
  reducedMotionQuery,
  springSoft,
} from "../../styles/motion";
import { highlight, ink } from "../../styles/palette";
import { hairline } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import { HotkeyBadge } from "../common/HotkeyBadge";
import { KeyPressSimulator } from "../common/KeyPressSimulator";
import {
  getOnboardingPrimaryButtonSx,
  getOnboardingStageSecondaryButtonSx,
  getOnboardingStatusColors,
} from "./onboarding-styles";
import { AnimatedStatusSwap } from "./AnimatedStatusSwap";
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
  const statusColors = getOnboardingStatusColors(useIsDarkMode());
  if (isListening) {
    return (
      <Typography
        variant="body2"
        sx={{ fontWeight: 540, color: "text.primary" }}
      >
        <FormattedMessage defaultMessage="Press your hotkey combo, then release" />
      </Typography>
    );
  }
  if (listenerUnavailable) {
    return (
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: "center", color: statusColors.warningText }}
      >
        <Box
          component="span"
          sx={{ display: "inline-flex", color: statusColors.warningIcon }}
        >
          <TriangleAlert size={15} strokeWidth={1.9} aria-hidden="true" />
        </Box>
        <Typography variant="body2" sx={{ fontWeight: 560 }}>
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
        sx={{ alignItems: "center", color: statusColors.success }}
      >
        <Check size={15} strokeWidth={1.9} aria-hidden="true" />
        <Typography variant="body2" sx={{ fontWeight: 560 }}>
          <FormattedMessage defaultMessage="Shortcut detected" />
        </Typography>
      </Stack>
    );
  }
  return (
    <Typography
      variant="body2"
      sx={{ fontWeight: 520, color: "text.secondary" }}
    >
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

const getKeycapWellSx = (isListening: boolean, isDark: boolean) => {
  const listeningBorder = isDark
    ? `1.5px dashed ${highlight(0.45)}`
    : `1.5px dashed ${ink(0.4)}`;
  return {
    position: "relative",
    borderRadius: RADIUS_INPUT,
    px: 3,
    py: 4,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "center",
    minHeight: 240,
    width: "100%",
    border: isListening ? listeningBorder : "1.5px solid transparent",
    bgcolor: isListening
      ? isDark
        ? highlight(0.03)
        : ink(0.025)
      : "transparent",
    transition: cssTransition("border-color, background-color", duration.base),
  };
};

const KeycapContent = ({
  isListening,
  keysHeld,
  currentKeys,
}: {
  isListening: boolean;
  keysHeld: string[];
  currentKeys: string[];
}) => {
  if (!isListening) return <KeyPressSimulator keys={currentKeys} />;
  if (keysHeld.length > 0) return <KeyPressSimulator keys={keysHeld} />;
  return (
    <Typography variant="body2" sx={{ color: "text.secondary" }}>
      <FormattedMessage defaultMessage="Press your new key combo..." />
    </Typography>
  );
};

const KeycapContactShadow = ({
  isSingle,
  isPressed,
  isDark,
  reducedMotion,
}: {
  isSingle: boolean;
  isPressed: boolean;
  isDark: boolean;
  reducedMotion: boolean;
}) => (
  <Box
    aria-hidden="true"
    sx={{
      width: isSingle ? 132 : 188,
      height: 20,
      mt: -1.25,
      borderRadius: "50%",
      background: isDark
        ? `radial-gradient(ellipse 50% 50% at 50% 50%, ${ink(0.75)} 0%, transparent 72%)`
        : `radial-gradient(ellipse 50% 50% at 50% 50%, ${ink(0.24)} 0%, transparent 72%)`,
      transform: isPressed ? "scaleX(0.88) scaleY(0.78)" : "scale(1)",
      opacity: isPressed ? 1 : 0.78,
      transition: reducedMotion
        ? "none"
        : cssTransition("transform, opacity", duration.instant),
      pointerEvents: "none",
    }}
  />
);

const KeycapWell = ({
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
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const initial = reducedMotion
    ? { opacity: 0 }
    : { opacity: 0, y: 10, scale: 0.96 };
  const animate = reducedMotion
    ? { opacity: 1 }
    : { opacity: 1, y: 0, scale: 1 };

  return (
    <Box sx={getKeycapWellSx(isListening, isDark)} data-keycap-well="true">
      <motion.div
        initial={initial}
        animate={animate}
        transition={reducedMotion ? { duration: 0.08 } : springSoft}
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
        }}
      >
        <KeycapContent
          isListening={isListening}
          keysHeld={keysHeld}
          currentKeys={currentKeys}
        />
        {!isListening && (
          <KeycapContactShadow
            isSingle={currentKeys.length === 1}
            isPressed={keysHeld.length > 0}
            isDark={isDark}
            reducedMotion={reducedMotion}
          />
        )}
      </motion.div>
    </Box>
  );
};

const KeybindingsStatusLabel = ({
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
  const reducedMotion = useMediaQuery(reducedMotionQuery);
  const statusKey = isListening
    ? "listening"
    : listenerUnavailable
      ? "unavailable"
      : comboCurrentlyHeld || shortcutDetected
        ? "detected"
        : "idle";
  return (
    <Box
      role="status"
      aria-live="polite"
      aria-atomic="true"
      sx={{ display: "flex", justifyContent: "center", minHeight: 22 }}
    >
      <AnimatedStatusSwap swapKey={statusKey} reducedMotion={reducedMotion}>
        <KeybindingPromptHeading
          isListening={isListening}
          listenerUnavailable={listenerUnavailable}
          comboCurrentlyHeld={comboCurrentlyHeld}
          shortcutDetected={shortcutDetected}
        />
      </AnimatedStatusSwap>
    </Box>
  );
};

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
    sx={{
      maxWidth: 460,
      width: "100%",
      px: 2,
      py: 1,
      alignItems: "center",
      borderRadius: RADIUS_INPUT,
      outlineOffset: 6,
      "&:focus-visible": {
        outline: isDark
          ? `2px solid ${highlight(0.75)}`
          : `2px solid ${ink(0.75)}`,
        "& [data-keycap-well='true']": {
          borderColor: "transparent",
        },
      },
    }}
  >
    <KeybindingsStatusLabel
      isListening={isListening}
      listenerUnavailable={listenerUnavailable}
      comboCurrentlyHeld={comboCurrentlyHeld}
      shortcutDetected={shortcutDetected}
    />

    <KeycapWell
      isListening={isListening}
      keysHeld={keysHeld}
      currentKeys={currentKeys}
      isDark={isDark}
    />

    <Stack
      direction="row"
      spacing={2}
      sx={{
        width: "100%",
        maxWidth: 340,
        pt: 2,
        borderTop: isDark ? hairline.dark(0.08) : hairline.light(0.08),
        alignItems: "center",
        justifyContent: "space-between",
      }}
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
        variant="outlined"
        onClick={onChangeShortcut}
        disabled={isListening}
        aria-hidden={isListening || undefined}
        tabIndex={isListening ? -1 : undefined}
        sx={{
          ...getOnboardingStageSecondaryButtonSx(isDark),
          ...(isListening
            ? { visibility: "hidden", pointerEvents: "none" }
            : {}),
        }}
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
        endIcon={<ArrowRight size={16} strokeWidth={1.9} />}
        disabled={!canConfirm}
        sx={(theme) => getOnboardingPrimaryButtonSx(isDark, theme)}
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
                    keys={capture.currentKeys}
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
