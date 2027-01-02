import { ArrowDown, Check, Copy } from "lucide-react";
import type { Theme } from "@mui/material/styles";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { visuallyHidden } from "../../styles/a11y";
import { chromeDialogPaperSx } from "../common/chromeMenu";
import { ConfirmDialog } from "../common/ConfirmDialog";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";
import { compactDialogQuery, containerQuery } from "../../styles/viewport";

type SaveStatus = "idle" | "saving" | "uncertain";

type AddTermDialogProps = {
  open: boolean;
  onClose: () => void;
  onAddGlossaryTerms: (
    terms: string[],
    signal: AbortSignal,
  ) => void | Promise<void>;
  onAddReplacement: (
    source: string,
    destination: string,
    signal: AbortSignal,
  ) => void | Promise<void>;
};

/**
 * Add a glossary term, or a replacement rule, in one dialog.
 *
 * The two modes are one task, "teach mausVoice this word", so they share a
 * title, a body, and an action row rather than splitting the header in half.
 * The mode is a labelled switch under the title instead of a bare word pinned
 * to the far right of the title row, which read as a second heading and left
 * nothing saying what it changed. In replacement mode the two fields are the
 * two halves of one sentence, so the arrow between them is part of the field
 * group and both fields carry a visible label: a placeholder disappears the
 * moment the person types and then nothing said which half was the original.
 */
/** The two halves of a replacement rule, with the arrow that reads between them. */
const ReplacementFields = ({
  sourceValue,
  destinationValue,
  readOnly,
  onSourceChange,
  onDestinationChange,
}: {
  sourceValue: string;
  destinationValue: string;
  readOnly: boolean;
  onSourceChange: (value: string) => void;
  onDestinationChange: (value: string) => void;
}) => {
  const intl = useIntl();
  return (
    <Stack spacing={1.5}>
      <TextField
        fullWidth
        label={<FormattedMessage defaultMessage="Original term" />}
        slotProps={{ htmlInput: { readOnly } }}
        placeholder={intl.formatMessage({ defaultMessage: "What you say" })}
        value={sourceValue}
        onChange={(e) => onSourceChange(e.target.value)}
      />
      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: "center",
          justifyContent: "center",
          color: "text.secondary",
        }}
      >
        <ArrowDown size={16} strokeWidth={1.9} aria-hidden />
        <Typography variant="body2" color="text.secondary">
          <FormattedMessage defaultMessage="becomes" />
        </Typography>
      </Stack>
      <TextField
        fullWidth
        label={<FormattedMessage defaultMessage="Replacement term" />}
        slotProps={{ htmlInput: { readOnly } }}
        placeholder={intl.formatMessage({
          defaultMessage: "How it is written",
        })}
        value={destinationValue}
        onChange={(e) => onDestinationChange(e.target.value)}
      />
    </Stack>
  );
};

/**
 * The Add term form's state and save rule.
 *
 * It lives beside the dialog rather than inside it because the rule has three
 * branches (which mode, whether both fields are filled, whether anything was
 * pasted) and mixing them into the markup made a single function the most
 * complex one in the file. The dialog keeps only layout.
 */
/**
 * The mode switch and its explanation.
 *
 * It was inline in the dialog's return, where it was most of the component's
 * branching. The two ids are what make the switch legible to a screen reader:
 * the input is named by the visible label and described by the hint beside it,
 * so the announcement is "Replacement, swap what you said for the spelling you
 * want" rather than the bare word the control happens to sit next to.
 */
const ReplacementModeToggle = ({
  checked,
  onChange,
  labelId,
  hintId,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
  labelId: string;
  hintId: string;
}) => (
  <FormControlLabel
    sx={{ mt: 2, ml: 0, width: "100%" }}
    control={
      <Switch
        checked={checked}
        disabled={disabled}
        onChange={(_, next) => onChange(next)}
        slotProps={{
          input: {
            "aria-labelledby": labelId,
            "aria-describedby": hintId,
          },
        }}
      />
    }
    label={
      <Box>
        <Typography id={labelId} variant="body2" sx={{ fontWeight: 600 }}>
          <FormattedMessage defaultMessage="Replacement" />
        </Typography>
        <Typography id={hintId} variant="body2" color="text.secondary">
          <FormattedMessage defaultMessage="Swap what you said for the spelling you want." />
        </Typography>
      </Box>
    }
  />
);

