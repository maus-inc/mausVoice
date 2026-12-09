import { ArrowDown, Check } from "lucide-react";
import {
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
import { ConfirmDialog } from "../common/ConfirmDialog";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";

type AddTermDialogProps = {
  open: boolean;
  onClose: () => void;
  onAddGlossaryTerms: (terms: string[]) => void;
  onAddReplacement: (source: string, destination: string) => void;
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
  onSourceChange,
  onDestinationChange,
}: {
  sourceValue: string;
  destinationValue: string;
  onSourceChange: (value: string) => void;
  onDestinationChange: (value: string) => void;
}) => {
  const intl = useIntl();
  return (
    <Stack spacing={1.5}>
      <TextField
        fullWidth
        label={<FormattedMessage defaultMessage="Original term" />}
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
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  labelId: string;
  hintId: string;
}) => (
  <FormControlLabel
    sx={{ mt: 2, ml: 0, width: "100%" }}
    control={
      <Switch
        checked={checked}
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
  onSourceChange,
  onDestinationChange,
  onGlossaryChange,
}: {
  isReplacement: boolean;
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

  useEffect(() => {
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

  const save = useCallback(() => {
    if (!canSave) return;
    if (isReplacement) {
      onAddReplacement(sourceValue.trim(), destinationValue.trim());
    } else {
      onAddGlossaryTerms(glossaryTerms);
    }
    onClose();
  }, [
    canSave,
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
    save,
  };
};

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
  const form = useAddTermForm({
    open,
    onClose,
    onAddGlossaryTerms,
    onAddReplacement,
  });

  useEffect(() => {
    if (!open) {
      setDiscardOpen(false);
      discardAfterExit.current = false;
    }
  }, [open]);

  const requestClose = () => {
    if (form.glossaryText || form.sourceValue || form.destinationValue) {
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
          paper: { ref: paperRef },
          transition: {
            onEntered: () => {
              // The focus trap can win over autoFocus while the dialog opens.
              // Never override a control the user has already focused.
              if (document.activeElement === paperRef.current) {
                glossaryInputRef.current?.focus();
              }
            },
          },
        }}
      >
        <DialogTitleWithClose onClose={requestClose} titleId={titleId}>
          <FormattedMessage defaultMessage="Add term" />
        </DialogTitleWithClose>

        <DialogContent>
          <Typography
            variant="body2"
            sx={{ color: "text.secondary", textWrap: "pretty" }}
          >
            {form.isReplacement ? (
              <FormattedMessage defaultMessage="Replace one word or phrase with another whenever mausVoice hears it." />
            ) : (
              <FormattedMessage defaultMessage="Add words mausVoice should expect, so it spells names and jargon the way you do. Add multiple terms at once by putting each on a new line." />
            )}
          </Typography>

          <ReplacementModeToggle
            checked={form.isReplacement}
            onChange={form.setIsReplacement}
            labelId={replacementId}
            hintId={replacementHintId}
          />

          <ModeFields
            isReplacement={form.isReplacement}
            autoFocusGlossary={form.autoFocusGlossary}
            glossaryInputRef={glossaryInputRef}
            sourceValue={form.sourceValue}
            destinationValue={form.destinationValue}
            glossaryText={form.glossaryText}
            onSourceChange={form.setSourceValue}
            onDestinationChange={form.setDestinationValue}
            onGlossaryChange={form.setGlossaryText}
          />
        </DialogContent>

        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button variant="text" onClick={requestClose}>
            <FormattedMessage defaultMessage="Cancel" />
          </Button>
          <Button
            variant="contained"
            startIcon={<Check size={18} strokeWidth={1.9} aria-hidden />}
            onClick={form.save}
            disabled={!form.canSave}
          >
            <AddButtonLabel
              isReplacement={form.isReplacement}
              termCount={form.glossaryTerms.length}
            />
          </Button>
        </DialogActions>
      </Dialog>
      <ConfirmDialog
        isOpen={open && discardOpen}
        title={<FormattedMessage defaultMessage="Discard changes?" />}
        content={
          <FormattedMessage defaultMessage="You have unsaved changes. Closing now loses them." />
        }
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          discardAfterExit.current = true;
          setDiscardOpen(false);
        }}
        onExited={() => {
          if (discardAfterExit.current) {
            discardAfterExit.current = false;
            onClose();
          }
        }}
        cancelButtonProps={{ autoFocus: true }}
        confirmLabel={<FormattedMessage defaultMessage="Discard" />}
        confirmButtonProps={{ color: "warning" }}
      />
    </>
  );
};
