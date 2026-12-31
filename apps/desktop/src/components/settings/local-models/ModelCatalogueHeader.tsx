import {
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { PackageSearch, X } from "lucide-react";
import { useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import type { LocalSidecarDevice } from "../../../sidecars";
import type { HardwareSummary } from "../../../utils/model-recommendation.utils";
import { HardwareSummary as HardwareSummaryLine } from "./HardwareSummary";

export type ModelCatalogueHeaderProps = {
  search: string;
  onSearchChange: (value: string) => void;
  summary: HardwareSummary | null;
  summaryLoading: boolean;
  devices: LocalSidecarDevice[];
  devicesLoading: boolean;
  device: string;
  onDeviceChange: (device: string) => void;
  matchCount: number;
  totalCount: number;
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
  summary,
  summaryLoading,
  devices,
  devicesLoading,
  device,
  onDeviceChange,
  matchCount,
  totalCount,
}: ModelCatalogueHeaderProps) => {
  const intl = useIntl();
  const inputRef = useRef<HTMLInputElement | null>(null);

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
              "aria-label": intl.formatMessage({
                defaultMessage: "Search models...",
              }),
            },
            input: {
              ref: inputRef,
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
                    onClick={() => {
                      onSearchChange("");
                      // The adornment unmounts with the query, so the focus
                      // it held has to come back to the field.
                      inputRef.current?.focus();
                    }}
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

      <HardwareSummaryLine
        summary={summary}
        loading={summaryLoading}
        devices={devices}
        devicesLoading={devicesLoading}
        device={device}
        onDeviceChange={onDeviceChange}
        trailing={
          <Typography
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
        }
      />
    </Stack>
  );
};
