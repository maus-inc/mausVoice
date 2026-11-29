import {
  AllInclusive,
  ArrowForward,
  Devices,
  Mic,
  Spellcheck,
} from "@mui/icons-material";
import { Box, Button, Chip, Stack, Typography } from "@mui/material";
import { motion, useReducedMotion, type Transition } from "framer-motion";
import { FormattedMessage } from "react-intl";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import { trackButtonClick } from "../../utils/analytics.utils";
import { Logo } from "../common/Logo";
import {
  BackButton,
  DualPaneLayout,
  OnboardingFormLayout,
} from "./OnboardingCommon";

const MotionStack = motion.create(Stack);
const MotionChip = motion.create(Chip);
const MotionTypography = motion.create(Typography);

const fadeInUp = {
  initial: { opacity: 0, y: 20 },
  animate: { opacity: 1, y: 0 },
};

const fadeIn = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
};

const scaleIn = {
  initial: { opacity: 0, scale: 0.95 },
  animate: { opacity: 1, scale: 1 },
};

const stepMotion = (
  reduceMotion: boolean | null,
  variant: {
    initial: Record<string, number>;
    animate: Record<string, number>;
  },
  transition: Transition,
) =>
  reduceMotion
    ? {
        initial: false as const,
        animate: variant.animate,
        transition: { duration: 0 },
      }
    : { ...variant, transition };

export const UnlockedProForm = () => {
  const reduceMotion = useReducedMotion();
  const handleContinue = () => {
    trackButtonClick("onboarding_unlocked_pro_continue");
    goToOnboardingPage("tutorial");
  };

  const form = (
    <OnboardingFormLayout
      back={<BackButton />}
      actions={
        <motion.div
          {...stepMotion(
            reduceMotion,
            { initial: { opacity: 0, y: 10 }, animate: { opacity: 1, y: 0 } },
            { delay: 0.8, duration: 0.4 },
          )}
        >
          <Button
            variant="contained"
            onClick={handleContinue}
            endIcon={<ArrowForward />}
          >
            <FormattedMessage defaultMessage="Continue" />
          </Button>
        </motion.div>
      }
    >
      <Stack spacing={3}>
        <Box>
          <MotionChip
            label={<FormattedMessage defaultMessage="FREE TRIAL" />}
            sx={{
              mb: 2,
              fontWeight: 600,
              bgcolor: "level1",
              color: "text.secondary",
            }}
            {...stepMotion(reduceMotion, scaleIn, {
              duration: 0.4,
              ease: "easeOut",
            })}
          />
          <MotionTypography
            variant="h4"
            sx={{ fontWeight: 600, pb: 1 }}
            {...stepMotion(reduceMotion, fadeInUp, {
              delay: 0.1,
              duration: 0.5,
              ease: "easeOut",
            })}
          >
            <FormattedMessage defaultMessage="Pro mode unlocked 🙌" />
          </MotionTypography>
          <MotionTypography
            variant="body1"
            color="text.secondary"
            {...stepMotion(reduceMotion, fadeInUp, {
              delay: 0.2,
              duration: 0.5,
              ease: "easeOut",
            })}
          >
            <FormattedMessage defaultMessage="One week on us. No payment info required." />
          </MotionTypography>
        </Box>

        <Stack spacing={1.5}>
          <MotionStack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center" }}
            {...stepMotion(reduceMotion, fadeInUp, {
              delay: 0.3,
              duration: 0.4,
              ease: "easeOut",
            })}
          >
            <AllInclusive sx={{ color: "text.secondary", fontSize: 20 }} />
            <Typography variant="body1">
              <FormattedMessage defaultMessage="No word limits" />
            </Typography>
          </MotionStack>
          <MotionStack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center" }}
            {...stepMotion(reduceMotion, fadeInUp, {
              delay: 0.4,
              duration: 0.4,
              ease: "easeOut",
            })}
          >
            <Devices sx={{ color: "text.secondary", fontSize: 20 }} />
            <Typography variant="body1">
              <FormattedMessage defaultMessage="Cross-device syncing" />
            </Typography>
          </MotionStack>
          <MotionStack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center" }}
            {...stepMotion(reduceMotion, fadeInUp, {
              delay: 0.5,
              duration: 0.4,
              ease: "easeOut",
            })}
          >
            <Mic sx={{ color: "text.secondary", fontSize: 20 }} />
            <Typography variant="body1">
              <FormattedMessage defaultMessage="AI dictation" />
            </Typography>
          </MotionStack>
          <MotionStack
            direction="row"
            spacing={1.5}
            sx={{ alignItems: "center" }}
            {...stepMotion(reduceMotion, fadeInUp, {
              delay: 0.6,
              duration: 0.4,
              ease: "easeOut",
            })}
          >
            <Spellcheck sx={{ color: "text.secondary", fontSize: 20 }} />
            <Typography variant="body1">
              <FormattedMessage defaultMessage="Word dictionary" />
            </Typography>
          </MotionStack>
        </Stack>
      </Stack>
    </OnboardingFormLayout>
  );

  const rightContent = (
    <MotionStack
      direction="row"
      sx={{ alignItems: "center" }}
      spacing={2}
      {...stepMotion(reduceMotion, fadeIn, { delay: 0.2, duration: 0.6 })}
    >
      <motion.div
        {...stepMotion(
          reduceMotion,
          {
            initial: { opacity: 0, scale: 0.95, rotate: -10 },
            animate: { opacity: 1, scale: 1, rotate: 0 },
          },
          { delay: 0.3, duration: 0.5, ease: "easeOut" },
        )}
      >
        <Logo width="4rem" height="4rem" />
      </motion.div>
      <MotionTypography
        variant="h3"
        sx={{ fontWeight: 700 }}
        {...stepMotion(
          reduceMotion,
          { initial: { opacity: 0, x: -20 }, animate: { opacity: 1, x: 0 } },
          { delay: 0.4, duration: 0.4 },
        )}
      >
        mausVoice
      </MotionTypography>
      <MotionChip
        label="Pro"
        sx={{
          bgcolor: "primary.main",
          color: "primary.contrastText",
          fontWeight: 700,
          fontSize: "1.25rem",
          height: 40,
          borderRadius: 1.5,
          "& .MuiChip-label": {
            px: 2,
          },
        }}
        {...stepMotion(reduceMotion, scaleIn, {
          delay: 0.5,
          duration: 0.4,
          type: "spring",
          stiffness: 300,
          damping: 15,
        })}
      />
    </MotionStack>
  );

  return <DualPaneLayout left={form} right={rightContent} />;
};
