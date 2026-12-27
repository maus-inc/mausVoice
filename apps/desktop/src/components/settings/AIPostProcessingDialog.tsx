import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  Typography,
} from "@mui/material";
import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { FormattedMessage } from "react-intl";
import { produceAppState, useAppStore } from "../../store";
import { cssTransition } from "../../styles/motion";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";
import { AIPostProcessingConfiguration } from "./AIPostProcessingConfiguration";
import {
  compactDialogQuery,
  compactDialogTightQuery,
} from "../../styles/viewport";

/**
 * Reads whether the dialog body has more content below the fold.
 *
 * The body is taller than the modal and the platform draws overlay scrollbars
 * that only appear while scrolling, so without a cue the last visible row is
 * cut by the actions border and reads as the end of the list. The fade is the
 * cue: it exists only while there is something under it, and it disappears at
 * the end so the final row is never dimmed.
 *
 * The observers are attached from the ref callbacks rather than an effect. The
 * dialog mounts its body only while it is open, and an effect that runs when
 * `open` flips still sees an empty ref, because the portal children commit
 * later; the ref callback runs when the node is actually there. Both the
 * scroller and the body are observed: the body growing is one way the distance
 * below the fold changes, and the scroller shrinking when the window does is
 * the other, and a cue that outlives the content reads as a live control.
 */
const useMoreBelow = () => {
  const [moreBelow, setMoreBelow] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const scrollerObserver = useRef<ResizeObserver | null>(null);
  const bodyObserver = useRef<ResizeObserver | null>(null);

  const sync = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    const remaining =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    setMoreBelow(remaining > 1);
  }, []);

  // React calls a ref callback again with null when the node unmounts or is
  // replaced, so the previous observer is disconnected there rather than
  // returned as a cleanup. Both React versions call it, and a ref that returned
  // nothing keeps the callback a plain `void` function.
  const observe = useCallback(
    (
      node: HTMLDivElement | null,
      slot: MutableRefObject<ResizeObserver | null>,
    ) => {
      slot.current?.disconnect();
      slot.current = null;
      if (!node) {
        return;
      }
      slot.current = new ResizeObserver(sync);
      slot.current.observe(node);
      sync();
    },
    [sync],
  );

  const attachScroller = useCallback(
    (node: HTMLDivElement | null) => {
      scrollerRef.current = node;
      observe(node, scrollerObserver);
    },
    [observe],
  );

  const attachBody = useCallback(
    (node: HTMLDivElement | null) => {
      observe(node, bodyObserver);
    },
    [observe],
  );

  return { attachScroller, attachBody, moreBelow, sync };
};

/** The configuration surface, kept out of the dialog so its JSX stays shallow. */
const PostProcessingDialogBody = ({
  attachBody,
}: {
  attachBody: (node: HTMLDivElement | null) => void;
}) => (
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
    <Typography variant="body1" sx={{ color: "text.secondary" }}>
      <FormattedMessage defaultMessage="Tell mausVoice how to enhance your transcripts after they are created." />
    </Typography>
    <AIPostProcessingConfiguration />
  </Box>
);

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
    // One width for API, Local and Off. The Local panel stacks its preview
    // below the controls at this measure. Widening the dialog for Local alone
    // stretched the API key cards and the Off notice to fill a width their
    // sections were never measured for.
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="sm"
      fullWidth
      aria-labelledby={titleId}
      slotProps={{
        paper: {
          sx: {
            containerType: "inline-size",
            "@container (max-width: 220px)": {
              "& .MuiDialogContent-root": { px: 1 },
              "& [data-api-key-id]": { p: 0.5 },
            },
            [compactDialogQuery]: {
              m: 1.5,
              width: "calc(100% - 24px)",
              maxHeight: "calc(100% - 24px)",
            },
            [compactDialogTightQuery]: {
              m: 0,
              width: "100%",
              maxWidth: "100%",
              maxHeight: "100%",
              borderRadius: 0,
              "& .MuiDialogTitle-root": {
                px: 1.5,
                pt: 0.5,
                pb: 0.5,
                fontSize: (theme) =>
                  theme.typography.titleSmall?.fontSize ?? 15,
                lineHeight: (theme) =>
                  theme.typography.titleSmall?.lineHeight ?? 1.35,
              },
              "& .MuiDialogContent-root": { px: 1, py: 0.75 },
              "& .MuiDialogActions-root": { px: 1, py: 0.5 },
              "& .MuiDialogActions-root .MuiButton-root": {
                minHeight: 36,
                py: 0.5,
              },
            },
          },
        },
      }}
    >
      <DialogTitleWithClose
        onClose={handleClose}
        titleId={titleId}
        sx={{
          [compactDialogQuery]: {
            px: 2,
            pt: 1,
            pb: 0.5,
            fontSize: (theme) => theme.typography.titleMedium?.fontSize ?? 17,
            lineHeight: (theme) =>
              theme.typography.titleMedium?.lineHeight ?? 1.35,
          },
        }}
      >
        <FormattedMessage defaultMessage="AI post processing" />
      </DialogTitleWithClose>
      <Box
        data-post-processing-body
        sx={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          flex: "1 1 auto",
          minHeight: 0,
        }}
      >
        <DialogContent
          ref={attachScroller}
          onScroll={sync}
          dividers
          role="region"
          aria-labelledby={titleId}
          tabIndex={0}
        >
          <PostProcessingDialogBody attachBody={attachBody} />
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
