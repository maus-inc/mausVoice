import { Stack } from "@mui/material";
import { FormattedMessage } from "react-intl";
import type { LocalModelPresentation } from "../../../utils/local-model-presentation";
import type { ModelFit } from "../../../utils/model-recommendation.utils";
import { EmptyState } from "../../common/EmptyState";
import type { LocalModelCatalogueEntry } from "./model-catalogue";
import { catalogueColumnSx } from "./model-row-styles";
import { ModelRow, type ModelRowProps } from "./ModelRow";
import { ModelScaleLabels } from "./ModelScaleLabels";

/** One row's inputs, resolved by whoever owns the model state. */
export type ModelCatalogueItem = {
  entry: LocalModelCatalogueEntry;
  presentation: LocalModelPresentation;
  fit: ModelFit | null;
  recommended: boolean;
};

export type ModelCatalogueActions = Pick<
  ModelRowProps,
  "onSelect" | "onDownload" | "onPause" | "onResume" | "onCancel" | "onDelete"
>;

export type ModelCatalogueListProps = {
  items: ModelCatalogueItem[];
  actions: ModelCatalogueActions;
  compact: boolean;
  /** The active filter, quoted back when it matches nothing. */
  search: string;
  onClearSearch: () => void;
};

/**
 * The catalogue rows and the state that says the filter matched nothing.
 *
 * The row gap and the empty state live here rather than in each caller, because
 * the preview mirrors this list for capture and the two had already drifted to
 * different row insets and gaps.
 */
export const ModelCatalogueList = ({
  items,
  actions,
  compact,
  search,
  onClearSearch,
}: ModelCatalogueListProps) => (
  <Stack
    spacing="8px"
    sx={{ width: "100%", minWidth: 0, ...catalogueColumnSx }}
  >
    {compact || items.length === 0 ? null : <ModelScaleLabels />}
    {items.length === 0 ? (
      <EmptyState
        density="compact"
        title={<FormattedMessage defaultMessage="No models match" />}
        description={
          <FormattedMessage
            defaultMessage="Nothing matches {query}."
            values={{ query: `"${search.trim()}"` }}
          />
        }
        action={{
          label: <FormattedMessage defaultMessage="Clear search" />,
          onClick: onClearSearch,
          variant: "outlined",
        }}
      />
    ) : (
      items.map((item) => (
        <ModelRow
          key={item.entry.id}
          entry={item.entry}
          presentation={item.presentation}
          fit={item.fit}
          recommended={item.recommended}
          compact={compact}
          {...actions}
        />
      ))
    )}
  </Stack>
);
