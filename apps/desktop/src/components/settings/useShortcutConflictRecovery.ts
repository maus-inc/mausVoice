import { useEffect, useRef, useState } from "react";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { getAppState } from "../../store";

type DialogOpenKey = "dictationLanguageDialogOpen" | "styleHotkeysDialogOpen";

/** Keep a rejected draft until the user chooses to replace it with a fresh read. */
export const useShortcutConflictRecovery = (
  open: boolean,
  dialogOpenKey: DialogOpenKey,
  replaceDraft: () => void,
) => {
  const [hasConflict, setHasConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  const reloadInFlight = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    if (!open) {
      setHasConflict(false);
      setReloading(false);
      setReloadFailed(false);
    }
    return () => {
      // A read started in a closed dialog must not replace a later draft.
      generation.current += 1;
      reloadInFlight.current = false;
    };
  }, [open]);

  const markConflict = () => {
    setHasConflict(true);
    setReloadFailed(false);
  };

  const reload = async () => {
    if (!hasConflict || reloadInFlight.current) return;
    reloadInFlight.current = true;
    const request = ++generation.current;
    const isCurrentDialog = () =>
      request === generation.current && getAppState().settings[dialogOpenKey];
    setReloading(true);
    setReloadFailed(false);
    try {
      const loaded = await loadHotkeys();
      if (!isCurrentDialog()) return;
      // A different request can succeed after ours was superseded. Only this
      // explicit reload's own successful publication may replace the draft.
      if (!loaded || getAppState().settings.hotkeysStatus !== "success") {
        setReloadFailed(true);
        return;
      }
      replaceDraft();
      setHasConflict(false);
    } catch (error) {
      if (!isCurrentDialog()) return;
      console.error("Failed to reload shortcuts after a conflict", error);
      setReloadFailed(true);
    } finally {
      if (isCurrentDialog()) {
        reloadInFlight.current = false;
        setReloading(false);
      }
    }
  };

  return { hasConflict, reloading, reloadFailed, markConflict, reload };
};
