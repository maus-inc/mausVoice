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
export const AddTermDialog = ({
  open,
  onClose,
  onAddGlossaryTerms,
  onAddReplacement,
}: AddTermDialogProps) => {
  const intl = useIntl();
  const titleId = useDialogTitleId();
  const replacementId = useId();
  const [isReplacement, setIsReplacement] = useState(false);
  const [glossaryText, setGlossaryText] = useState("");
  const [sourceValue, setSourceValue] = useState("");
  const [destinationValue, setDestinationValue] = useState("");

  useEffect(() => {
    if (open) {
      setIsReplacement(false);
      setGlossaryText("");
      setSourceValue("");
      setDestinationValue("");
    }
  }, [open]);

  const glossaryTerms = useMemo(
    () =>
      glossaryText
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    [glossaryText],
  );

  const canSave = isReplacement
    ? sourceValue.trim().length > 0 && destinationValue.trim().length > 0
    : glossaryTerms.length > 0;

  const handleSave = useCallback(() => {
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
          {isReplacement ? (
            <FormattedMessage defaultMessage="Replace one word or phrase with another whenever mausVoice hears it." />
          ) : (
            <FormattedMessage defaultMessage="Add words mausVoice should expect, so it spells names and jargon the way you do. Add multiple terms at once by putting each on a new line." />
          )}
        </Typography>

        <FormControlLabel
          sx={{ mt: 2, ml: 0, width: "100%" }}
          control={
            <Switch
              checked={isReplacement}
              onChange={(_, checked) => setIsReplacement(checked)}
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
          {isReplacement ? (
            <Stack spacing={1.5}>
              <TextField
                autoFocus
                fullWidth
                label={<FormattedMessage defaultMessage="Original term" />}
                placeholder={intl.formatMessage({
                  defaultMessage: "What you say",
                })}
                value={sourceValue}
                onChange={(e) => setSourceValue(e.target.value)}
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
                onChange={(e) => setDestinationValue(e.target.value)}
              />
            </Stack>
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
              value={glossaryText}
              onChange={(e) => setGlossaryText(e.target.value)}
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
          onClick={handleSave}
          disabled={!canSave}
        >
          {!isReplacement && glossaryTerms.length > 1 ? (
            <FormattedMessage
              defaultMessage="Add {count} terms"
              values={{ count: glossaryTerms.length }}
            />
          ) : (
            <FormattedMessage defaultMessage="Add" />
          )}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
