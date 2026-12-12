import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useIntl } from "react-intl";
import { toast } from "sonner";

import { setPreferredMicrophone } from "../../actions/user.actions";
import { getAppState, produceAppState } from "../../store";
import type { Nullable } from "@maus-inc/types";

import { revealFeedback } from "./reveal-feedback";

/** Feedback and session ownership for a preference write. */
const useMicrophoneSaveFeedback = (open: boolean) => {
  const [saveError, setSaveError] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const session = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    session.current += 1;
  }, [open]);
  useLayoutEffect(() => {
    if (saveError || saveSuccess) {
      revealFeedback(contentRef.current, feedbackRef.current);
    }
  }, [saveError, saveSuccess]);

  const beginSessionCheck = () => {
    const startedSession = session.current;
    return () =>
      session.current === startedSession &&
      getAppState().settings.microphoneDialogOpen;
  };
  return {
    saveError,
    setSaveError,
    saveSuccess,
    setSaveSuccess,
    contentRef,
    feedbackRef,
    beginSessionCheck,
  };
};

/**
 * The dialog's save, close and dirty state, in one place.
 *
 * This was five `useState` hooks, a ref and four handlers inside the component,
 * which is what pushed its cyclomatic complexity to 19. The state is genuinely a
 * unit: `hasChanges` decides whether Save is enabled and whether saving does
 * anything, `saving` locks both buttons, and `saveInFlight` exists because state
 * updates are not immediate -- a second click can arrive before `saving` is
 * true, and the guard has to see it. Splitting those across two components
 * would mean passing four values and three callbacks down, so they stay
 * together and the component keeps only the render.
 *
 * The open transition resets the draft. That is deliberately an effect rather
 * than a `key` on the dialog: the dialog is mounted once and toggles `open`, so a
 * `key` would remount the selector and the tester every time it reopened.
 */
export const useMicrophoneDialogSave = ({
  open,
  savedPreference,
  onSaved,
}: {
  readonly open: boolean;
  readonly savedPreference: Nullable<string>;
  readonly onSaved: () => void;
}) => {
  const intl = useIntl();
  const [selected, setSelected] = useState<Nullable<string>>(savedPreference);
  const [hasChanges, setHasChanges] = useState(false);
  const [saving, setSaving] = useState(false);
  const {
    saveError,
    setSaveError,
    saveSuccess,
    setSaveSuccess,
    contentRef,
    feedbackRef,
    beginSessionCheck,
  } = useMicrophoneSaveFeedback(open);
  // A ref, not the `saving` state: `setSaving(true)` is not visible to a second
  // click dispatched before React re-renders, and that second click would start
  // a second write.
  const saveInFlight = useRef(false);
  // Whether the dialog was open on the previous effect run, which is how the
  // effect tells "just opened, reset" from "already open, a preference changed
  // elsewhere".
  const wasOpen = useRef(false);

  // Reset the draft when the dialog opens, and follow the saved value while the
  // draft is clean. `savedPreference` is in the dependencies because a
  // preference changed in another window while this one was closed still has to
  // be what the dialog shows.
  //
  // A dirty draft is *not* overwritten. The preference refreshes in the
  // background, so saving on one window or an onboarding write can update the
  // saved value while this dialog is open with an unsaved choice in it --
  // replacing that choice silently discards what the user just picked and
  // disables Save, with nothing on screen to say why.
  useEffect(() => {
    if (!open) {
      // Forgotten while closed, so reopening always starts from the saved value
      // even if the last visit left something unsaved behind.
      wasOpen.current = false;
      return;
    }
    const justOpened = !wasOpen.current;
    wasOpen.current = true;
    if (justOpened) setSaveSuccess(false);
    if (!justOpened && hasChanges) {
      // Mid-session refresh with a draft on screen: not this effect's to
      // overwrite.
      return;
    }
    setSelected(savedPreference);
    setHasChanges(false);
    setSaveError(false);
  }, [open, savedPreference, hasChanges]);

  const selectDevice = useCallback(
    (next: Nullable<string>) => {
      setSelected(next ?? null);
      setHasChanges((next ?? null) !== (savedPreference ?? null));
      setSaveError(false);
      setSaveSuccess(false);
    },
    [savedPreference],
  );

  const save = useCallback(async () => {
    if (!hasChanges || saving || saveInFlight.current) {
      return;
    }

    saveInFlight.current = true;
    const isCurrent = beginSessionCheck();
    setSaving(true);
    setSaveError(false);
    setSaveSuccess(false);

    try {
      await setPreferredMicrophone(selected ?? null);
      if (isCurrent()) {
        onSaved();
        setHasChanges(false);
        setSaveSuccess(true);
      } else {
        toast.success(
          intl.formatMessage({ defaultMessage: "Preference saved." }),
          {
            duration: 5000,
          },
        );
      }
    } catch {
      if (isCurrent()) setSaveError(true);
      else
        toast.error(
          intl.formatMessage({
            defaultMessage:
              "Failed to save microphone preference. Please try again.",
          }),
        );
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }, [
    beginSessionCheck,
    hasChanges,
    intl,
    onSaved,
    saving,
    selected,
    setSaveError,
    setSaveSuccess,
  ]);

  const requestClose = useCallback(() => {
    // Not closable mid-save: the write is already on its way, and dismissing the
    // dialog would leave the user with no feedback for it.
    if (saveInFlight.current) return;
    produceAppState((draft) => {
      draft.settings.microphoneDialogOpen = false;
    });
  }, []);

  return {
    selected,
    selectDevice,
    hasChanges,
    saving,
    saveError,
    saveSuccess,
    save,
    requestClose,
    contentRef,
    feedbackRef,
  };
};