/**
 * The fields for whichever mode is active.
 *
 * The two modes ask for different things, so this is the one place the dialog
 * has to branch. Keeping it out of the dialog body leaves that body reading as
 * a sequence: explanation, switch, fields, actions.
 */
const ModeFields = ({
  isReplacement,
  autoFocusGlossary,
  glossaryInputRef,
  sourceValue,
  destinationValue,
  glossaryText,
  readOnly,
  onSourceChange,
  onDestinationChange,
  onGlossaryChange,
}: {
  isReplacement: boolean;
  readOnly: boolean;
  autoFocusGlossary: boolean;
  glossaryInputRef: React.RefObject<HTMLTextAreaElement | null>;
  sourceValue: string;
  destinationValue: string;
  glossaryText: string;
  onSourceChange: (value: string) => void;
  onDestinationChange: (value: string) => void;
  onGlossaryChange: (value: string) => void;
}) => {
  const intl = useIntl();
  return (
    <Box sx={{ mt: 2.5 }}>
      {isReplacement ? (
        <ReplacementFields
          sourceValue={sourceValue}
          destinationValue={destinationValue}
          readOnly={readOnly}
          onSourceChange={onSourceChange}
          onDestinationChange={onDestinationChange}
        />
      ) : (
        <TextField
          autoFocus={autoFocusGlossary}
          inputRef={glossaryInputRef}
          fullWidth
          multiline
          minRows={3}
          maxRows={8}
          label={<FormattedMessage defaultMessage="Term or terms" />}
          slotProps={{ htmlInput: { readOnly } }}
          placeholder={intl.formatMessage({ defaultMessage: "Enter a term" })}
          value={glossaryText}
          onChange={(e) => onGlossaryChange(e.target.value)}
        />
      )}
    </Box>
  );
};

/**
 * "Add", or "Add 3 terms" when a multi-line paste is about to create several.
 *
 * The count is the only thing that tells a person what the button will do with
 * the block of text above it, so it is derived here rather than left to the
 * button's call site.
 */
const AddButtonLabel = ({
  isReplacement,
  termCount,
}: {
  isReplacement: boolean;
  termCount: number;
}) =>
  !isReplacement && termCount > 1 ? (
    <FormattedMessage
      defaultMessage="Add {count} terms"
      values={{ count: termCount }}
    />
  ) : (
    <FormattedMessage defaultMessage="Add" />
  );

/**
 * Whether the current input can be saved.
 *
 * A replacement needs both halves, because one half alone would rewrite every
 * occurrence into nothing. A glossary can take one or many terms, and blank
 * lines are dropped rather than counted.
 */
const hasSavableTerm = ({
  isReplacement,
  source,
  destination,
  glossaryCount,
}: {
  isReplacement: boolean;
  source: string;
  destination: string;
  glossaryCount: number;
}) => {
  if (!isReplacement) return glossaryCount > 0;
  return source.trim().length > 0 && destination.trim().length > 0;
};

