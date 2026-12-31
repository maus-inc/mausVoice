import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
} from "@mui/material";
import type { Theme } from "@mui/material/styles";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";

import {
  setKeepMicrophoneReady,
  setMicrophoneLingerMs,
  setMicrophonePrerollSeconds,
} from "../../actions/user.actions";
import { useMyPreferredMicrophone } from "../../hooks/user.hooks";
import { useAppStore } from "../../store";
import { BusyButtonLabel } from "../common/BusyButtonLabel";
import { revealAdjacentFeedback } from "../common/reveal-adjacent-feedback";
import { SettingSection } from "../common/SettingSection";
import {
  DEFAULT_MICROPHONE_LINGER_MS,
  describeHeldState,
  isSelectedDeviceBluetooth,
} from "../../utils/microphone-readiness.utils";
import type { MicrophoneOption } from "../microphone/MicrophoneSelector";
import { MicrophoneTester } from "../microphone/MicrophoneTester";
import { cssTransition } from "../../styles/motion";
import { useScrollEdges, type ScrollEdges } from "./use-scroll-edges";
import { useMicrophoneDialogSave } from "./use-microphone-dialog-save";
import { PreferredMicrophoneSection } from "./PreferredMicrophoneSection";
import { KeepReadySection } from "./KeepReadySection";
import { LingerSection } from "./LingerSection";
import { savePreference } from "./save-preference";
import {
  compactDialogContainerQuery,
  compactDialogQuery,
} from "../../styles/viewport";

/**
 * Fades that mark an edge of the scrollable content.
 *
 * `pointerEvents: "none"` because a gradient is decoration: it must never eat a
 * click meant for the control underneath. The duration comes from
 * `styles/motion` rather than being written here: a hard-coded duration is a
 * defect in this codebase, and two of them would drift the moment the token
 * changed.
 *
 * Under `prefers-reduced-motion` the transition is dropped rather than the fade
 * itself. The fade carries no motion, and removing it would take away the only
 * cue that text is cut off.
 */
const ScrollEdgeFades = ({ edges }: { edges: ScrollEdges }) => {
  // `vars` is the CSS-variable theme and is absent wherever the component is
  // rendered without a provider -- every jsdom test of this dialog. Falling
  // back to the resolved palette keeps the gradient a real colour there instead
  // of throwing on an undefined theme.
  const gradient = (direction: "to bottom" | "to top") => (theme: Theme) => {
    const paper = theme.vars?.palette.background.paper;
    return `linear-gradient(${direction}, ${paper ?? theme.palette.background.paper}, transparent)`;
  };

  return (
    <>
      <Box
        aria-hidden
        data-microphone-scroll-fade
        sx={{
          position: "absolute",
          top: 0,
          left: 1,
          right: 1,
          height: 18,
          pointerEvents: "none",
          opacity: edges.top ? 1 : 0,
          transition: cssTransition("opacity"),
          background: gradient("to bottom"),
        }}
      />
      <Box
        aria-hidden
        data-microphone-scroll-fade
        sx={{
          position: "absolute",
          bottom: 0,
          left: 1,
          right: 1,
          height: 18,
          pointerEvents: "none",
          opacity: edges.bottom ? 1 : 0,
          transition: cssTransition("opacity"),
          background: gradient("to top"),
        }}
      />
    </>
  );
};

// On very small effective sizes the paper becomes the scrollport, so title,
// controls and actions cannot squeeze one another out of reach.
const microphoneDialogSx = {
  "& .MuiDialog-paper": {
    position: "relative",
    containerType: "inline-size",
    [compactDialogContainerQuery]: {
      "& [data-microphone-content-wrap]": {
        display: "block",
        flex: "0 0 auto",
      },
      "& .MuiDialogContent-root": {
        flex: "0 0 auto",
        overflow: "visible",
        p: 1.5,
        overflowWrap: "anywhere",
      },
      "& [data-microphone-scroll-fade]": { display: "none" },
      "& [data-microphone-action-buttons]": {
        flexDirection: "column",
        alignItems: "stretch",
      },
      "& .MuiDialogActions-root": { px: 1 },
      "& .MuiDialogActions-root .MuiAlert-root": {
        px: 1,
        "& .MuiAlert-icon": { display: "none" },
      },
    },
    [compactDialogQuery]: {
      m: 1.5,
      width: "calc(100% - 24px)",
      maxHeight: "calc(100% - 24px)",
    },
  },
} as const;

