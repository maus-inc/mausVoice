import type { Hotkey } from "@maus-inc/types";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import type { IntlShape } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { getHotkeyRepo } from "../../repos";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { trackButtonClick } from "../../utils/analytics.utils";
import { upsertHotkey } from "../../utils/app.utils";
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
import { createId } from "../../utils/id.utils";
import {
  DICTATE_HOTKEY,
  getDefaultHotkeyCombosForAction,
  isModifierOnlyCombo,
  syncHotkeyCombosToNative,
} from "../../utils/keyboard.utils";
import {
  beginLocalDataWrite,
  type LocalDataWriteLease,
} from "../../utils/local-data-write-gate";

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

const saveCapturedHotkey = (
  keys: string[],
  primaryHotkey: Hotkey | undefined,
  intl: IntlShape,
) => {
  const releaseWrite = beginLocalDataWrite();
  if (!releaseWrite) {
    showErrorSnackbar(
      intl.formatMessage({
        defaultMessage: "Failed to save hotkey. Please try again.",
      }),
    );
    return;
  }
  const newValue: Hotkey = {
    id: primaryHotkey?.id ?? createId(),
    actionName: DICTATE_HOTKEY,
    keys,
  };

  beginOnboardingHotkeyWrite(newValue.id, primaryHotkey);
  markOptimisticHotkeyWrite(newValue.actionName, newValue.id);
  const revision = onboardingHotkeyRevision(newValue.id);
  produceAppState((draft) => upsertHotkey(draft, newValue), releaseWrite.lease);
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
  }).catch((error) => console.error("Unexpected hotkey write failure", error));
};

const dedupeKeys = (keys: string[]): string[] => {
  const seen = new Set<string>();
  return keys.filter((k) => {
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

const commitCapturedCombo = (
  previousHeld: string[],
  hotkeyStrategy: string | null,
  primaryHotkey: Parameters<typeof saveCapturedHotkey>[1],
  intl: IntlShape,
) => {
  if (hotkeyStrategy === "bridge" && isModifierOnlyCombo(previousHeld)) {
    showErrorSnackbar(
      intl.formatMessage({
        defaultMessage:
          "Hotkey must include a non-modifier key (e.g. a letter or number)",
      }),
    );
    return;
  }
  saveCapturedHotkey(previousHeld, primaryHotkey, intl);
};

const useHotkeyKeyListener = ({
  isListening,
  keysHeld,
  hotkeyStrategy,
  primaryHotkey,
  intl,
  previousKeysHeldRef,
  captureArmedRef,
  onStop,
}: {
  isListening: boolean;
  keysHeld: string[];
  hotkeyStrategy: string | null;
  primaryHotkey: Parameters<typeof saveCapturedHotkey>[1];
  intl: IntlShape;
  previousKeysHeldRef: React.RefObject<string[]>;
  captureArmedRef: React.RefObject<boolean>;
  onStop: () => void;
}) => {
  useEffect(() => {
    if (!isListening) {
      previousKeysHeldRef.current = [];
      return;
    }
    const held = dedupeKeys(keysHeld);
    if (!captureArmedRef.current) {
      if (held.length === 0) captureArmedRef.current = true;
      return;
    }
    const previousHeld = previousKeysHeldRef.current;
    if (previousHeld.length > 0 && held.length < previousHeld.length) {
      onStop();
      previousKeysHeldRef.current = [];
      commitCapturedCombo(previousHeld, hotkeyStrategy, primaryHotkey, intl);
      return;
    }
    previousKeysHeldRef.current = held;
    if (held.length === 1 && held[0] === "Escape") {
      previousKeysHeldRef.current = [];
      onStop();
    }
  }, [keysHeld, isListening, hotkeyStrategy, intl, primaryHotkey]);
};

const useHotkeySideEffects = ({
  currentKeysSignature,
  isListening,
  comboCurrentlyHeld,
  listenerUnavailable,
  focusFrameRef,
  setShortcutDetected,
  setIsListening,
}: {
  currentKeysSignature: string;
  isListening: boolean;
  comboCurrentlyHeld: boolean;
  listenerUnavailable: boolean;
  focusFrameRef: React.RefObject<number | null>;
  setShortcutDetected: (v: boolean) => void;
  setIsListening: (v: boolean) => void;
}) => {
  useEffect(() => setShortcutDetected(false), [currentKeysSignature]);
  useEffect(() => {
    if (!isListening && comboCurrentlyHeld && !listenerUnavailable) {
      setShortcutDetected(true);
    }
  }, [isListening, comboCurrentlyHeld, listenerUnavailable]);
  useEffect(
    () => () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current);
      }
    },
    [],
  );
  useEffect(() => {
    if (!isListening) return;
    produceAppState((draft) => {
      draft.isRecordingHotkey = true;
    });
    const cancelOnBlur = () => setIsListening(false);
    window.addEventListener("blur", cancelOnBlur);
    return () => {
      window.removeEventListener("blur", cancelOnBlur);
      produceAppState((draft) => {
        draft.isRecordingHotkey = false;
      });
    };
  }, [isListening]);
};

