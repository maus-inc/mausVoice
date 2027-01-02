import { Term } from "@maus-inc/types";
import dayjs from "dayjs";
import { setLocalStorageValue } from "./local-storage.actions";
import { getTermRepo } from "../repos";
import { getAppState, produceAppState } from "../store";
import { registerTerms } from "../utils/app.utils";
import { createId } from "../utils/id.utils";
import { isPersistenceAllowed } from "../utils/incognito.utils";
import { createDictionaryTerm } from "../utils/term-mutation-queue";
import {
  dictionaryMutationRevision,
  waitForDictionaryMutations,
} from "../utils/dictionary-mutations";
import { describeErrorForLog, getLogger } from "../utils/log.utils";
import {
  type LocalDataWriteLease,
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
  withLocalDataWrite,
} from "../utils/local-data-write-gate";

export const loadDictionary = async (): Promise<void> => {
  const clearGeneration = getLocalDataClearGeneration();
  const isClearStillSame = () =>
    !isLocalDataClearRequested() &&
    clearGeneration === getLocalDataClearGeneration();

  if (!isClearStillSame()) return;
  produceAppState((draft) => {
    if (draft.dictionary.status !== "success") {
      draft.dictionary.status = "loading";
    }
  });

  try {
    while (true) {
      if (!isClearStillSame()) return;
      const beforeWait = dictionaryMutationRevision();
      await waitForDictionaryMutations();
      if (!isClearStillSame()) return;
      const revision = dictionaryMutationRevision();
      if (beforeWait !== revision) continue;
      const terms = await getTermRepo().listTerms();
      if (!isClearStillSame()) return;
      if (revision !== dictionaryMutationRevision()) continue;
      const activeTerms = terms.sort(
        (a, b) => dayjs(b.createdAt).valueOf() - dayjs(a.createdAt).valueOf(),
      );
      produceAppState((draft) => {
        registerTerms(draft, terms);
        draft.dictionary.termIds = activeTerms.map((term) => term.id);
        draft.dictionary.status = "success";
      });
      return;
    }
  } catch (error) {
    if (isClearStillSame()) {
      produceAppState((draft) => {
        if (draft.dictionary.status !== "success") {
          draft.dictionary.status = "error";
        }
      });
    }
    throw error;
  }
};

// The checklist is ancillary: after persistence succeeds, failure here must
// not turn a confirmed insert into a reported uncertain dictionary write.
export const markDictionaryChecklist = (lease: LocalDataWriteLease): void => {
  try {
    setLocalStorageValue("mausvoice:checklist-dictionary", true, lease);
  } catch (error) {
    getLogger().warning("Could not update dictionary checklist", error);
  }
};

// `failed` counts unconfirmed responses, not proven rollbacks: an insert may
// have committed before the transport rejected its response.
type GlossaryResult = { created: Term[]; failed: number };

type GlossaryWriteOptions = { requiresPersistence?: boolean };

/**
 * Adds one value as a glossary term (not a replacement rule). Optimistic update
 * with rollback, so one failure does not abort the rest.
 *
 * The accumulator is threaded through rather than returned because a term is
 * counted as created before the localStorage write that follows it, and the
 * order in which the terms land in it is the caller's input order.
 */
const addGlossaryTerm = async (
  sourceValue: string,
  result: GlossaryResult,
  lease: LocalDataWriteLease,
  options: GlossaryWriteOptions,
): Promise<void> => {
  const normalized = sourceValue.trim();
  if (!normalized) {
    return;
  }
  // Dictation-derived terms are decided at the write, not at the click: the
  // user can turn private mode on while the accept is still in flight.
  if (options.requiresPersistence && !isPersistenceAllowed()) {
    return;
  }

  const newTerm: Term = {
    id: createId(),
    createdAt: dayjs().toISOString(),
    sourceValue: normalized,
    destinationValue: "",
    isReplacement: false,
  };

  produceAppState((draft) => {
    draft.termById[newTerm.id] = newTerm;
    draft.dictionary.termIds = [newTerm.id, ...draft.dictionary.termIds];
  }, lease);

  await createDictionaryTerm(
    newTerm,
    (persisted) => {
      if (getAppState().termById[newTerm.id] === newTerm) {
        produceAppState((draft) => {
          draft.termById[persisted.id] = persisted;
        }, lease);
      }
      result.created.push(persisted);
      // All glossary creation paths satisfy the onboarding checklist.
      markDictionaryChecklist(lease);
    },
    (error) => {
      produceAppState((draft) => {
        draft.termById = Object.fromEntries(
          Object.entries(draft.termById).filter(([id]) => id !== newTerm.id),
        );
        draft.dictionary.termIds = draft.dictionary.termIds.filter(
          (id) => id !== newTerm.id,
        );
      }, lease);
      getLogger().warning(
        "Could not confirm glossary term creation.",
        describeErrorForLog(error),
      );
      result.failed += 1;
    },
    lease,
  );
};

/**
 * Adds each value as a glossary term (not a replacement rule). Optimistic
 * update with rollback per term, so one failure does not abort the rest.
 * Returns confirmed terms and the number of unconfirmed responses.
 *
 * `requiresPersistence` gates every term on the persistence decision taken at
 * the moment of the write, which is what keeps an in-flight dictation write
 * out of the dictionary once private mode begins mid-save.
 */
export const createGlossaryTerms = async (
  sourceValues: string[],
  existingLease?: LocalDataWriteLease,
  options: GlossaryWriteOptions = {},
): Promise<GlossaryResult> =>
  withLocalDataWrite(async (lease) => {
    const result: GlossaryResult = { created: [], failed: 0 };

    // One value at a time, in the order given. Each step prepends its own id to
    // the dictionary's ordered list, so the list a caller ends up with is the
    // reverse of the input and only a sequential run produces that. Chaining the
    // promises rather than awaiting inside a loop states the requirement in the
    // shape of the code instead of leaving it to look accidental.
    await sourceValues.reduce(
      (chain, sourceValue) =>
        chain.then(() => addGlossaryTerm(sourceValue, result, lease, options)),
      Promise.resolve(),
    );

    return result;
  }, existingLease);
