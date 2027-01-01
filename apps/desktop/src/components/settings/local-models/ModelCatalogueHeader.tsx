import {
  Box,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { PackageSearch, X } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import type { LocalSidecarDevice } from "../../../sidecars";
import type { HardwareSummary } from "../../../utils/model-recommendation.utils";
import { HardwareSummary as HardwareSummaryLine } from "./HardwareSummary";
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

export type ModelCatalogueHeaderProps = {
  search: string;
  onSearchChange: (value: string) => void;
  /**
   * Clears the query and puts focus back in the field. Owned by the caller,
   * because the empty state clears the same query from outside this component
   * and its button unmounts with the match it removed.
   */
  onClearSearch: () => void;
  /** The field, so the caller can focus it after a clear. */
  inputRef?: React.RefObject<HTMLInputElement | null>;
  summary: HardwareSummary | null;
  summaryLoading: boolean;
  devices: LocalSidecarDevice[];
  devicesLoading: boolean;
  device: string;
  onDeviceChange: (device: string) => void;
  matchCount: number;
  totalCount: number;
  /** Compact rows drop the comparison columns, so their labels go too. */
  compact: boolean;
};

/**
 * The catalogue masthead: what the list is, what this machine can run, and the
 * one field that narrows it.
 *
 * The heading carries the weight, the search field sits where the eye finishes
 * the heading, and the machine line answers "will these run here" before the
 * list starts. The count on the right reports the filter result rather than
 * repeating the section name above the section.
 */
export const ModelCatalogueHeader = ({
  search,
  onSearchChange,
  onClearSearch,
  inputRef,
  summary,
  summaryLoading,
  devices,
  devicesLoading,
  device,
  onDeviceChange,
  matchCount,
  totalCount,
  compact,
}: ModelCatalogueHeaderProps) => {
  const intl = useIntl();

  return (
    <Stack spacing={1.25} sx={{ width: "100%" }}>
      <Stack
        direction="row"
        useFlexGap
        sx={{ alignItems: "center", flexWrap: "wrap", gap: 1.5 }}
      >
        <Typography
          component="h3"
          variant="titleLarge"
          sx={{ flex: "1 1 auto" }}
        >
          <FormattedMessage defaultMessage="Models" />
        </Typography>
        <TextField
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          size="small"
          type="search"
          placeholder={intl.formatMessage({
            defaultMessage: "Search models...",
          })}
          slotProps={{
            htmlInput: {
              ref: inputRef,
              "aria-label": intl.formatMessage({
                defaultMessage: "Search models...",
              }),
            },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <PackageSearch
                    size={16}
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
                </InputAdornment>
              ),
              // The engine draws its own cancel glyph, which arrives in the
              // platform's colour rather than the app's. A themed button sits
              // in its place.
              endAdornment: search ? (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    edge="end"
                    aria-label={intl.formatMessage({
                      defaultMessage: "Clear search",
                    })}
                    onClick={onClearSearch}
                  >
                    <X size={14} strokeWidth={1.9} aria-hidden="true" />
                  </IconButton>
                </InputAdornment>
              ) : null,
            },
          }}
          sx={{
            flex: "0 1 258px",
            minWidth: 180,
            "& .MuiOutlinedInput-root": { height: 36 },
            "& input::-webkit-search-cancel-button": {
              WebkitAppearance: "none",
              appearance: "none",
            },
          }}
        />
      </Stack>

      <Stack
        direction="row"
        useFlexGap
        sx={{ alignItems: "center", gap: 1.5, minWidth: 0 }}
      >
        <HardwareSummaryLine
          summary={summary}
          loading={summaryLoading}
          devices={devices}
          devicesLoading={devicesLoading}
          device={device}
          onDeviceChange={onDeviceChange}
        />
        <Typography
          // The result of a filter is the answer to what was just typed, so it
          // is announced rather than only redrawn. It sits beside the device
          // line rather than inside it, because that line is its own live
          // region and would otherwise re-read the whole machine on each key.
          role="status"
          variant="bodySmall"
          sx={{
            color: "text.secondary",
            ml: "auto",
            pl: 1.5,
            whiteSpace: "nowrap",
          }}
        >
          {matchCount === totalCount ? (
            <FormattedMessage
              defaultMessage="{count, plural, one {# model} other {# models}}"
              values={{ count: totalCount }}
            />
          ) : (
            <FormattedMessage
              defaultMessage="{matchCount} of {totalCount} models"
              values={{ matchCount, totalCount }}
            />
          )}
        </Typography>
      </Stack>

      {compact ? null : <ScaleColumnLabels />}
    </Stack>
  );
};

/**
 * The two column labels, drawn once above the list rather than in every row.
 *
 * They share the row's grid, so a bar sits under its own word down the whole
 * catalogue. The row keeps the label in its accessible name, so this line is
 * hidden from assistive technology and a translating label that outgrows its
 * column wraps here, once, instead of inside 26 rows.
 */
const ScaleColumnLabels = () => {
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
