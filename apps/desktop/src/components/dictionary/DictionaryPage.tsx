import { Plus } from "lucide-react";
import { Box, Button, Stack } from "@mui/material";
import { Term } from "@maus-inc/types";
import dayjs from "dayjs";
import { useCallback, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { loadDictionary } from "../../actions/dictionary.actions";
import { setLocalStorageValue } from "../../actions/local-storage.actions";
import { useAsyncEffect } from "../../hooks/async.hooks";
import type { DictionaryState } from "../../state/dictionary.state";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { createId } from "../../utils/id.utils";
import { withLocalDataWrite } from "../../utils/local-data-write-gate";
import { createDictionaryTerm } from "../../utils/term-mutation-queue";
import { EmptyState } from "../common/EmptyState";
import { EmptyStateArt } from "../common/empty-state-art";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
import { ScrollListPage } from "../common/ScrollListPage";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { AddTermDialog } from "./AddTermDialog";
import { DictionaryRow } from "./DictionaryRow";

const DICTIONARY_SKELETON_WIDTHS = [
  ["42%", "36%"],
  ["34%", "48%"],
  ["46%", "30%"],
] as const;

const DictionaryListSkeleton = ({ label }: { label: string }) => {
  const barSx = useSkeletonBarSx();
  return (
    <Box
      role="status"
      aria-busy="true"
      aria-label={label}
      data-testid="dictionary-list-skeleton"
    >
      {DICTIONARY_SKELETON_WIDTHS.map(([sourceWidth, destWidth]) => (
        <Stack
          key={`${sourceWidth}-${destWidth}`}
          direction="row"
          spacing={2}
          sx={{ alignItems: "center", py: 1.5 }}
        >
          <Box sx={{ ...barSx, width: sourceWidth, height: 18 }} />
          <Box sx={{ ...barSx, width: destWidth, height: 18 }} />
        </Stack>
      ))}
    </Box>
  );
};

const isInitialDictionaryLoading = (
  count: number,
  status: DictionaryState["status"],
): boolean => count === 0 && (status === "idle" || status === "loading");

const retryDictionaryLoad = async () => {
  try {
    await loadDictionary();
  } catch (error) {
    showErrorSnackbar(error);
  }
};

// Module scope so the nested save callbacks stay shallow enough to read; the
// term itself carries no component state.
const addTerm = async (
  sourceValue: string,
  destinationValue: string,
  replacement: boolean,
): Promise<void> => {
  const newTerm: Term = {
    id: createId(),
    createdAt: dayjs().toISOString(),
    sourceValue,
    destinationValue,
    isReplacement: replacement,
  };

  try {
    await withLocalDataWrite(async (lease) => {
      produceAppState((draft) => {
        draft.termById[newTerm.id] = newTerm;
        draft.dictionary.termIds = [newTerm.id, ...draft.dictionary.termIds];
      }, lease);

      await createDictionaryTerm(
        newTerm,
        (created) => {
          if (getAppState().termById[newTerm.id] === newTerm) {
            produceAppState((draft) => {
              draft.termById[created.id] = created;
            }, lease);
          }
          setLocalStorageValue("mausvoice:checklist-dictionary", true, lease);
        },
        (error) => {
          produceAppState((draft) => {
            delete draft.termById[newTerm.id];
            draft.dictionary.termIds = draft.dictionary.termIds.filter(
              (termId) => termId !== newTerm.id,
            );
          }, lease);
          showErrorSnackbar(error);
        },
        lease,
      );
    });
  } catch (error) {
    showErrorSnackbar(error);
  }
};

export default function DictionaryPage() {
  const intl = useIntl();
  const termIds = useAppStore((state) => state.dictionary.termIds);
  const dictionaryStatus = useAppStore((state) => state.dictionary.status);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);

  useAsyncEffect(async () => {
    await retryDictionaryLoad();
  }, []);

  const handleAddGlossaryTerms = useCallback(async (terms: string[]) => {
    for (const term of terms) {
      await addTerm(term, "", false);
    }
  }, []);

  const handleAddReplacement = useCallback(
    async (source: string, destination: string) => {
      await addTerm(source, destination, true);
    },
    [],
  );

  const isInitialLoading = isInitialDictionaryLoading(
    termIds.length,
    dictionaryStatus,
  );

  return (
    <>
      <ScrollListPage
        title={<FormattedMessage defaultMessage="Dictionary" />}
        subtitle={
          <FormattedMessage defaultMessage="mausVoice may misunderstand you on occasion. Add glossary terms to bias recognition toward the names and words you use, or define a replacement rule to fix the spelling automatically." />
        }
        action={
          <Button
            data-dictionary-add
            variant="text"
            startIcon={<Plus size={16} strokeWidth={1.9} />}
            onClick={() => setIsAddDialogOpen(true)}
          >
            <FormattedMessage defaultMessage="Add" />
          </Button>
        }
        loading={isInitialLoading}
        loadingState={
          <DictionaryListSkeleton
            label={intl.formatMessage({ defaultMessage: "Loading dictionary" })}
          />
        }
        emptyState={
          dictionaryStatus === "error" ? (
            <ListLoadErrorState
              title={
                <FormattedMessage defaultMessage="Couldn't load your dictionary." />
              }
              onRetry={() => void retryDictionaryLoad()}
            />
          ) : (
            <EmptyState
              art={<EmptyStateArt variant="dictionary" />}
              title={
                <FormattedMessage defaultMessage="No dictionary terms yet" />
              }
              description={
                <FormattedMessage defaultMessage="Add a term when mausVoice mishears a name or a word." />
              }
              action={{
                label: <FormattedMessage defaultMessage="Add a term" />,
                onClick: () => setIsAddDialogOpen(true),
                icon: <Plus size={16} strokeWidth={1.9} />,
              }}
            />
          )
        }
        items={termIds}
        computeItemKey={(id) => id}
        renderItem={(id) => <DictionaryRow key={id} id={id} />}
      />
      <AddTermDialog
        open={isAddDialogOpen}
        onClose={() => setIsAddDialogOpen(false)}
        onAddGlossaryTerms={handleAddGlossaryTerms}
        onAddReplacement={handleAddReplacement}
      />
    </>
  );
}
