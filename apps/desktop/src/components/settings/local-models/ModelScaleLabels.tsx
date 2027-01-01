import { Box, Stack, Typography } from "@mui/material";
import { useIntl } from "react-intl";
import { SCALE_LABELS } from "./model-row-labels";
import {
  catalogueGridTemplate,
  COMPARISON_BREAKPOINT,
  ROW_COLUMN_GAP,
  ROW_PADDING_LEFT,
  ROW_PADDING_RIGHT,
  SCALE_COLUMN_WIDTH,
  SCALE_GAP,
} from "./model-row-styles";

/**
 * The two column labels, drawn once above the rows rather than in every row.
 *
 * They share the row's grid, so a bar sits under its own word down the whole
 * catalogue. The row keeps the label in its accessible name, so this line is
 * hidden from assistive technology and a translating label that outgrows its
 * column wraps here, once, instead of inside 26 rows.
 *
 * The list owns this line rather than the catalogue header: the list's own gap
 * puts the labels one row gap above the first row, and a filtered list with no
 * rows draws no legend over its empty state.
 */
export const ModelScaleLabels = () => {
  const intl = useIntl();
  const labels = [SCALE_LABELS.speed, SCALE_LABELS.accuracy].map((descriptor) =>
    intl.formatMessage(descriptor),
  );

  return (
    <Box sx={{ containerType: "inline-size" }}>
      <Box
        aria-hidden="true"
        data-scale-column-labels="true"
        sx={{
          display: "none",
          [COMPARISON_BREAKPOINT]: { display: "grid" },
          gridTemplateColumns: catalogueGridTemplate(false),
          columnGap: ROW_COLUMN_GAP,
          alignItems: "center",
          pl: ROW_PADDING_LEFT,
          pr: ROW_PADDING_RIGHT,
        }}
      >
        <span />
        <span />
        <Stack direction="row" spacing={`${SCALE_GAP}px`}>
          {labels.map((label) => (
            <Typography
              key={label}
              variant="caption"
              sx={{
                width: SCALE_COLUMN_WIDTH,
                flexShrink: 0,
                color: "text.secondary",
                lineHeight: "12px",
                textAlign: "center",
                overflowWrap: "anywhere",
              }}
            >
              {label}
            </Typography>
          ))}
        </Stack>
      </Box>
    </Box>
  );
};