/** Restore focus only if Save still held it when the write completed. */
function useRestoreSavedFocus(
  saving: boolean,
  shouldRestore: RefObject<boolean>,
  closeButton: RefObject<HTMLButtonElement | null>,
  resultRef: RefObject<HTMLDivElement | null>,
) {
  useLayoutEffect(() => {
    if (!saving && shouldRestore.current) {
      shouldRestore.current = false;
      closeButton.current?.focus();
      if (
        closeButton.current &&
        resultRef.current &&
        document.activeElement === closeButton.current
      ) {
        revealAdjacentFeedback(closeButton.current, resultRef.current);
      }
    }
  });
}

/** Reveal a failure without moving focus or scrolling a user who moved on. */
function useSaveErrorVisibility(
  saveError: boolean,
  saveButton: RefObject<HTMLButtonElement | null>,
  errorRef: RefObject<HTMLDivElement | null>,
) {
  useLayoutEffect(() => {
    if (
      saveError &&
      saveButton.current &&
      errorRef.current &&
      document.activeElement === saveButton.current
    ) {
      revealAdjacentFeedback(saveButton.current, errorRef.current);
    }
  }, [saveError, saveButton, errorRef]);
}

const MicrophoneDialogActions = ({
  closeButtonRef,
  saveButtonRef,
  requestClose,
  save,
  saving,
  hasChanges,
  saveError,
  saveSuccess,
  resultRef,
}: {
  closeButtonRef: RefObject<HTMLButtonElement | null>;
  saveButtonRef: RefObject<HTMLButtonElement | null>;
  requestClose: () => void;
  save: () => void;
  saving: boolean;
  hasChanges: boolean;
  saveError: boolean;
  saveSuccess: boolean;
  resultRef: RefObject<HTMLDivElement | null>;
}) => {
  useSaveErrorVisibility(saveError, saveButtonRef, resultRef);
  return (
    <DialogActions
      sx={{
        flexDirection: "column",
        alignItems: "stretch",
        "& > :not(style) ~ :not(style)": { ml: 0, mt: 1 },
      }}
    >
      <Box
        data-microphone-action-buttons
        sx={{
          display: "flex",
          justifyContent: "flex-end",
          gap: 1,
          width: "100%",
        }}
      >
        <Button ref={closeButtonRef} onClick={requestClose} disabled={saving}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
        <Button
          ref={saveButtonRef}
          onClick={save}
          disabled={!hasChanges && !saving}
          aria-disabled={saving || undefined}
          aria-busy={saving || undefined}
          variant="contained"
          sx={{
            '&[aria-disabled="true"]': {
              color: "action.disabled",
              backgroundColor: "action.disabledBackground",
              boxShadow: "none",
            },
          }}
        >
          {saving ? (
            <BusyButtonLabel>
              <FormattedMessage defaultMessage="Save changes" />
            </BusyButtonLabel>
          ) : (
            <FormattedMessage defaultMessage="Save changes" />
          )}
        </Button>
      </Box>
      {saveError && (
        <Alert ref={resultRef} severity="error" tabIndex={0}>
          <FormattedMessage defaultMessage="The microphone preference could not be confirmed and may change later. Further edits could be overwritten." />
        </Alert>
      )}
      {saveSuccess && (
        <Alert ref={resultRef} severity="success" role="status" tabIndex={0}>
          <FormattedMessage defaultMessage="Preference saved." />
        </Alert>
      )}
    </DialogActions>
  );
};

/**
 * The microphone settings dialog.
 *
 * This was a single 300-line function with a cyclomatic complexity of 19. The
 * three sections it renders were already distinct `<Stack>` blocks separated by
 * `<Divider>`s, and its save state was already a unit, so both were lifted out
 * along boundaries the code had drawn: `useMicrophoneDialogSave` for the state,
 * `PreferredMicrophoneSection`/`KeepReadySection`/`LingerSection` for the
 * markup. What is left is the wiring, which is what a container should be.
 *
 * The reads stay here rather than moving into the sections, because all three
 * sections read from the same preferences and moving the reads down would mean
 * three subscriptions to the same values.
 */