const useAddTermForm = ({
  open,
  onClose,
  onAddGlossaryTerms,
  onAddReplacement,
}: Pick<
  AddTermDialogProps,
  "open" | "onClose" | "onAddGlossaryTerms" | "onAddReplacement"
>) => {
  const [isReplacement, setIsReplacement] = useState(false);
  // Only the first field mount may request focus. Remounting either mode after
  // using the switch must not pull keyboard focus away from that switch.
  const [hasSwitchedMode, setHasSwitchedMode] = useState(false);
  const [glossaryText, setGlossaryText] = useState("");
  const [sourceValue, setSourceValue] = useState("");
  const [destinationValue, setDestinationValue] = useState("");
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const session = useRef(0);

  useEffect(
    () => () => {
      controller.current?.abort();
      session.current += 1;
    },
    [],
  );
  useEffect(() => {
    controller.current?.abort();
    controller.current = null;
    session.current += 1;
    inFlight.current = false;
    setSaveStatus("idle");
    if (!open) {
      setHasSwitchedMode(false);
      return;
    }
    setIsReplacement(false);
    setGlossaryText("");
    setSourceValue("");
    setDestinationValue("");
  }, [open]);

  const glossaryTerms = useMemo(
    () =>
      glossaryText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    [glossaryText],
  );

  const canSave = hasSavableTerm({
    isReplacement,
    source: sourceValue,
    destination: destinationValue,
    glossaryCount: glossaryTerms.length,
  });

  const save = useCallback(async () => {
    if (!canSave || inFlight.current || saveStatus !== "idle") return;
    inFlight.current = true;
    const currentSession = session.current;
    const saveController = new AbortController();
    controller.current = saveController;
    setSaveStatus("saving");
    try {
      if (isReplacement) {
        await onAddReplacement(
          sourceValue.trim(),
          destinationValue.trim(),
          saveController.signal,
        );
      } else {
        await onAddGlossaryTerms(glossaryTerms, saveController.signal);
      }
      if (session.current === currentSession) onClose();
    } catch {
      if (session.current === currentSession) setSaveStatus("uncertain");
    } finally {
      if (session.current === currentSession) {
        inFlight.current = false;
        controller.current = null;
      }
    }
  }, [
    canSave,
    saveStatus,
    isReplacement,
    sourceValue,
    destinationValue,
    glossaryTerms,
    onAddReplacement,
    onAddGlossaryTerms,
    onClose,
  ]);

  return {
    isReplacement,
    setIsReplacement: (value: boolean) => {
      setHasSwitchedMode(true);
      setIsReplacement(value);
    },
    autoFocusGlossary: !hasSwitchedMode,
    glossaryText,
    setGlossaryText,
    sourceValue,
    setSourceValue,
    destinationValue,
    setDestinationValue,
    glossaryTerms,
    canSave,
    saveStatus,
    save,
    abandonPending: () => {
      controller.current?.abort();
      controller.current = null;
      session.current += 1;
    },
  };
};

const TermSaveFeedback = ({
  status,
  active,
  isReplacement,
  sourceValue,
  destinationValue,
  glossaryText,
}: {
  status: SaveStatus;
  active: boolean;
  isReplacement: boolean;
  sourceValue: string;
  destinationValue: string;
  glossaryText: string;
}) => {
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const intl = useIntl();
  const draftToCopy = isReplacement
    ? `${intl.formatMessage({ defaultMessage: "Original term" })}: ${sourceValue}\n${intl.formatMessage({ defaultMessage: "Replacement term" })}: ${destinationValue}`
    : glossaryText;
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">(
    "idle",
  );
  // The alert is a live region, so focus belongs on the recovery action rather
  // than on the announcement that precedes it.
  useEffect(() => {
    if (active && status === "uncertain") copyButtonRef.current?.focus();
  }, [status, active]);
  useEffect(() => {
    setCopyStatus("idle");
  }, [draftToCopy]);
  const copyDraft = async () => {
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(draftToCopy);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };
  if (status === "saving") {
    return (
      <Typography role="status" variant="body2" sx={visuallyHidden}>
        <FormattedMessage defaultMessage="Saving..." />
      </Typography>
    );
  }
  if (status !== "uncertain") return null;
  return (
    <Box sx={{ mt: 2 }}>
      <Box sx={{ display: "flex", alignItems: "flex-start", gap: 1 }}>
        <Alert severity="warning" sx={{ flex: 1 }}>
          <FormattedMessage defaultMessage="Some terms may have been added. Copy your text. Check your dictionary; adding them again could create duplicates." />
        </Alert>
        <Button
          ref={copyButtonRef}
          size="small"
          color="inherit"
          startIcon={
            copyStatus === "copied" ? <Check size={16} /> : <Copy size={16} />
          }
          onClick={() => void copyDraft()}
          sx={{ mt: 0.5, flexShrink: 0 }}
        >
          {copyStatus === "copied" ? (
            <FormattedMessage defaultMessage="Copied to clipboard" />
          ) : (
            <FormattedMessage defaultMessage="Copy text" />
          )}
        </Button>
      </Box>
      {copyStatus === "failed" && (
        <Typography role="status" variant="body2" sx={{ mt: 0.5 }}>
          <FormattedMessage defaultMessage="Copy failed. Select the text and copy it manually." />
        </Typography>
      )}
    </Box>
  );
};

