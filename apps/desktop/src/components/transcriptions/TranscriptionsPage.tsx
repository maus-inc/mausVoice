import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import type { Tone } from "@maus-inc/types";
import { getRec } from "@maus-inc/utilities";
import { Check, FileUp } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { importAudioFile } from "../../actions/transcriptions.actions";
import type { TranscriptionsState } from "../../state/transcriptions.state";
import { useAppStore } from "../../store";
import { threadDayGroup, type ThreadDayGroup } from "../../utils/date.utils";
import { refreshVisibleTranscriptions } from "../../utils/visible-transcriptions";
import { HistoryListSkeleton } from "./HistoryListSkeleton";
import { TranscriptionsSideEffects } from "./TranscriptionsSideEffects";
import { TranscriptionRow } from "./TranscriptRow";
import { ScrollListPage } from "../common/ScrollListPage";
import {
  AUTO_LANGUAGE,
  type DictationLanguageCode,
  getRenderSafeLanguageLabel,
  ORDERED_DICTATION_LANGUAGES,
  toSelectableDictationLanguage,
} from "../../utils/language.utils";
import { isStyleSelectionAvailable } from "../../utils/post-processing.utils";
import { getSortedToneIds } from "../../utils/tone.utils";
import { getMyDictationLanguage } from "../../utils/user.utils";
import {
  chromeDialogPaperSx,
  chromeSelectMenuItemSx,
  chromeSelectMenuProps,
  chromeStyleSelectMenuProps,
  selectedOptionLabel,
} from "../common/chromeMenu";
import {
  DialogTitleWithClose,
  useDialogTitleId,
} from "../common/DialogTitleWithClose";

const languageOptions = (
  [
    AUTO_LANGUAGE,
    ...ORDERED_DICTATION_LANGUAGES,
  ] satisfies DictationLanguageCode[]
).map((code) => ({ code, label: getRenderSafeLanguageLabel(code) }));

// The `: string` annotation is the exhaustiveness net for this switch. With
// it, adding a member to `ThreadDayGroup` without a label here is TS2366 at
// this line; without it the inferred type silently becomes `string |
// undefined`, which renders as a missing heading rather than a build error.
const useImportDialogState = (
  defaultLanguage: Parameters<typeof toSelectableDictationLanguage>[0],
) => {
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [selectedToneId, setSelectedToneId] = useState<string | null>(null);
  const [selectedLanguage, setSelectedLanguage] =
    useState<DictationLanguageCode>(
      toSelectableDictationLanguage(defaultLanguage),
    );
  const [isImporting, setIsImporting] = useState(false);

  const prevImportDialogOpen = useRef(false);
  useEffect(() => {
    if (importDialogOpen && !prevImportDialogOpen.current) {
      const state = useAppStore.getState();
      const firstTone = getSortedToneIds(state)
        .map((id) => getRec(state.toneById, id))
        .find((tone): tone is Tone => Boolean(tone));
      setSelectedToneId(firstTone?.id ?? null);
      setSelectedLanguage(
        toSelectableDictationLanguage(getMyDictationLanguage(state)),
      );
    }
    prevImportDialogOpen.current = importDialogOpen;
  }, [importDialogOpen]);

  return {
    importDialogOpen,
    setImportDialogOpen,
    selectedToneId,
    setSelectedToneId,
    selectedLanguage,
    setSelectedLanguage,
    isImporting,
    setIsImporting,
  };
};

const useTranscriptionDayLabels = (
  transcriptionIds: string[],
  transcriptionCreatedAtSignature: string,
): Map<string, ThreadDayGroup | null> =>
  useMemo(() => {
    const labels = new Map<string, ThreadDayGroup | null>();
    const occupied = new Set<ThreadDayGroup>();
    let previous: ThreadDayGroup | null = null;
    const { transcriptionById } = useAppStore.getState();
    for (const id of transcriptionIds) {
      const row = transcriptionById[id];
      if (!row) continue;
      const group = threadDayGroup(row.createdAt);
      occupied.add(group);
      labels.set(id, group !== previous ? group : null);
      previous = group;
    }
    if (occupied.size < 2) {
      return new Map<string, ThreadDayGroup | null>();
    }
    return labels;
  }, [transcriptionIds, transcriptionCreatedAtSignature]);

const threadGroupLabel = (
  intl: ReturnType<typeof useIntl>,
  group: ThreadDayGroup,
): string => {
  switch (group) {
    case "today":
      return intl.formatMessage({ defaultMessage: "Today" });
    case "yesterday":
      return intl.formatMessage({ defaultMessage: "Yesterday" });
    case "earlier":
      return intl.formatMessage({ defaultMessage: "Earlier" });
  }
};

