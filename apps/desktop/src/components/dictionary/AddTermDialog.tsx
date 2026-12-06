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
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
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
        autoFocus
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
  const [glossaryText, setGlossaryText] = useState("");
  const [sourceValue, setSourceValue] = useState("");
  const [destinationValue, setDestinationValue] = useState("");

  useEffect(() => {
    if (!open) return;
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
    setIsReplacement,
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
  const intl = useIntl();
  const titleId = useDialogTitleId();
  const replacementId = useId();
  const form = useAddTermForm({
    open,
    onClose,
    onAddGlossaryTerms,
    onAddReplacement,
  });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="xs"
      fullWidth
      aria-labelledby={titleId}
    >
      <DialogTitleWithClose onClose={onClose} titleId={titleId}>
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

        <FormControlLabel
          sx={{ mt: 2, ml: 0, width: "100%" }}
          control={
            <Switch
              checked={form.isReplacement}
              onChange={(_, checked) => form.setIsReplacement(checked)}
              slotProps={{ input: { "aria-labelledby": replacementId } }}
            />
          }
          label={
            <Box>
              <Typography
                id={replacementId}
                variant="body2"
                sx={{ fontWeight: 600 }}
              >
                <FormattedMessage defaultMessage="Replacement" />
              </Typography>
              <Typography variant="body2" color="text.secondary">
                <FormattedMessage defaultMessage="Swap what you said for the spelling you want." />
              </Typography>
            </Box>
          }
        />

        <Box sx={{ mt: 2.5 }}>
          {form.isReplacement ? (
            <ReplacementFields
              sourceValue={form.sourceValue}
              destinationValue={form.destinationValue}
              onSourceChange={form.setSourceValue}
              onDestinationChange={form.setDestinationValue}
            />
          ) : (
            <TextField
              autoFocus
              fullWidth
              multiline
              minRows={3}
              maxRows={8}
              label={<FormattedMessage defaultMessage="Term or terms" />}
              placeholder={intl.formatMessage({
                defaultMessage: "Enter a term",
              })}
              value={form.glossaryText}
              onChange={(e) => form.setGlossaryText(e.target.value)}
            />
          )}
        </Box>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button variant="text" onClick={onClose}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button
          variant="contained"
          startIcon={<Check size={18} strokeWidth={1.9} aria-hidden />}
          onClick={form.save}
          disabled={!form.canSave}
        >
          {!form.isReplacement && form.glossaryTerms.length > 1 ? (
            <FormattedMessage
              defaultMessage="Add {count} terms"
              values={{ count: form.glossaryTerms.length }}
            />
          ) : (
            <FormattedMessage defaultMessage="Add" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
