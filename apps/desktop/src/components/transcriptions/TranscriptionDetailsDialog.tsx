import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import EditRoundedIcon from "@mui/icons-material/EditRounded";
import ReplayRoundedIcon from "@mui/icons-material/ReplayRounded";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { getRec } from "@maus-inc/utilities";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  closeTranscriptionDetailsDialog,
  openRetranscribeDialog,
} from "../../actions/transcriptions.actions";
import { useAppStore } from "../../store";
import {
  useTranscriptionModelLabels,
  useTranscriptionTextLabels,
} from "./use-transcription-details-labels";
import { TranscriptionTextBlock } from "./TranscriptionTextBlock";
import {
  useFinalTranscriptEditor,
  type FinalTranscriptEditor,
} from "./use-final-transcript-editor";

const DetailField = ({
  label,
  value,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
}) => (
  <Box>
    <Typography variant="caption" sx={{ color: "text.secondary" }}>
      {label}
    </Typography>
    <Typography variant="body2" sx={{ fontWeight: 600 }}>
      {value}
    </Typography>
  </Box>
);

const TranscriptSaveFeedback = ({
  feedback,
  onDismiss,
  dismissLabel,
  canDismiss,
}: {
  feedback: FinalTranscriptEditor["saveFeedback"];
  onDismiss: () => void;
  dismissLabel: string;
  canDismiss: boolean;
}) =>
  feedback && (
    <Box sx={{ px: 3, pb: 1, flexShrink: 0 }}>
      <Alert
        severity={feedback.mode}
        role={feedback.mode === "error" ? "alert" : "status"}
        tabIndex={0}
        onClose={canDismiss ? onDismiss : undefined}
        closeText={dismissLabel}
        variant="outlined"
        sx={{
          boxShadow: "none",
          overflowWrap: "anywhere",
          maxHeight: "35vh",
          overflowY: "auto",
          // Let the focusable alert itself scroll; MUI's nested message
          // scroller cannot be reached reliably with the keyboard.
          "& .MuiAlert-message": { overflow: "visible" },
        }}
      >
        {feedback.earlier ? (
          <FormattedMessage
            defaultMessage="Earlier transcript save: {result}"
            values={{ result: feedback.message }}
          />
        ) : (
          feedback.message
        )}
      </Alert>
    </Box>
  );