const TermDiscardConfirmation = ({
  open,
  status,
  onCancel,
  onConfirm,
  onExited,
}: {
  open: boolean;
  status: SaveStatus;
  onCancel: () => void;
  onConfirm: () => void;
  onExited: () => void;
}) => (
  <ConfirmDialog
    isOpen={open}
    title={<FormattedMessage defaultMessage="Discard changes?" />}
    content={
      status !== "idle" ? (
        <FormattedMessage defaultMessage="Saving may finish after you close. Cancel to copy your text; adding it again could create duplicates." />
      ) : (
        <FormattedMessage defaultMessage="You have unsaved changes. Closing now loses them." />
      )
    }
    onCancel={onCancel}
    onConfirm={onConfirm}
    onExited={onExited}
    compactViewport
    cancelButtonProps={{ autoFocus: true }}
    confirmLabel={<FormattedMessage defaultMessage="Discard" />}
    confirmButtonProps={{ color: "warning" }}
  />
);

/**
 * This dialog folds its own body earlier than the shared 220px rung: the
 * original/replacement pair plus the switch needs the width, so the actions
 * row and the title start tightening at 340px of paper.
 */
const ADD_TERM_NARROW_CONTAINER_QUERY = containerQuery(340);

const termDialogPaperSx = (theme: Theme) => ({
  ...(typeof chromeDialogPaperSx === "function"
    ? chromeDialogPaperSx(theme)
    : {}),
  containerType: "inline-size",
  [compactDialogQuery]: {
    m: 1.5,
    width: "calc(100% - 24px)",
    maxHeight: "calc(100% - 24px)",
  },
  [ADD_TERM_NARROW_CONTAINER_QUERY]: {
    "& .MuiDialogTitle-root": {
      flexShrink: 0,
      px: 1.5,
      py: 1.5,
      overflowWrap: "anywhere",
    },
    "& .MuiDialogContent-root": {
      flex: "1 1 auto",
      minHeight: 0,
      overflowY: "auto",
      px: 1.5,
    },
    "& .MuiDialogActions-root": {
      display: "flex",
      flex: "0 0 auto",
      flexWrap: "nowrap",
      gap: 0.5,
      justifyContent: "space-between",
      px: 1,
      py: 0.5,
      "& > :not(style) ~ :not(style)": { ml: 0 },
      "& > .MuiButton-root": {
        minWidth: 0,
        px: 1,
        py: 0.5,
        fontSize: (theme: Theme) => theme.typography.labelSmall?.fontSize ?? 13,
        whiteSpace: "nowrap",
      },
    },
  },
});

const TermDialogDescription = ({
  isReplacement,
}: {
  isReplacement: boolean;
}) => (
  <Typography
    variant="body2"
    sx={{ color: "text.secondary", textWrap: "pretty" }}
  >
    {isReplacement ? (
      <FormattedMessage defaultMessage="Replace one word or phrase with another whenever mausVoice hears it." />
    ) : (
      <FormattedMessage defaultMessage="Add words mausVoice should expect, so it spells names and jargon the way you do. Add multiple terms at once by putting each on a new line." />
    )}
  </Typography>
);

const TermDialogAddButton = ({
  saveStatus,
  canSave,
  isReplacement,
  termCount,
  onSave,
}: {
  saveStatus: SaveStatus;
  canSave: boolean;
  isReplacement: boolean;
  termCount: number;
  onSave: () => void;
}) => (
  <Button
    variant="contained"
    startIcon={
      saveStatus === "saving" ? undefined : (
        <Check size={18} strokeWidth={1.9} aria-hidden />
      )
    }
    onClick={onSave}
    aria-disabled={saveStatus !== "idle" || undefined}
    disabled={!canSave}
    sx={{ '&[aria-disabled="true"]': { opacity: 0.55 } }}
  >
    {saveStatus === "saving" ? (
      <FormattedMessage defaultMessage="Saving..." />
    ) : (
      <AddButtonLabel isReplacement={isReplacement} termCount={termCount} />
    )}
  </Button>
);

