import { ArrowRight, Check, RefreshCw } from "lucide-react";
import { Alert, Box, Button, Chip, Stack, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import type { Hotkey } from "@maus-inc/types";
import { useEffect, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { goToOnboardingPage } from "../../actions/onboarding.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import { getHotkeyRepo } from "../../repos";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { hairline, premiumSurface } from "../../styles/shadows";
import { trackButtonClick } from "../../utils/analytics.utils";
import { upsertHotkey } from "../../utils/app.utils";
import { createId } from "../../utils/id.utils";
import {
  beginOnboardingHotkeyWrite,
  enqueueHotkeyWrite,
  finishOnboardingHotkeyWrite,
  markOnboardingSyncNeeded,
  markOptimisticHotkeyWrite,
  onboardingHotkeyRevision,
  onboardingSavedHotkey,
  setOnboardingSavedHotkey,
  takeOnboardingSyncNeeded,
} from "../../utils/hotkey-write-queue";
import {
  beginLocalDataWrite,
  type LocalDataWriteLease,
} from "../../utils/local-data-write-gate";
import {
  DICTATE_HOTKEY,
  getDefaultHotkeyCombosForAction,
  isModifierOnlyCombo,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import { HotkeyBadge } from "../common/HotkeyBadge";
import { KeyPressSimulator } from "../common/KeyPressSimulator";
import {
  BackButton,
  DualPaneLayout,
  OnboardingFormHeader,
  OnboardingFormLayout,
} from "./OnboardingCommon";

const rollbackHotkey = (
  value: Hotkey,
  revision: number | undefined,
  lease: LocalDataWriteLease,
): boolean => {
  if (revision !== onboardingHotkeyRevision(value.id)) return false;
  let rolledBack = false;
  produceAppState((draft) => {
    const current = draft.hotkeyById[value.id];
    if (
      current?.actionName !== value.actionName ||
      current.keys.length !== value.keys.length ||
      !current.keys.every((key, index) => key === value.keys[index])
    )
      return;
    rolledBack = true;
    const saved = onboardingSavedHotkey(value.id);
    if (saved) draft.hotkeyById[value.id] = saved;
    else {
      Reflect.deleteProperty(draft.hotkeyById, value.id);
      draft.settings.hotkeyIds = draft.settings.hotkeyIds.filter(
        (id) => id !== value.id,
      );
    }
  }, lease);
  return rolledBack;
};

export const KeybindingsForm = () => {
  const intl = useIntl();
  const isDark = useIsDarkMode();
  const [isListening, setIsListening] = useState(false);
  const [retryingListener, setRetryingListener] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const focusFrameRef = useRef<number | null>(null);

  const keysHeld = useAppStore((s) => s.keysHeld);
  const hotkeyStrategy = useAppStore((s) => s.hotkeyStrategy);
  const listenerHealth = useAppStore((s) => s.keyboardListenerHealth);
  const hotkeyIds = useAppStore((state) => state.settings.hotkeyIds);
  const hotkeyById = useAppStore((state) => state.hotkeyById);
  const hotkeys = useMemo(
    () =>
      hotkeyIds
        .map((id) => hotkeyById[id])
        .filter((hotkey) => hotkey?.actionName === DICTATE_HOTKEY),
    [hotkeyIds, hotkeyById],
  );

  const defaultCombos = getDefaultHotkeyCombosForAction(DICTATE_HOTKEY);
  const [primaryHotkey] = hotkeys;
  const currentKeys =
    primaryHotkey?.keys ?? (defaultCombos.length > 0 ? defaultCombos[0] : []);
  const comboCurrentlyHeld =
    currentKeys.length > 0 &&
    currentKeys.every((key) => keysHeld.includes(key));
  const listenerUnavailable =
    listenerHealth === "failed" || listenerHealth === "grab_failed";
  const listenerDegraded = listenerHealth === "degraded_listen_fallback";

  const previousKeysHeldRef = useRef<string[]>([]);
  const captureArmedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isListening) return;
    produceAppState((draft) => {
      draft.isRecordingHotkey = true;
    });
    const cancelOnWindowBlur = () => setIsListening(false);
    window.addEventListener("blur", cancelOnWindowBlur);
    return () => {
      window.removeEventListener("blur", cancelOnWindowBlur);
      produceAppState((draft) => {
        draft.isRecordingHotkey = false;
      });
    };
  }, [isListening]);

  useEffect(() => {
    if (!isListening) {
      previousKeysHeldRef.current = [];
      return;
    }

    const seen = new Set<string>();
    const held = keysHeld.filter((k: string) => {
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

    if (!captureArmedRef.current) {
      if (held.length === 0) captureArmedRef.current = true;
      return;
    }

    const previousHeld = previousKeysHeldRef.current;
    if (previousHeld.length > 0 && held.length < previousHeld.length) {
      setIsListening(false);
      previousKeysHeldRef.current = [];
      if (hotkeyStrategy === "bridge" && isModifierOnlyCombo(previousHeld)) {
        showErrorSnackbar(
          intl.formatMessage({
            defaultMessage:
              "Hotkey must include a non-modifier key (e.g. a letter or number)",
          }),
        );
      } else {
        saveKey(previousHeld);
      }
      return;
    }

    previousKeysHeldRef.current = held;

    if (held.length === 1 && held[0] === "Escape") {
      previousKeysHeldRef.current = [];
      setIsListening(false);
    }
  }, [keysHeld, isListening, hotkeyStrategy, intl]);

  const saveKey = (keys: string[]) => {
    const releaseWrite = beginLocalDataWrite();
    if (!releaseWrite) {
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage: "Failed to save hotkey. Please try again.",
        }),
      );
      return;
    }
    const newValue = {
      id: primaryHotkey?.id ?? createId(),
      actionName: DICTATE_HOTKEY,
      keys,
    };

    beginOnboardingHotkeyWrite(newValue.id, primaryHotkey);
    markOptimisticHotkeyWrite(newValue.actionName, newValue.id);
    const revision = onboardingHotkeyRevision(newValue.id);
    produceAppState(
      (draft) => upsertHotkey(draft, newValue),
      releaseWrite.lease,
    );
    enqueueHotkeyWrite(async () => {
      try {
        try {
          await getHotkeyRepo().saveHotkey(newValue, releaseWrite.lease);
          setOnboardingSavedHotkey(newValue.id, newValue);
          markOnboardingSyncNeeded();
        } catch (error) {
          console.error("Failed to save hotkey", error);
          if (rollbackHotkey(newValue, revision, releaseWrite.lease))
            markOnboardingSyncNeeded();
          showErrorSnackbar(
            intl.formatMessage({
              defaultMessage: "Failed to save hotkey. Please try again.",
            }),
          );
        } finally {
          finishOnboardingHotkeyWrite(newValue.id);
        }
        if (takeOnboardingSyncNeeded()) {
          try {
            await syncHotkeyCombosToNative();
          } catch (error) {
            console.error("Failed to synchronize hotkey", error);
            showErrorSnackbar(
              intl.formatMessage({
                defaultMessage:
                  "Could not activate the current hotkey. Please try again.",
              }),
            );
          }
        }
      } finally {
        releaseWrite();
      }
    }).catch((error) =>
      console.error("Unexpected hotkey write failure", error),
    );
  };

  const handleChangeShortcut = () => {
    trackButtonClick("onboarding_change_hotkey");
    previousKeysHeldRef.current = [];
    captureArmedRef.current = getAppState().keysHeld.length === 0;
    setIsListening(true);
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current);
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null;
      boxRef.current?.focus();
    });
  };

  const handleRetryListener = async () => {
    if (retryingListener) return;
    trackButtonClick("onboarding_hotkey_retry_listener");
    setRetryingListener(true);
    try {
      await invoke("retry_key_listener");
    } catch (error) {
      console.error("Failed to retry keyboard listener", error);
      showErrorSnackbar(
        intl.formatMessage({
          defaultMessage:
            "Could not restart the keyboard listener. Please try again.",
        }),
      );
    } finally {
      setRetryingListener(false);
    }
  };

  const handleConfirm = () => {
    trackButtonClick("onboarding_hotkey_works");
    goToOnboardingPage("micCheck");
  };

  const form = (
    <OnboardingFormLayout back={<BackButton />}>
      <Stack spacing={2.25}>
        <OnboardingFormHeader
          title={
            <FormattedMessage defaultMessage="Test your keyboard shortcut" />
          }
          subtitle={
            <FormattedMessage
              defaultMessage="Hold {recommendedKey} to dictate from any app. Press it now to confirm the keycap responds."
              values={{
                recommendedKey: (
                  <HotkeyBadge
                    key="recommended-key"
                    keys={defaultCombos[0] ?? []}
                    appearance="classic"
                    sx={{ verticalAlign: "middle", mx: 0.4, mt: "-2px" }}
                  />
                ),
              }}
            />
          }
        />

        {listenerUnavailable && (
          <Alert
            severity="warning"
            sx={{ boxShadow: "none" }}
            action={
              <Button
                color="inherit"
                size="small"
                disabled={retryingListener}
                startIcon={<RefreshCw size={13} strokeWidth={1.9} />}
                onClick={() => void handleRetryListener()}
              >
                <FormattedMessage defaultMessage="Retry" />
              </Button>
            }
          >
            <FormattedMessage defaultMessage="The global keyboard listener is not active right now. Check Accessibility access or retry." />
          </Alert>
        )}

        {listenerDegraded && (
          <Alert severity="info" sx={{ boxShadow: "none" }}>
            <FormattedMessage defaultMessage="Running in compatibility listen mode. Shortcuts work, though some apps may also receive the keypress." />
          </Alert>
        )}

        <Typography variant="caption" sx={{ color: "text.secondary" }}>
          <FormattedMessage defaultMessage="Tip: some system-reserved keys (such as Globe/Fn or OS shortcuts) cannot be captured by desktop apps. Press Escape while recording to cancel." />
        </Typography>
      </Stack>
    </OnboardingFormLayout>
  );

  const handleBlur = (e: React.FocusEvent) => {
    if (boxRef.current?.contains(e.relatedTarget as Node)) {
      return;
    }
    setIsListening(false);
  };

  const rightContent = (
    <Stack
      ref={boxRef}
      tabIndex={0}
      onBlur={handleBlur}
      spacing={2.5}
      sx={(theme) => ({
        bgcolor: "background.default",
        border: isDark ? hairline.dark(0.08) : hairline.light(0.08),
        boxShadow: isDark
          ? premiumSurface.dark.rest
          : premiumSurface.light.rest,
        borderRadius: 3,
        p: { xs: 2.5, sm: 3.5 },
        width: "100%",
        maxWidth: 420,
        outlineOffset: 2,
        "&:focus-visible": {
          outline: `2px solid ${theme.vars.palette.text.primary}`,
        },
      })}
    >
      <Stack
        direction="row"
        spacing={1}
        sx={{ alignItems: "center", justifyContent: "space-between" }}
      >
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          {isListening ? (
            <FormattedMessage defaultMessage="Press your hotkey combo, then release" />
          ) : (
            <FormattedMessage defaultMessage="Does the shortcut highlight when pressed?" />
          )}
        </Typography>
        {comboCurrentlyHeld && !isListening && (
          <Chip
            size="small"
            color="success"
            icon={<Check size={12} strokeWidth={2.2} />}
            label={<FormattedMessage defaultMessage="Detected" />}
          />
        )}
      </Stack>

      <Box
        sx={{
          bgcolor: "level2",
          borderRadius: 2.5,
          p: 3,
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          minHeight: 112,
          border: "1.5px solid",
          borderColor: isListening ? "text.primary" : "transparent",
        }}
      >
        {isListening ? (
          keysHeld.length > 0 ? (
            <KeyPressSimulator keys={keysHeld} />
          ) : (
            <Box
              sx={{
                height: 48,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                <FormattedMessage defaultMessage="Press your new key combo..." />
              </Typography>
            </Box>
          )
        ) : (
          <KeyPressSimulator keys={currentKeys} />
        )}
      </Box>

      <Stack
        direction="row"
        spacing={1.25}
        sx={{
          justifyContent: "flex-end",
          flexWrap: "wrap",
        }}
      >
        <Button
          variant="text"
          onClick={handleChangeShortcut}
          disabled={isListening}
        >
          <FormattedMessage defaultMessage="Change hotkey" />
        </Button>
        <Button
          variant="contained"
          onClick={handleConfirm}
          endIcon={<ArrowRight size={17} strokeWidth={1.9} />}
          disabled={isListening}
        >
          <FormattedMessage defaultMessage="It works" />
        </Button>
      </Stack>
    </Stack>
  );

  return (
    <DualPaneLayout
      flex={[1, 1.15]}
      left={form}
      right={rightContent}
      rightSx={{ bgcolor: "level1" }}
      stackBelowMd
    />
  );
};
