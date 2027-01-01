import { stripTrailingCharacters } from "@maus-inc/utilities";
import { Box, Portal } from "@mui/material";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  FormattedMessage,
  defineMessage,
  useIntl,
  type IntlShape,
} from "react-intl";
import { useLocation } from "react-router-dom";
import { formatVoiceTypingTipBody } from "../../actions/voice-typing-tip.actions";
import { useAppStore } from "../../store";
import { visuallyHidden } from "../../styles/a11y";
import {
  TIP_STACK_INSET_GAP,
  TIP_STACK_INSET_VAR,
  tipStackLift,
} from "../../styles/tip-stack-inset";
import { usePublishedCssLength } from "../../styles/use-published-css-length";
import {
  ONBOARDING_TIPS,
  type OnboardingTip,
  type OnboardingTipId,
} from "../../utils/tips";
import {
  classifyWebviewActiveElement,
  doesElementOverlapBottomRightCorner,
  type VoiceTypingTipPromptState,
} from "../../utils/voice-typing-tip";
import { TIP_COPY, TipCard } from "./TipCard";
import { VoiceTypingTipCard } from "./VoiceTypingTipCard";

type LiveAnnouncement =
  | { kind: "onboarding"; id: OnboardingTipId }
  | { kind: "voice-typing"; text: string }
  | null;

// The delayed "No thanks" action appears after the prompt was announced, so
// its arrival gets its own polite notice through the same live region.
const NO_THANKS_REVEAL_ANNOUNCEMENT = defineMessage({
  defaultMessage: 'The "No thanks" option is now available.',
});

const shouldShiftVoiceTipToLeft = (): boolean => {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  const active = document.activeElement;
  if (!active || classifyWebviewActiveElement(active) !== "eligible") {
    return false;
  }
  return doesElementOverlapBottomRightCorner(
    active.getBoundingClientRect(),
    window.innerWidth,
    window.innerHeight,
  );
};

const filterRouteOnboardingTips = (
  pathname: string,
  dismissed: readonly string[],
): OnboardingTip[] => {
  const route = stripTrailingCharacters(pathname, "/") || "/";
  return ONBOARDING_TIPS.filter((tip) => {
    if (!tip.href) return false;
    const path = stripTrailingCharacters(tip.href.split("#")[0], "/") || "/";
    return path === route && !dismissed.includes(tip.id);
  });
};

const useTipLiveAnnouncement = (
  tips: readonly OnboardingTip[],
  voiceTypingTipPrompt: VoiceTypingTipPromptState | null,
  intl: IntlShape,
): LiveAnnouncement => {
  const [announcement, setAnnouncement] = useState<LiveAnnouncement>(null);
  const previousIdsRef = useRef("");
  const currentIds = tips.map((tip) => tip.id).join(",");

  useEffect(() => {
    const previousIds = previousIdsRef.current
      ? previousIdsRef.current.split(",")
      : [];
    const newlyShown = tips.find((tip) => !previousIds.includes(tip.id));
    if (newlyShown) {
      setAnnouncement({ kind: "onboarding", id: newlyShown.id });
    }
    previousIdsRef.current = currentIds;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIds]);

  const lastAnnouncedVoicePromptIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      !voiceTypingTipPrompt ||
      lastAnnouncedVoicePromptIdRef.current === voiceTypingTipPrompt.id
    ) {
      return;
    }
    lastAnnouncedVoicePromptIdRef.current = voiceTypingTipPrompt.id;
    setAnnouncement({
      kind: "voice-typing",
      text: formatVoiceTypingTipBody(voiceTypingTipPrompt, intl),
    });
  }, [intl, voiceTypingTipPrompt]);

  const announcedNoThanksRevealForIdRef = useRef<number | null>(null);
  useEffect(() => {
    const prompt = voiceTypingTipPrompt;
    if (!prompt?.noThanksVisible) {
      return;
    }
    if (announcedNoThanksRevealForIdRef.current === prompt.id) {
      return;
    }
    announcedNoThanksRevealForIdRef.current = prompt.id;
    setAnnouncement({
      kind: "voice-typing",
      text: intl.formatMessage(NO_THANKS_REVEAL_ANNOUNCEMENT),
    });
  }, [intl, voiceTypingTipPrompt]);

  return announcement;
};

const useVoiceTypingTipDockLeft = (
  voiceTypingTipPrompt: VoiceTypingTipPromptState | null,
): boolean => {
  const [dockBottomLeft, setDockBottomLeft] = useState(false);

  useEffect(() => {
    if (!voiceTypingTipPrompt) {
      setDockBottomLeft(false);
      return;
    }
    const updateDock = () => {
      // Scrolling or focusing within the dock must not re-dock and unmount
      // the region the user is actively navigating.
      if (document.activeElement?.closest("[data-voice-typing-tip-dock]"))
        return;
      setDockBottomLeft(shouldShiftVoiceTipToLeft());
    };
    // Tabbing within the card is not a new editor focus: reflowing here would
    // unmount the dock and destroy the control the user just reached.
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          '[data-voice-typing-tip="true"], [data-voice-typing-tip-dock]',
        )
      ) {
        return;
      }
      updateDock();
    };
    updateDock();
    window.addEventListener("resize", updateDock);
    window.addEventListener("focusin", handleFocusIn);
    // Scroll events do not bubble, so listen in the capture phase to catch
    // inner scrollable panes moving a focused field into the bottom-right.
    window.addEventListener("scroll", updateDock, true);
    return () => {
      window.removeEventListener("resize", updateDock);
      window.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("scroll", updateDock, true);
    };
  }, [voiceTypingTipPrompt]);

  return dockBottomLeft;
};