/**
 * Empty vs error placeholder for a zero-row History view.
 *
 * #406 §4 asks that empty and error never collapse into the same copy: a database
 * read failure must not tell the user they have no transcriptions, and it must
 * offer a way to retry instead of stranding the page.
 */
const HistoryEmptyState = ({
  status,
  onRetry,
}: {
  status: TranscriptionsState["status"];
  onRetry: () => void;
}) => {
  if (status === "error") {
    return (
      <Stack spacing={1.5} sx={{ alignItems: "center", px: 2 }}>
        <Typography variant="h6" component="h2" sx={{ textAlign: "center" }}>
          <FormattedMessage defaultMessage="Couldn't load your history." />
        </Typography>
        <Typography
          variant="body2"
          sx={{ color: "text.secondary", textAlign: "center" }}
        >
          <FormattedMessage defaultMessage="Try again, or restart mausVoice if the problem continues." />
        </Typography>
        <Button
          size="small"
          variant="outlined"
          onClick={onRetry}
          sx={{ textTransform: "none", borderRadius: 999 }}
        >
          <FormattedMessage defaultMessage="Try again" />
        </Button>
      </Stack>
    );
  }
  return (
    <Stack spacing={1} sx={{ alignItems: "center", px: 2 }}>
      <Typography variant="h6" component="h2" sx={{ textAlign: "center" }}>
        <FormattedMessage defaultMessage="No transcriptions yet." />
      </Typography>
      <Typography
        variant="body2"
        sx={{ color: "text.secondary", textAlign: "center" }}
      >
        <FormattedMessage defaultMessage="Dictate something, or import an audio file to get started." />
      </Typography>
    </Stack>
  );
};

// `idle` and `loading` both mean the initial repo read has not resolved yet:
// `TranscriptionsSideEffects` starts the fetch in an effect after the first
// render, so on that very first frame `status` is still `"idle"` with zero
// rows. Showing `"No transcriptions yet."` on that frame is the flash #406
// is about. Once `status === "success"` has settled, even a later refresh
// with items already in memory keeps the list visible (ScrollListPage only
// swaps to `loadingState` when `items.length === 0`).
const isInitialHistoryLoading = (
  count: number,
  status: TranscriptionsState["status"],
): boolean => count === 0 && (status === "idle" || status === "loading");

const retryHistoryLoad = async () => {
  try {
    await refreshVisibleTranscriptions(() => true);
  } catch (error) {
    showErrorSnackbar(error);
  }
};

