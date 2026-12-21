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
import { FormattedMessage, type IntlShape, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { importAudioFile } from "../../actions/transcriptions.actions";
import type { AppState } from "../../state/app.state";
import type { TranscriptionsState } from "../../state/transcriptions.state";
import { useAppStore } from "../../store";
import {
  formatThreadDayGroupLabel,
  threadDayGroup,
  type ThreadDayGroup,
} from "../../utils/date.utils";
import { refreshVisibleTranscriptions } from "../../utils/visible-transcriptions";
import { HistoryListSkeleton } from "./HistoryListSkeleton";
import { TranscriptionsSideEffects } from "./TranscriptionsSideEffects";
import { TranscriptionRow } from "./TranscriptRow";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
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
      <ListLoadErrorState
        title={
          <FormattedMessage defaultMessage="Couldn't load your history." />
        }
        onRetry={onRetry}
      />
    );
  }
  return (
    <Stack spacing={1} sx={{ alignItems: "center", px: 2 }}>
      <Typography
        variant="subtitle1"
        component="h2"
        sx={{ textAlign: "center" }}
      >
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

const retryHistoryLoad = async (isCurrent: () => boolean) => {
  try {
    await refreshVisibleTranscriptions(isCurrent);
  } catch (error) {
    showErrorSnackbar(error);
  }
};

const performAudioFileImport = async ({
  intl,
  styleSelectionAvailable,
  selectedToneId,
  selectedLanguage,
  setImportDialogOpen,
  setIsImporting,
}: {
  intl: IntlShape;
  styleSelectionAvailable: boolean;
  selectedToneId: string | null;
  selectedLanguage: string;
  setImportDialogOpen: (open: boolean) => void;
  setIsImporting: (importing: boolean) => void;
}) => {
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

const renderHistoryItem = (
  id: string,
  dayLabelById: Map<string, ThreadDayGroup | null>,
  intl: IntlShape,
) => {
  const group = dayLabelById.get(id);
  return (
    <>
      {group ? (
        <Typography
          variant="caption"
          sx={{
            display: "block",
            pt: 1,
            pb: 0.25,
            color: "text.secondary",
            fontWeight: 600,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
          }}
        >
          {formatThreadDayGroupLabel(intl, group)}
        </Typography>
      ) : null}
      <TranscriptionRow key={id} id={id} />
    </>
  );
};

const getTranscriptionCreatedAtSignature = (state: AppState): string =>
  state.transcriptions.transcriptionIds
    .map((id) => `${id}:${state.transcriptionById[id]?.createdAt ?? ""}`)
    .join("|");

const closeImportDialog = (
  isImporting: boolean,
  setImportDialogOpen: (open: boolean) => void,
) => {
  if (!isImporting) setImportDialogOpen(false);
};

const ImportAudioDialog = ({
  open,
  isImporting,
  styleSelectionAvailable,
  tones,
  selectedToneId,
  setSelectedToneId,
  selectedLanguage,
  setSelectedLanguage,
  onClose,
  onImport,
}: {
  open: boolean;
  isImporting: boolean;
  styleSelectionAvailable: boolean;
  tones: Tone[];
  selectedToneId: string | null;
  setSelectedToneId: (toneId: string | null) => void;
  selectedLanguage: string;
  setSelectedLanguage: (lang: DictationLanguageCode) => void;
  onClose: () => void;
  onImport: () => void;
}) => {
  const intl = useIntl();
  const styleLabelId = useId();
  const languageLabelId = useId();
  const importDialogTitleId = useDialogTitleId();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="xs"
      fullWidth
      aria-labelledby={importDialogTitleId}
      slotProps={{
        paper: {
          sx: (theme) => ({
            ...(typeof chromeDialogPaperSx === "function"
              ? chromeDialogPaperSx(theme)
              : {}),
            containerType: "inline-size",
            "@media (max-width: 480px) and (max-height: 500px)": {
              m: 1.5,
              width: "calc(100% - 24px)",
              maxHeight: "calc(100% - 24px)",
            },
            "@container (max-width: 340px)": {
              "& .MuiDialogTitle-root": {
                px: 1.5,
                overflowWrap: "anywhere",
              },
              "& .MuiDialogContent-root": {
                flex: "0 0 auto",
                overflow: "visible",
                minWidth: 0,
                px: 1.5,
              },
              "& .MuiDialogActions-root": {
                display: "flex",
                flexWrap: "wrap",
                gap: 1,
                justifyContent: "space-between",
                px: 1.5,
                py: 1,
                "& > :not(style) ~ :not(style)": { ml: 0 },
                "& > .MuiButton-root": {
                  minWidth: 0,
                  whiteSpace: "normal",
                },
              },
            },
          }),
        },
      }}
    >
      <DialogTitleWithClose onClose={onClose} titleId={importDialogTitleId}>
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
                setSelectedLanguage(event.target.value as DictationLanguageCode)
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
        <Button onClick={onClose} disabled={isImporting}>
          <FormattedMessage defaultMessage="Cancel" />
        </Button>
        <Button variant="contained" onClick={onImport} disabled={isImporting}>
          <FormattedMessage defaultMessage="Choose file" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default function TranscriptionsPage() {
  const intl = useIntl();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const transcriptionIds = useAppStore(
    (state) => state.transcriptions.transcriptionIds,
  );
  const transcriptionStatus = useAppStore(
    (state) => state.transcriptions.status,
  );
  const transcriptionCreatedAtSignature = useAppStore(
    getTranscriptionCreatedAtSignature,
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

  const dayLabelById = useTranscriptionDayLabels(
    transcriptionIds,
    transcriptionCreatedAtSignature,
  );

  const isInitialLoading = isInitialHistoryLoading(
    transcriptionIds.length,
    transcriptionStatus,
  );

  const handleImport = () =>
    performAudioFileImport({
      intl,
      styleSelectionAvailable,
      selectedToneId,
      selectedLanguage,
      setImportDialogOpen,
      setIsImporting,
    });

  const closeImport = () => closeImportDialog(isImporting, setImportDialogOpen);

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
              onRetry={() => void retryHistoryLoad(() => mountedRef.current)}
            />
          }
          items={transcriptionIds}
          computeItemKey={(id) => id}
          renderItem={(id) => renderHistoryItem(id, dayLabelById, intl)}
        />
      </Stack>

      <ImportAudioDialog
        open={importDialogOpen}
        isImporting={isImporting}
        styleSelectionAvailable={styleSelectionAvailable}
        tones={tones}
        selectedToneId={selectedToneId}
        setSelectedToneId={setSelectedToneId}
        selectedLanguage={selectedLanguage}
        setSelectedLanguage={setSelectedLanguage}
        onClose={closeImport}
        onImport={() => void handleImport()}
      />
    </>
  );
}