const RightTipStack = ({
  tips,
  scrollable,
  dockBottomLeft,
  label,
}: {
  tips: readonly OnboardingTip[];
  scrollable: boolean;
  dockBottomLeft: boolean;
  label: string;
}) => (
  <Box
    role={scrollable ? "region" : undefined}
    aria-label={scrollable ? label : undefined}
    tabIndex={scrollable ? 0 : undefined}
    sx={{
      width: "100%",
      flex: "0 1 auto",
      minHeight: 0,
      display: "flex",
      flexDirection: "column",
      alignItems: "flex-end",
      gap: 2,
      overflowY: scrollable ? "auto" : "visible",
      pointerEvents: "none",
      ...(scrollable
        ? { "& > :first-of-type": { mt: "auto" } }
        : { justifyContent: "flex-end" }),
    }}
  >
    {!dockBottomLeft && (
      <Box
        data-voice-typing-tip-dock="bottom-right"
        sx={{
          pointerEvents: "auto",
          width: "100%",
          display: "flex",
          justifyContent: "flex-end",
          flexShrink: scrollable ? 0 : 1,
        }}
      >
        <VoiceTypingTipCard />
      </Box>
    )}
    {tips.map((tip) => (
      <Box
        key={tip.id}
        sx={{
          width: "100%",
          minHeight: 0,
          flexShrink: scrollable ? 0 : 1,
          pointerEvents: "auto",
          ...(!scrollable && {
            "@media (max-height: 500px)": { maxHeight: "60%" },
          }),
        }}
      >
        <TipCard id={tip.id} />
      </Box>
    ))}
  </Box>
);

/**
 * The floating tip stack: live onboarding tips and the sustained-typing voice
 * tip render here, bottom-right in the app's toast corner (shifting the voice
 * tip to bottom-left when the focused text field occupies the bottom-right).
 *
 * A single hidden `role="status"` region announces newly shown tips to screen
 * readers the moment they appear.
 */
export const TipToaster = () => {
  const intl = useIntl();
  const { pathname } = useLocation();
  const dismissed = useAppStore((s) => s.local.dismissedTipIds ?? []);
  const voiceTypingTipPrompt = useAppStore((s) => s.voiceTypingTipPrompt);

  const tips = filterRouteOnboardingTips(pathname, dismissed);
  const announcement = useTipLiveAnnouncement(tips, voiceTypingTipPrompt, intl);
  const dockBottomLeft = useVoiceTypingTipDockLeft(voiceTypingTipPrompt);
  const rightStackBottom = import.meta.env.MODE === "preview" ? 68 : 16;
  const scrollable = Boolean(voiceTypingTipPrompt && !dockBottomLeft);

  // A portal mounts its children after the first commit, so the stack element
  // arrives in a second render. Holding it in state is what lets the inset
  // effect run once it exists instead of finding a null ref on mount.
  /** Whether any tip occupies the stack, which is what the reservation is for. */
  const isAnyTipUp = (
    tipList: readonly OnboardingTip[],
    voicePrompt: VoiceTypingTipPromptState | null,
  ): boolean => tipList.length > 0 || Boolean(voicePrompt);

  const [stack, setStack] = useState<HTMLDivElement | null>(null);
  // The voice card docks to the other corner when it would cover the focused
  // field, and the two docks never share a container, so both are measured and
  // the taller one is the reservation.
  const [leftDock, setLeftDock] = useState<HTMLDivElement | null>(null);
  const docks = useMemo(() => [stack, leftDock], [stack, leftDock]);

  usePublishedCssLength(
    TIP_STACK_INSET_VAR,
    docks,
    rightStackBottom + TIP_STACK_INSET_GAP,
    isAnyTipUp(tips, voiceTypingTipPrompt),
  );

  return (
    <Portal>
      <Box component="span" role="status" sx={visuallyHidden}>
        {announcement?.kind === "onboarding" && (
          <>
            <FormattedMessage defaultMessage="Tip:" />{" "}
            {TIP_COPY[announcement.id].title}. {TIP_COPY[announcement.id].body}
          </>
        )}
        {announcement?.kind === "voice-typing" && (
          <>
            <FormattedMessage defaultMessage="Tip:" /> {announcement.text}
          </>
        )}
      </Box>
      <Box
        ref={setStack}
        sx={{
          position: "fixed",
          right: 16,
          // The stack publishes the height it occupies, so it hugs its cards
          // and stops at the window ceiling instead of stretching over them.
          bottom: `calc(${rightStackBottom}px + ${tipStackLift})`,
          width: "calc(100% - 32px)",
          maxWidth: 356,
          maxHeight: "calc(100dvh - 56px)",
          justifyContent: "flex-end",
          zIndex: (stackTheme) => stackTheme.zIndex.tipToaster,
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-end",
          pointerEvents: "none",
        }}
      >
        <RightTipStack
          tips={tips}
          scrollable={scrollable}
          dockBottomLeft={dockBottomLeft}
          label={intl.formatMessage({ defaultMessage: "Tips" })}
        />
      </Box>
      {dockBottomLeft && (
        <Box
          ref={setLeftDock}
          data-voice-typing-tip-dock="bottom-left"
          sx={{
            position: "fixed",
            left: 16,
            bottom: 16,
            width: "calc(100% - 32px)",
            maxWidth: 340,
            maxHeight: "calc(100dvh - 56px)",
            display: "flex",
            flexDirection: "column",
            justifyContent: "flex-end",
            zIndex: (stackTheme) => stackTheme.zIndex.tipToaster,
            pointerEvents: "none",
          }}
        >
          <VoiceTypingTipCard scrollable />
        </Box>
      )}
    </Portal>
  );
};