const useHotkeyStoreSelection = () => {
  const keysHeld = useAppStore((s) => s.keysHeld);
  const hotkeyStrategy = useAppStore((s) => s.hotkeyStrategy);
  const listenerHealth = useAppStore((s) => s.keyboardListenerHealth);
  const hotkeyIds = useAppStore((state) => state.settings.hotkeyIds);
  const hotkeyById = useAppStore((state) => state.hotkeyById);

  const primaryHotkey = useMemo(
    () =>
      hotkeyIds
        .map((id) => hotkeyById[id])
        .find((hotkey) => hotkey?.actionName === DICTATE_HOTKEY),
    [hotkeyIds, hotkeyById],
  );
  const defaultCombos = getDefaultHotkeyCombosForAction(DICTATE_HOTKEY);
  const currentKeys = primaryHotkey?.keys ?? defaultCombos[0] ?? [];
  const comboCurrentlyHeld =
    currentKeys.length > 0 &&
    currentKeys.every((key) => keysHeld.includes(key));
  return {
    keysHeld,
    hotkeyStrategy,
    primaryHotkey,
    defaultCombos,
    currentKeys,
    comboCurrentlyHeld,
    listenerUnavailable:
      listenerHealth === "failed" || listenerHealth === "grab_failed",
    listenerDegraded: listenerHealth === "degraded_listen_fallback",
  };
};

export const useHotkeyCapture = (intl: IntlShape) => {
  const [isListening, setIsListening] = useState(false);
  const [retryingListener, setRetryingListener] = useState(false);
  const [shortcutDetected, setShortcutDetected] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const focusFrameRef = useRef<number | null>(null);
  const previousKeysHeldRef = useRef<string[]>([]);
  const captureArmedRef = useRef(false);
  const store = useHotkeyStoreSelection();

  useHotkeySideEffects({
    currentKeysSignature: store.currentKeys.join("+"),
    isListening,
    comboCurrentlyHeld: store.comboCurrentlyHeld,
    listenerUnavailable: store.listenerUnavailable,
    focusFrameRef,
    setShortcutDetected,
    setIsListening,
  });

  useHotkeyKeyListener({
    isListening,
    keysHeld: store.keysHeld,
    hotkeyStrategy: store.hotkeyStrategy,
    primaryHotkey: store.primaryHotkey,
    intl,
    previousKeysHeldRef,
    captureArmedRef,
    onStop: () => setIsListening(false),
  });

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

  const handleBlur = (e: React.FocusEvent) => {
    if (boxRef.current?.contains(e.relatedTarget as Node)) {
      return;
    }
    setIsListening(false);
  };

  return {
    boxRef,
    isListening,
    retryingListener,
    keysHeld: store.keysHeld,
    defaultCombos: store.defaultCombos,
    currentKeys: store.currentKeys,
    comboCurrentlyHeld: store.comboCurrentlyHeld,
    shortcutDetected,
    listenerUnavailable: store.listenerUnavailable,
    listenerDegraded: store.listenerDegraded,
    handleChangeShortcut,
    handleRetryListener,
    handleBlur,
  };
};