export const MicrophoneDialog = () => {
  const titleId = useId();
  const open = useAppStore((state) => state.settings.microphoneDialogOpen);
  const savedPreference = useMyPreferredMicrophone();
  const intl = useIntl();
  const keepReady = useAppStore(
    (state) => state.userPrefs?.keepMicrophoneReady === true,
  );
  const prerollSeconds = useAppStore(
    (state) => state.userPrefs?.microphonePrerollSeconds ?? 0.5,
  );
  const microphoneHeld = useAppStore((state) => state.settings.microphoneHeld);
  const heldState = describeHeldState(microphoneHeld);
  const lingerMs = useAppStore(
    (state) => state.userPrefs?.microphoneLingerMs ?? 0,
  );
  const lingerOn = lingerMs > 0;
  // A zero pre-roll is a deliberate choice: the user asked for a recording that
  // starts exactly at the press. The slider therefore stays rendered at zero --
  // it is the only control that sets this value, so hiding it at the one value a
  // drag can reach would strand the user with pre-roll off and no way back.
  // `prerollOn` only chooses the caption, which must not describe a window that
  // does not exist.
  const prerollOn = prerollSeconds > 0;

  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const restoreFocusAfterSave = useRef(false);
  const onSaved = useCallback(() => {
    restoreFocusAfterSave.current =
      document.activeElement === saveButtonRef.current;
  }, []);

  const {
    selected,
    selectDevice,
    hasChanges,
    saving,
    saveError,
    saveSuccess,
    save,
    requestClose,
    contentRef,
  } = useMicrophoneDialogSave({ open, savedPreference, onSaved });

  useRestoreSavedFocus(
    saving,
    restoreFocusAfterSave,
    closeButtonRef,
    resultRef,
  );

  /**
   * The device list the selector loaded, so the keep-ready warning can ask the
   * backend's own verdict instead of guessing from a name.
   */
  const [devices, setDevices] = useState<MicrophoneOption[]>([]);
  const handleDevicesKnown = useCallback(
    (next: MicrophoneOption[]) => setDevices(next),
    [],
  );
  // `undefined` when the device is not in the list -- unplugged, or on a host
  // that is not enumerating -- which is what lets the label fallback run.
  //
  // Resolved for the *saved* preference, not the draft. The hold and the next
  // press both read `onboarding.preferredMicrophone`, which only changes when
  // the dialog saves, so a warning derived from the draft can disagree with the
  // device that is actually held in both directions: pick the built-in
  // microphone without saving and it clears while the headset stays held; pick
  // a headset without saving and it warns about a device nothing has opened.
  const microphoneBluetooth = devices.find(
    (device) => device.value === savedPreference,
  )?.bluetooth;

  // The dialog is taller than a short window, and the content is clipped
  // mid-sentence with nothing to say so. `contentNode` mirrors `contentRef` in
  // state because the hook needs the element itself, and a ref's `.current` is
  // not reactive: the first render would measure nothing.
  const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null);
  const scrollEdges = useScrollEdges(contentNode, open);

  // Holding the microphone open is only a bargain on the built-in device.
  // Bluetooth is a shared half-duplex channel: while anything captures, macOS
  // drops the headset from A2DP to the hands-free profile, so playback becomes
  // call quality and the headset's battery drains faster for as long as the
  // hold lasts. The switch's own copy promises the indicator and nothing else,
  // which is true and not the whole cost.
  //
  // The saved preference, because that is the device this warning is about: the
  // cost is paid by a hold, and a hold opens what is saved. A draft selection
  // has opened nothing yet, so warning about it would be describing a future
  // the user has not committed to -- and it would clear while a headset was
  // still held if they picked something else. The flag comes from the
  // selector's device list because the backend is the one that decided it; the
  // label is the fallback for a saved device that is not in the list right now.
  const bluetoothWarning =
    keepReady &&
    isSelectedDeviceBluetooth({
      label: savedPreference,
      bluetoothFlag: microphoneBluetooth,
    });

  const prerollLabel = intl.formatMessage({
    defaultMessage: "Audio kept before the press",
  });
  const lingerLabel = intl.formatMessage({
    defaultMessage: "How long to stay open after each dictation",
  });
  const secondsFormat = useCallback(
    (choice: number) =>
      intl.formatMessage(
        { defaultMessage: "{seconds} s" },
        {
          seconds: choice / 1000,
        },
      ),
    [intl],
  );

  return (
    <Dialog
      open={open}
      onClose={requestClose}
      fullWidth
      maxWidth="sm"
      aria-labelledby={titleId}
      sx={microphoneDialogSx}
    >
      <DialogTitle
        id={titleId}
        sx={{
          [compactDialogQuery]: {
            px: 2,
            pt: 1,
            pb: 0.5,
            fontSize: "1.125rem",
            lineHeight: 1.25,
          },
        }}
      >
        <FormattedMessage defaultMessage="Microphone settings" />
      </DialogTitle>
      {/*
        The fades live in this wrapper, not inside `DialogContent`: the content
        scrolls, so a fade inside it would scroll away from the edge it marks.
        Sizing to the content's own box also means no hard-coded offsets that
        would drift the moment the title or the actions bar changes height.
      */}
      <Box
        data-microphone-content-wrap
        sx={{ position: "relative", display: "flex", minHeight: 0 }}
      >
        <DialogContent
          dividers
          role="region"
          aria-labelledby={titleId}
          tabIndex={0}
          ref={(node: HTMLDivElement | null) => {
            contentRef.current = node;
            setContentNode(node);
          }}
        >
          <Stack spacing={3} sx={{ paddingTop: 0.5 }}>
            <PreferredMicrophoneSection
              selected={selected}
              saving={saving}
              onSelect={selectDevice}
              onDevicesKnown={handleDevicesKnown}
            />

            <Divider />

            <KeepReadySection
              keepReady={keepReady}
              heldState={heldState}
              bluetoothWarning={bluetoothWarning}
              prerollSeconds={prerollSeconds}
              prerollOn={prerollOn}
              prerollLabel={prerollLabel}
              onKeepReadyChange={(checked) =>
                savePreference(setKeepMicrophoneReady(checked))
              }
              onPrerollCommit={(value) =>
                savePreference(setMicrophonePrerollSeconds(value))
              }
            />

            <Divider />

            <LingerSection
              keepReady={keepReady}
              lingerOn={lingerOn}
              lingerMs={lingerMs}
              lingerLabel={lingerLabel}
              secondsFormat={secondsFormat}
              onLingerChange={(checked) =>
                savePreference(
                  setMicrophoneLingerMs(
                    checked ? DEFAULT_MICROPHONE_LINGER_MS : 0,
                  ),
                )
              }
              onDurationChange={(milliseconds) =>
                savePreference(setMicrophoneLingerMs(milliseconds))
              }
            />

            <Divider />

            <Stack spacing={1.5}>
              <SettingSection
                title={
                  <FormattedMessage defaultMessage="Test your microphone" />
                }
                description={
                  <FormattedMessage defaultMessage="Start a short test to see live audio levels and play back what was recorded." />
                }
              />
              <MicrophoneTester preferredMicrophone={selected ?? null} />
            </Stack>
          </Stack>
        </DialogContent>
        {/*
          Inside the wrapper and above the content, so each fade hugs its own
          edge of the scroll area. They are always rendered and faded in by
          opacity: mounting them on demand would work, but an edge that appears
          and disappears under the cursor is worse than a 150 ms cross-fade.
        */}
        <ScrollEdgeFades edges={scrollEdges} />
      </Box>
      <MicrophoneDialogActions
        closeButtonRef={closeButtonRef}
        saveButtonRef={saveButtonRef}
        requestClose={requestClose}
        save={save}
        saving={saving}
        hasChanges={hasChanges}
        saveError={saveError}
        saveSuccess={saveSuccess}
        resultRef={resultRef}
      />
    </Dialog>
  );
};
