import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  Typography,
} from "@mui/material";
import { useCallback, useRef, useState } from "react";
import { FormattedMessage } from "react-intl";
import { produceAppState, useAppStore } from "../../store";
import { cssTransition } from "../../styles/motion";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";
import { AIPostProcessingConfiguration } from "./AIPostProcessingConfiguration";

/**
 * Reads whether the dialog body has more content below the fold.
 *
 * The body is taller than the modal and the platform draws overlay scrollbars
 * that only appear while scrolling, so without a cue the last visible row is
 * cut by the actions border and reads as the end of the list. The fade is the
 * cue: it exists only while there is something under it, and it disappears at
 * the end so the final row is never dimmed.
 *
 * The observer is attached from the body's own ref callback rather than an
 * effect. The dialog mounts its body only while it is open, and an effect that
 * runs when `open` flips still sees an empty ref, because the portal children
 * commit later; the ref callback runs when the node is actually there.
 */
const useMoreBelow = () => {
  const [moreBelow, setMoreBelow] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);

  const sync = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    const remaining =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    setMoreBelow(remaining > 1);
  }, []);

  const attachScroller = useCallback(
    (node: HTMLDivElement | null) => {
      scrollerRef.current = node;
      sync();
    },
    [sync],
  );

  const attachBody = useCallback(
    (node: HTMLDivElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!node) {
        return;
      }
      const observer = new ResizeObserver(sync);
      observer.observe(node);
      observerRef.current = observer;
    },
    [sync],
  );

  return { attachScroller, attachBody, moreBelow, sync };
};

export const AIPostProcessingDialog = () => {
  const open = useAppStore(
    (state) => state.settings.aiPostProcessingDialogOpen,
  );
  const titleId = useDialogTitleId();
  const { attachScroller, attachBody, moreBelow, sync } = useMoreBelow();

  const handleClose = () => {
    produceAppState((draft) => {
      draft.settings.aiPostProcessingDialogOpen = false;
    });
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="md"
      fullWidth
      aria-labelledby={titleId}
    >
      <DialogTitleWithClose onClose={handleClose} titleId={titleId}>
        <FormattedMessage defaultMessage="AI post processing" />
      </DialogTitleWithClose>
      <Box
        sx={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          flex: "1 1 auto",
          minHeight: 0,
        }}
      >
        <DialogContent ref={attachScroller} onScroll={sync} dividers>
          <Box
            ref={attachBody}
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: 3,
              width: "100%",
            }}
          >
            <Typography
              variant="body1"
              sx={{
                color: "text.secondary",
              }}
            >
              <FormattedMessage defaultMessage="Tell mausVoice how to enhance your transcripts after they are created." />
            </Typography>

            <AIPostProcessingConfiguration />
          </Box>
        </DialogContent>
        <Box
          aria-hidden
          sx={{
            position: "absolute",
            left: 0,
            right: 0,
            // Stop at the actions divider so the rule stays whole.
            bottom: "1px",
            height: 28,
            pointerEvents: "none",
            background: (theme) =>
              `linear-gradient(to bottom, transparent, ${
                theme.vars?.palette?.background?.paper ??
                theme.palette.background.paper
              })`,
            opacity: moreBelow ? 1 : 0,
            transition: cssTransition("opacity"),
          }}
        />
      </Box>
      <DialogActions>
        <Button onClick={handleClose}>
          <FormattedMessage defaultMessage="Done" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