const focusTermFieldAfterDialogEntry = (
  paper: HTMLDivElement | null,
  field: HTMLTextAreaElement | null,
) => {
  // The focus trap can win over autoFocus while the dialog opens. Never
  // override a control the user has already focused.
  if (document.activeElement === paper) field?.focus();
};

export const AddTermDialog = ({
  open,
  onClose,
  onAddGlossaryTerms,
  onAddReplacement,
}: AddTermDialogProps) => {
  const titleId = useDialogTitleId();
  const replacementId = useId();
  const replacementHintId = useId();
  const paperRef = useRef<HTMLDivElement>(null);
  const glossaryInputRef = useRef<HTMLTextAreaElement>(null);
  const discardAfterExit = useRef(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [confirmationActive, setConfirmationActive] = useState(false);
  const form = useAddTermForm({
    open,
    onClose,
    onAddGlossaryTerms,
    onAddReplacement,
  });

  useEffect(() => {
    if (!open) {
      setDiscardOpen(false);
      setConfirmationActive(false);
      discardAfterExit.current = false;
    }
  }, [open]);

  const requestClose = () => {
    if (form.glossaryText || form.sourceValue || form.destinationValue) {
      setConfirmationActive(true);
      setDiscardOpen(true);
    } else {
      onClose();
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onClose={requestClose}
        maxWidth="xs"
        fullWidth
        aria-labelledby={titleId}
        slotProps={{
          paper: {
            ref: paperRef,
            sx: termDialogPaperSx,
          },
          transition: {
            onEntered: () =>
              focusTermFieldAfterDialogEntry(
                paperRef.current,
                glossaryInputRef.current,
              ),
          },
        }}
      >
        <DialogTitleWithClose onClose={requestClose} titleId={titleId}>
          <FormattedMessage defaultMessage="Add term" />
        </DialogTitleWithClose>

        <DialogContent>
          <TermDialogDescription isReplacement={form.isReplacement} />

          <ReplacementModeToggle
            checked={form.isReplacement}
            onChange={form.setIsReplacement}
            labelId={replacementId}
            hintId={replacementHintId}
            disabled={form.saveStatus !== "idle"}
          />

          <ModeFields
            isReplacement={form.isReplacement}
            autoFocusGlossary={form.autoFocusGlossary}
            glossaryInputRef={glossaryInputRef}
            sourceValue={form.sourceValue}
            destinationValue={form.destinationValue}
            glossaryText={form.glossaryText}
            readOnly={form.saveStatus !== "idle"}
            onSourceChange={form.setSourceValue}
            onDestinationChange={form.setDestinationValue}
            onGlossaryChange={form.setGlossaryText}
          />
          <TermSaveFeedback
            status={form.saveStatus}
            active={!confirmationActive}
            isReplacement={form.isReplacement}
            sourceValue={form.sourceValue}
            destinationValue={form.destinationValue}
            glossaryText={form.glossaryText}
          />
        </DialogContent>

        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button variant="text" onClick={requestClose}>
            <FormattedMessage defaultMessage="Cancel" />
          </Button>
          <TermDialogAddButton
            saveStatus={form.saveStatus}
            canSave={form.canSave}
            isReplacement={form.isReplacement}
            termCount={form.glossaryTerms.length}
            onSave={() => void form.save()}
          />
        </DialogActions>
      </Dialog>
      <TermDiscardConfirmation
        open={open && discardOpen}
        status={form.saveStatus}
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          form.abandonPending();
          discardAfterExit.current = true;
          setDiscardOpen(false);
        }}
        onExited={() => {
          setConfirmationActive(false);
          if (discardAfterExit.current) {
            discardAfterExit.current = false;
            onClose();
          }
        }}
      />
    </>
  );
};
