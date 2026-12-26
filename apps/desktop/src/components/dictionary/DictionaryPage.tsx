import { Plus } from "lucide-react";
import { Box, Button, Stack } from "@mui/material";
import { Term } from "@maus-inc/types";
import dayjs from "dayjs";
import { useCallback, useState } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import {
  loadDictionary,
  markDictionaryChecklist,
} from "../../actions/dictionary.actions";
import { getTermRepo } from "../../repos";
import { trackDictionaryMutation } from "../../utils/dictionary-mutations";
import { useAsyncEffect } from "../../hooks/async.hooks";
import type { DictionaryState } from "../../state/dictionary.state";
import { getAppState, produceAppState, useAppStore } from "../../store";
import { createId } from "../../utils/id.utils";
import { getLogger } from "../../utils/log.utils";
import { withLocalDataWrite } from "../../utils/local-data-write-gate";
import { createDictionaryTerm } from "../../utils/term-mutation-queue";
import { ListLoadErrorState } from "../common/ListLoadErrorState";
import { ScrollListPage } from "../common/ScrollListPage";
import { useSkeletonBarSx } from "../common/skeleton-bar.styles";
import { AddTermDialog } from "./AddTermDialog";
import { DictionaryEmptyState } from "./DictionaryEmptyState";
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

// A rejected response may follow a committed write. Refresh in the background
// so the list can show it, but never treat a read (which can race a late write)
// as proof of the outcome or delay the warning if the read hangs.
const refreshAfterUnconfirmedWrite = (): void => {
  void loadDictionary().catch((error) => {
    getLogger().warning(
      "Could not refresh dictionary after an unconfirmed save",
      error,
    );
  });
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
          markDictionaryChecklist(lease);
        },
        (error) => {
          produceAppState((draft) => {
            delete draft.termById[newTerm.id];
            draft.dictionary.termIds = draft.dictionary.termIds.filter(
              (termId) => termId !== newTerm.id,
            );
          }, lease);
          throw error;
        },
        lease,
      );
    });
  } catch (error) {
    getLogger().warning("Could not confirm dictionary term creation", error);
    refreshAfterUnconfirmedWrite();
    throw error;
  }
};

// Do not expose rows until the whole transaction has committed. In particular,
// edits cannot race inserts that have not yet reached SQLite. A rejected IPC
// can still have committed, so the dialog retains its existing uncertainty UI.
const addGlossaryBatch = (
  values: string[],
  signal: AbortSignal,
): Promise<void> =>
  withLocalDataWrite((lease) =>
    trackDictionaryMutation(async () => {
      if (signal.aborted) return;
      const terms: Term[] = values.map((sourceValue) => ({
        id: createId(),
        createdAt: dayjs().toISOString(),
        sourceValue,
        destinationValue: "",
        isReplacement: false,
      }));
      const created = await getTermRepo().createTermsAtomically(terms, lease);
      produceAppState((draft) => {
        for (const term of created) draft.termById[term.id] = term;
        draft.dictionary.termIds = [
          ...created.map((term) => term.id).reverse(),
          ...draft.dictionary.termIds,
        ];
      }, lease);
      markDictionaryChecklist(lease);
    }),
  ).catch((error) => {
    refreshAfterUnconfirmedWrite();
    throw error;
  });

export default function DictionaryPage() {
  const intl = useIntl();
  const termIds = useAppStore((state) => state.dictionary.termIds);
  const dictionaryStatus = useAppStore((state) => state.dictionary.status);
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);

  useAsyncEffect(async () => {
    await retryDictionaryLoad();
  }, []);

  const handleAddGlossaryTerms = useCallback(
    (terms: string[], signal: AbortSignal) => addGlossaryBatch(terms, signal),
    [],
  );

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
          termIds.length > 0 ? (
            <FormattedMessage defaultMessage="mausVoice may misunderstand you on occasion. Add glossary terms to bias recognition toward the names and words you use, or define a replacement rule to fix the spelling automatically." />
          ) : undefined
        }
        action={
          termIds.length > 0 ? (
            <Button
              data-dictionary-add
              variant="text"
              startIcon={<Plus size={16} strokeWidth={2} />}
              onClick={() => setIsAddDialogOpen(true)}
            >
              <FormattedMessage defaultMessage="Add" />
            </Button>
          ) : undefined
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
            <DictionaryEmptyState onAdd={() => setIsAddDialogOpen(true)} />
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