export default function TranscriptionsPage() {
  const intl = useIntl();
  const styleLabelId = useId();
  const languageLabelId = useId();
  const transcriptionIds = useAppStore(
    (state) => state.transcriptions.transcriptionIds,
  );
  const transcriptionStatus = useAppStore(
    (state) => state.transcriptions.status,
  );
  const transcriptionCreatedAtSignature = useAppStore((state) =>
    state.transcriptions.transcriptionIds
      .map((id) => `${id}:${state.transcriptionById[id]?.createdAt ?? ""}`)
      .join("|"),
  );
  const defaultLanguage = useAppStore((state) => getMyDictationLanguage(state));
  const styleSelectionAvailable = useAppStore(isStyleSelectionAvailable);
  const tones = useAppStore((state) =>
    getSortedToneIds(state)
      .map((id) => getRec(state.toneById, id))
      .filter((tone): tone is Tone => Boolean(tone)),
  );
  const {
    importDialogOpen,
    setImportDialogOpen,
    selectedToneId,
    setSelectedToneId,
    selectedLanguage,
    setSelectedLanguage,
    isImporting,
    setIsImporting,
  } = useImportDialogState(defaultLanguage);
  const importDialogTitleId = useDialogTitleId();

  const dayLabelById = useTranscriptionDayLabels(
    transcriptionIds,
    transcriptionCreatedAtSignature,
  );

  const groupLabel = (group: ThreadDayGroup) => threadGroupLabel(intl, group);

  const isInitialLoading = isInitialHistoryLoading(
    transcriptionIds.length,
    transcriptionStatus,
  );

  const handleImport = async () => {
    setIsImporting(true);
    try {
      const imported = await importAudioFile({
        toneId: styleSelectionAvailable ? selectedToneId : null,
        languageCode: selectedLanguage,
      });
      // Keep the in-app dialog (and its Style/Language choices) open when the
      // user cancels the Rust-owned OS picker. Close only after a file was
      // actually selected and imported.
      if (imported) setImportDialogOpen(false);
    } catch (error) {
      showErrorSnackbar(
        error instanceof Error
          ? error.message
          : intl.formatMessage({
              defaultMessage: "Unable to import audio file.",
            }),
      );
    } finally {
      setIsImporting(false);
    }
  };

  const closeImport = () => {
    if (!isImporting) setImportDialogOpen(false);
  };

  return (
    <>
      <TranscriptionsSideEffects />
      <Stack spacing={2} sx={{ height: "100%" }}>
        <ScrollListPage
          title={<FormattedMessage defaultMessage="History" />}
          subtitle={
            <FormattedMessage
              defaultMessage="{count} {count, plural, one {transcription} other {transcriptions}}"
              values={{ count: transcriptionIds.length }}
            />
          }
          action={
            <Button
              size="small"
              variant="outlined"
              startIcon={<FileUp size={14} strokeWidth={2} />}
              onClick={() => setImportDialogOpen(true)}
              disabled={isImporting}
              sx={{ textTransform: "none", borderRadius: 999 }}
            >
              <FormattedMessage defaultMessage="Import audio" />
            </Button>
          }
          loading={isInitialLoading}
          loadingState={<HistoryListSkeleton />}
          emptyState={
            <HistoryEmptyState
              status={transcriptionStatus}
              onRetry={() => void retryHistoryLoad()}
            />
          }
          items={transcriptionIds}
          computeItemKey={(id) => id}
          renderItem={(id) => {
            const group = dayLabelById.get(id);
            return (
              <>
                {group ? (
                  <Typography
                    variant="caption"
                    sx={{
                      display: "block",
                      pt: 1.5,
                      pb: 0.25,
                      color: "text.secondary",
                      fontWeight: 600,
                      letterSpacing: "0.04em",
                      textTransform: "uppercase",
                    }}
                  >
                    {groupLabel(group)}
                  </Typography>
                ) : null}
                <TranscriptionRow key={id} id={id} />
              </>
            );
          }}
        />
      </Stack>

      <Dialog
        open={importDialogOpen}
        onClose={closeImport}
        maxWidth="xs"
        fullWidth
        aria-labelledby={importDialogTitleId}
        slotProps={{ paper: { sx: chromeDialogPaperSx } }}
      >
        <DialogTitleWithClose
          onClose={closeImport}
          titleId={importDialogTitleId}
        >
          <FormattedMessage defaultMessage="Import audio" />
        </DialogTitleWithClose>
        <DialogContent>
          <Stack spacing={2.5} sx={{ mt: 1 }}>
            {styleSelectionAvailable && (
              <FormControl fullWidth size="small">
                <InputLabel id={styleLabelId}>
                  <FormattedMessage defaultMessage="Style" />
                </InputLabel>
                <Select
                  labelId={styleLabelId}
                  label={intl.formatMessage({ defaultMessage: "Style" })}
                  value={selectedToneId ?? ""}
                  onChange={(event) =>
                    setSelectedToneId(event.target.value || null)
                  }
                  MenuProps={chromeStyleSelectMenuProps}
                  renderValue={(value) =>
                    selectedOptionLabel(
                      value,
                      tones,
                      (tone) => tone.id,
                      (tone) => tone.name,
                    )
                  }
                >
                  {tones.map((tone) => (
                    <MenuItem
                      key={tone.id}
                      value={tone.id}
                      sx={chromeSelectMenuItemSx}
                    >
                      {tone.name}
                      {tone.id === selectedToneId ? (
                        <Check size={16} strokeWidth={2} />
                      ) : null}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}
            <FormControl fullWidth size="small">
              <InputLabel id={languageLabelId}>
                <FormattedMessage defaultMessage="Language" />
              </InputLabel>
              <Select
                labelId={languageLabelId}
                label={intl.formatMessage({ defaultMessage: "Language" })}
                value={selectedLanguage}
                onChange={(event) =>
                  setSelectedLanguage(
                    event.target.value as DictationLanguageCode,
                  )
                }
                MenuProps={chromeSelectMenuProps}
                renderValue={(value) =>
                  languageOptions.find((option) => option.code === value)
                    ?.label ?? ""
                }
              >
                {languageOptions.map(({ code, label }) => (
                  <MenuItem key={code} value={code} sx={chromeSelectMenuItemSx}>
                    {label}
                    {code === selectedLanguage ? (
                      <Check size={16} strokeWidth={2} />
                    ) : null}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={closeImport} disabled={isImporting}>
            <FormattedMessage defaultMessage="Cancel" />
          </Button>
          <Button
            variant="contained"
            onClick={() => void handleImport()}
            disabled={isImporting}
          >
            <FormattedMessage defaultMessage="Choose file" />
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
