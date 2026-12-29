import { Stack } from "@mui/material";
import { getRec } from "@maus-inc/utilities";
import { useAppStore } from "../../store";
import { DictionaryRowActions } from "./DictionaryRowActions";
import { DictionaryTermFields, FieldLineAnchor } from "./DictionaryTermFields";
import { useDictionaryDraft } from "./use-dictionary-draft";
import { useDictionaryTermWrites } from "./use-dictionary-term-writes";

export type DictionaryRowProps = {
  id: string;
};

export const DictionaryRow = ({ id }: DictionaryRowProps) => {
  const term = useAppStore((state) => getRec(state.termById, id));
  const draft = useDictionaryDraft(term);
  const isReplacement = term?.isReplacement ?? true;
  const isGlobal = term?.isGlobal ?? false;
  const { handleCommit, handleDelete } = useDictionaryTermWrites({
    id,
    term,
    sourceValue: draft.sourceValue,
    destinationValue: draft.destinationValue,
    isReplacement,
  });

  if (!term) {
    return null;
  }

  return (
    <Stack
      data-dictionary-row={id}
      direction="row"
      spacing={2}
      sx={{ alignItems: "flex-start", py: 1 }}
    >
      <DictionaryTermFields
        draft={draft}
        isReplacement={isReplacement}
        isGlobal={isGlobal}
        onCommit={handleCommit}
      />
      <FieldLineAnchor>
        <DictionaryRowActions
          isGlobal={isGlobal}
          termSourceValue={term.sourceValue}
          onDelete={handleDelete}
        />
      </FieldLineAnchor>
    </Stack>
  );
};