export const TranscriptionDetailsDialog = () => {
  const intl = useIntl();
  const finalLabelId = useId();
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const focusCloseOnSave = useRef(false);
  const wasEditingFinal = useRef(false);
  const open = useAppStore((state) => state.transcriptions.detailsDialogOpen);
  const transcription = useAppStore((state) => {
    const transcriptionId = state.transcriptions.detailsDialogTranscriptionId;
    if (!transcriptionId) {
      return null;
    }
    return getRec(state.transcriptionById, transcriptionId);
  });
  const apiKeysById = useAppStore((state) => state.apiKeyById);

  const isRetranscribing = useAppStore((state) =>
    transcription?.id
      ? state.transcriptions.retranscribingIds.includes(transcription.id)
      : false,
  );
  const didRetranscribe = useAppStore((state) =>
    transcription?.id
      ? state.transcriptions.retranscriptionSuccessIds.includes(
          transcription.id,
        )
      : false,
  );

  const retranscribeResultIcon = didRetranscribe ? (
    <CheckCircleRoundedIcon color="success" />
  ) : (
    <ReplayRoundedIcon />
  );

  const modelLabels = useTranscriptionModelLabels({
    transcription,
    apiKeysById,
  });
  const {
    transcriptionModeLabel,
    postProcessModeLabel,
    transcriptionApiKeyLabel,
    postProcessApiKeyLabel,
    modelSizeLabel,
    deviceLabel,
    postProcessDeviceLabel,
    postProcessModelLabel,
  } = modelLabels;

  const finalTranscriptText = transcription?.transcript ?? "";

  const textLabels = useTranscriptionTextLabels({ transcription, intl });
  const {
    transcriptionPrompt,
    rawTranscriptText,
    sanitizedTranscriptText,
    postProcessPrompt,
    transcriptionDurationLabel,
    postprocessDurationLabel,
    warnings,
  } = textLabels;

  const editor = useFinalTranscriptEditor({
    transcriptionId: transcription?.id,
    open,
    finalTranscriptText,
    intl,
  });
  const {
    isEditingFinal,
    finalDraft,
    setFinalDraft,
    isSavingFinal,
    isSaveUnconfirmed,
    saveFeedback,
    clearSaveFeedback,
    finalDraftRef,
    startEditingFinal,
    cancelEditingFinal,
    handleSaveFinal,
  } = editor;

  useLayoutEffect(() => {
    if (!isSavingFinal || !focusCloseOnSave.current) return;
    focusCloseOnSave.current = false;
    if (
      document.activeElement === document.body ||
      document.activeElement === saveButtonRef.current
    ) {
      closeButtonRef.current?.focus({ preventScroll: true });
    }
  }, [isSavingFinal]);

  useEffect(() => {
    if (
      wasEditingFinal.current &&
      !isEditingFinal &&
      open &&
      document.activeElement === document.body
    ) {
      editButtonRef.current?.focus();
    }
    wasEditingFinal.current = isEditingFinal;
  }, [isEditingFinal, open]);

  return (
    <Dialog
      open={open}
      onClose={closeTranscriptionDetailsDialog}
      fullWidth
      maxWidth="sm"
    >
      <DialogTitle>
        <FormattedMessage defaultMessage="Transcription Details" />
      </DialogTitle>
      <TranscriptSaveFeedback
        canDismiss={!isSaveUnconfirmed}
        feedback={saveFeedback}
        dismissLabel={intl.formatMessage({
          defaultMessage: "Dismiss notification",
        })}
        onDismiss={() => {
          clearSaveFeedback();
          closeButtonRef.current?.focus({ preventScroll: true });
        }}
      />
      <DialogContent dividers>
        {transcription ? (
          <Stack spacing={3}>
            <Box>
              <Typography
                variant="overline"
                sx={{
                  color: "text.secondary",
                }}
              >
                <FormattedMessage defaultMessage="Outputs" />
              </Typography>
              <Stack spacing={1.25} sx={{ mt: 1 }}>
                <TranscriptionTextBlock
                  label={
                    <FormattedMessage defaultMessage="Raw transcription" />
                  }
                  value={rawTranscriptText}
                  placeholder={
                    <FormattedMessage defaultMessage="Raw transcript unavailable." />
                  }
                  monospace
                />
                {sanitizedTranscriptText && (
                  <TranscriptionTextBlock
                    label={
                      <FormattedMessage defaultMessage="After replacements" />
                    }
                    value={sanitizedTranscriptText}
                    monospace
                  />
                )}
                {isEditingFinal ? (
                  <Box>
                    <Typography
                      id={finalLabelId}
                      variant="caption"
                      sx={{
                        color: "text.secondary",
                      }}
                    >
                      <FormattedMessage defaultMessage="Final transcription" />
                    </Typography>
                    <TextField
                      inputRef={finalDraftRef}
                      slotProps={{
                        htmlInput: {
                          "aria-labelledby": finalLabelId,
                          readOnly: isSaveUnconfirmed,
                        },
                      }}
                      fullWidth
                      multiline
                      minRows={3}
                      value={finalDraft}
                      onChange={(event) => setFinalDraft(event.target.value)}
                      disabled={isSavingFinal}
                      sx={{ mt: 0.5 }}
                    />
                    <Stack
                      direction="row"
                      spacing={1}
                      sx={{ justifyContent: "flex-end", mt: 1 }}
                    >
                      <Button
                        size="small"
                        variant="text"
                        startIcon={<CloseRoundedIcon />}
                        onClick={cancelEditingFinal}
                        disabled={isSavingFinal || isSaveUnconfirmed}
                      >
                        <FormattedMessage defaultMessage="Cancel" />
                      </Button>
                      <Button
                        size="small"
                        variant="contained"
                        aria-busy={isSavingFinal}
                        startIcon={
                          isSavingFinal ? (
                            <CircularProgress
                              size={16}
                              color="inherit"
                              aria-hidden="true"
                            />
                          ) : (
                            <CheckRoundedIcon />
                          )
                        }
                        ref={saveButtonRef}
                        onClick={(event) => {
                          focusCloseOnSave.current =
                            document.activeElement === event.currentTarget;
                          void handleSaveFinal();
                        }}
                        disabled={
                          isSavingFinal ||
                          isSaveUnconfirmed ||
                          finalDraft.trim().length === 0
                        }
                      >
                        <FormattedMessage defaultMessage="Save" />
                      </Button>
                    </Stack>
                  </Box>
                ) : (
                  <Box>
                    <TranscriptionTextBlock
                      label={
                        <FormattedMessage defaultMessage="Final transcription" />
                      }
                      value={finalTranscriptText}
                      placeholder={
                        <FormattedMessage defaultMessage="Final transcript unavailable." />
                      }
                      monospace
                    />
                    {finalTranscriptText.trim().length > 0 && (
                      <Button
                        ref={editButtonRef}
                        size="small"
                        startIcon={<EditRoundedIcon />}
                        onClick={startEditingFinal}
                        disabled={isSaveUnconfirmed}
                        sx={{ mt: 0.5 }}
                      >
                        <FormattedMessage defaultMessage="Edit" />
                      </Button>
                    )}
                  </Box>
                )}
              </Stack>
            </Box>

            {warnings.length > 0 && (
              <>
                <Divider />

                <Box>
                  <Typography
                    variant="overline"
                    sx={{
                      color: "text.secondary",
                    }}
                  >
                    <FormattedMessage defaultMessage="Warnings" />
                  </Typography>
                  <Stack spacing={1} sx={{ mt: 1 }}>
                    {warnings.map((warning, index) => (
                      <Box
                        key={`warning-${index}`}
                        sx={(theme) => ({
                          p: 1,
                          borderRadius: 1,
                          bgcolor:
                            theme.vars?.palette.level1 ??
                            theme.palette.background.default,
                        })}
                      >
                        <Typography
                          variant="body2"
                          sx={(theme) => ({
                            color:
                              theme.vars?.palette.warning?.main ??
                              theme.palette.warning.main,
                          })}
                        >
                          {warning}
                        </Typography>
                      </Box>
                    ))}
                  </Stack>
                </Box>
              </>
            )}

            {(transcriptionDurationLabel || postprocessDurationLabel) && (
              <>
                <Divider />

                <Box>
                  <Typography
                    variant="overline"
                    sx={{
                      color: "text.secondary",
                    }}
                  >
                    <FormattedMessage defaultMessage="Performance" />
                  </Typography>
                  <Stack spacing={1.25} sx={{ mt: 1 }}>
                    {transcriptionDurationLabel && (
                      <DetailField
                        label={
                          <FormattedMessage defaultMessage="Transcription Duration" />
                        }
                        value={transcriptionDurationLabel}
                      />
                    )}
                    {postprocessDurationLabel && (
                      <DetailField
                        label={
                          <FormattedMessage defaultMessage="Post-processing Duration" />
                        }
                        value={postprocessDurationLabel}
                      />
                    )}
                  </Stack>
                </Box>
              </>
            )}

            <Divider />

            <Box>
              <Typography
                variant="overline"
                sx={{
                  color: "text.secondary",
                }}
              >
                <FormattedMessage defaultMessage="Transcription Step" />
              </Typography>
              <Stack spacing={1.25} sx={{ mt: 1 }}>
                <DetailField
                  label={<FormattedMessage defaultMessage="Mode" />}
                  value={transcriptionModeLabel}
                />
                <DetailField
                  label={<FormattedMessage defaultMessage="Device" />}
                  value={deviceLabel}
                />
                <DetailField
                  label={<FormattedMessage defaultMessage="Model Size" />}
                  value={modelSizeLabel}
                />
                <DetailField
                  label={<FormattedMessage defaultMessage="API key" />}
                  value={transcriptionApiKeyLabel}
                />
                <TranscriptionTextBlock
                  label={<FormattedMessage defaultMessage="Prompt" />}
                  value={transcriptionPrompt}
                  placeholder={
                    <FormattedMessage defaultMessage="No custom prompt applied." />
                  }
                  monospace
                />
              </Stack>
            </Box>

            <Divider />

            <Box>
              <Typography
                variant="overline"
                sx={{
                  color: "text.secondary",
                }}
              >
                <FormattedMessage defaultMessage="Post-processing Step" />
              </Typography>
              <Stack spacing={1.25} sx={{ mt: 1 }}>
                <DetailField
                  label={<FormattedMessage defaultMessage="Mode" />}
                  value={postProcessModeLabel}
                />
                <DetailField
                  label={<FormattedMessage defaultMessage="Processor" />}
                  value={postProcessDeviceLabel}
                />
                <DetailField
                  label={<FormattedMessage defaultMessage="Model" />}
                  value={postProcessModelLabel}
                />
                <DetailField
                  label={<FormattedMessage defaultMessage="API key" />}
                  value={postProcessApiKeyLabel}
                />
                <TranscriptionTextBlock
                  label={<FormattedMessage defaultMessage="Prompt" />}
                  value={postProcessPrompt}
                  placeholder={
                    <FormattedMessage defaultMessage="No LLM post-processing was applied." />
                  }
                  monospace
                />
              </Stack>
            </Box>
          </Stack>
        ) : (
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Metadata unavailable for this transcription." />
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button
          aria-busy={isRetranscribing}
          startIcon={
            isRetranscribing ? (
              <CircularProgress size={16} color="inherit" aria-hidden="true" />
            ) : (
              retranscribeResultIcon
            )
          }
          onClick={() => {
            if (transcription?.id) {
              closeTranscriptionDetailsDialog();
              openRetranscribeDialog(transcription.id);
            }
          }}
          disabled={isRetranscribing || !transcription}
        >
          <FormattedMessage defaultMessage="Retranscribe" />
        </Button>
        <Button ref={closeButtonRef} onClick={closeTranscriptionDetailsDialog}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};
