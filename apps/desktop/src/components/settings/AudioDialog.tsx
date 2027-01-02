import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Switch,
} from "@mui/material";
import { ChangeEvent, useId } from "react";
import { FormattedMessage } from "react-intl";
import {
  setDictationAudioDim,
  setInteractionChimeEnabled,
  setInteractionFeedbackVolume,
} from "../../actions/user.actions";
import { produceAppState, useAppStore } from "../../store";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";
import { getMyUser } from "../../utils/user.utils";
import { useDialogTitleId } from "../common/DialogTitleWithClose";
import { SettingSection } from "../common/SettingSection";
import { SettingSlider } from "../common/SettingSlider";
import {
  compactDialogContainerQuery,
  compactDialogQuery,
  containerQuery,
} from "../../styles/viewport";

/** The Rust sink's safe window for the pill click, mirrored here. */
const THOCK_MIN_VOLUME = 0.05;
const THOCK_MAX_VOLUME = 0.5;
const THOCK_STEP = 0.05;

/**
 * Audio settings dialog: interaction chime, the pill's click volume, and the
 * dictation dim level.
 *
 * The three settings are one task, "how loud is the app while I dictate", so
 * they share one reading edge and one control language. The switch sits in its
 * section header; the two sliders are the same row component, at the same
 * indent, each with its name, its reason, and its value beside the name rather
 * than floating at the end of the track.
 */
export const AudioDialog = () => {
  const titleId = useDialogTitleId();
  const feedbackId = useId();
  const [
    open,
    playInteractionChime,
    interactionFeedbackVolume,
    dictationAudioDim,
  ] = useAppStore((state) => {
    const user = getMyUser(state);
    return [
      state.settings.audioDialogOpen,
      user?.playInteractionChime ?? true,
      user?.interactionFeedbackVolume ?? 0.35,
      state.userPrefs?.dictationAudioDim ?? 1.0,
    ] as const;
  });

  const handleClose = () => {
    produceAppState((draft) => {
      draft.settings.audioDialogOpen = false;
    });
  };

  const handleToggle = (event: ChangeEvent<HTMLInputElement>) => {
    const enabled = event.target.checked;
    void setInteractionChimeEnabled(enabled).catch(() => {});
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
      slotProps={{
        paper: {
          sx: {
            containerType: "inline-size",
            [compactDialogQuery]: {
              m: 1.5,
              width: "calc(100% - 24px)",
              maxHeight: "calc(100% - 24px)",
            },
            [containerQuery(280)]: {
              "& .MuiDialogContent-root > .MuiStack-root": {
                flexDirection: "column",
                alignItems: "stretch",
              },
              "& .MuiDialogContent-root > .MuiStack-root > .MuiBox-root": {
                alignSelf: "flex-end",
              },
            },
            [compactDialogContainerQuery]: {
              // The content keeps MUI's own scrolling and its ability to
              // shrink. Fixed height with visible overflow let the wrapped
              // slider explanations grow the paper past its max height and
              // push the actions out of the viewport.
              "& .MuiDialogContent-root": {
                flex: "0 1 auto",
                minHeight: 0,
                px: 1.5,
                minWidth: 0,
              },
              "& .MuiDialogTitle-root": { px: 1.5, overflowWrap: "anywhere" },
            },
          },
        },
      }}
    >
      <DialogTitle id={titleId}>
        <FormattedMessage defaultMessage="Audio" />
      </DialogTitle>
      <DialogContent
        role="group"
        aria-labelledby={titleId}
        tabIndex={0}
        sx={{
          pb: 1,
          "&:focus-visible": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid`,
            outlineColor: "primary.main",
            outlineOffset: -2,
          },
          // Two sliders and their explanations need room to read as a column;
          // below this the dialog collapses to a single cramped line.
          minWidth: "min(360px, 100%)",
        }}
      >
        <SettingSection
          title={
            <span id={feedbackId}>
              <FormattedMessage defaultMessage="Interaction feedback" />
            </span>
          }
          description={
            <span id={`${feedbackId}-description`}>
              <FormattedMessage defaultMessage="Play a short haptic-style click when you press the pill or start and stop recording. No sound plays while a recording is processing." />
            </span>
          }
          action={
            <Switch
              edge="end"
              checked={playInteractionChime}
              onChange={handleToggle}
              slotProps={{
                input: {
                  "aria-labelledby": feedbackId,
                  "aria-describedby": `${feedbackId}-description`,
                },
              }}
            />
          }
          sx={{ alignItems: "flex-start", pt: 1 }}
        />
        <Box sx={{ mt: 2.5 }}>
          <SettingSlider
            compactControlFirst
            title={<FormattedMessage defaultMessage="Pill click volume" />}
            description={
              // Scoped to the pill's own click. The start and stop recording
              // clips go through `play_audio`, which plays at full volume; only
              // the pill thock path reads `interactionFeedbackVolume`.
              <FormattedMessage defaultMessage="Lower the volume of the click the pill makes when you press it. Switch interaction feedback off above to stop it entirely." />
            }
            value={interactionFeedbackVolume}
            onCommit={setInteractionFeedbackVolume}
            min={THOCK_MIN_VOLUME}
            max={THOCK_MAX_VOLUME}
            step={THOCK_STEP}
            disabled={!playInteractionChime}
          />
        </Box>
        <Box sx={{ mt: 4 }}>
          <SettingSlider
            compactControlFirst
            title={
              <FormattedMessage defaultMessage="Dim audio while dictating" />
            }
            description={
              <FormattedMessage defaultMessage="Lower system volume while recording, then restore it when done." />
            }
            value={dictationAudioDim}
            onCommit={setDictationAudioDim}
            min={0}
            max={1}
            step={0.05}
          />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
