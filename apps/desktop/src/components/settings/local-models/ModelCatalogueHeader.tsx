import { Box, Stack, TextField, Typography } from "@mui/material";
import { PackageSearch } from "lucide-react";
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

  return (
    <Stack spacing={1.25} sx={{ width: "100%" }}>
      <Stack
        direction="row"
        useFlexGap
        sx={{ alignItems: "center", flexWrap: "wrap", gap: 1.5 }}
      >
        <Typography
          component="h3"
          sx={{
            flex: "1 1 auto",
            fontSize: 28,
            lineHeight: "34px",
            fontWeight: 500,
            letterSpacing: "-0.02em",
          }}
        >
          <FormattedMessage defaultMessage="Models" />
        </Typography>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <PackageSearch
            size={20}
            strokeWidth={1.9}
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          />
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
            }}
            sx={{
              flex: "0 1 258px",
              minWidth: 180,
              "& .MuiOutlinedInput-root": {
                borderRadius: 999,
                height: 36,
                fontSize: 15,
                "& fieldset": { borderColor: "text.disabled" },
                "&:hover fieldset": { borderColor: "text.secondary" },
              },
              "& .MuiInputBase-input": { px: 2 },
            }}
          />
        </Stack>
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
            variant="caption"
            sx={{
              color: "text.secondary",
              ml: "auto",
              pl: 1.5,
              whiteSpace: "nowrap",
              fontSize: 13,
            }}
          >
            {matchCount === totalCount ? (
              <FormattedMessage defaultMessage="Available models" />
            ) : (
              <FormattedMessage
                defaultMessage="{matchCount} of {totalCount} models"
                values={{ matchCount, totalCount }}
              />
            )}
          </Typography>
        }
      />

      <Box
        aria-hidden="true"
        sx={(theme) => ({
          height: "1px",
          width: "100%",
          background: `linear-gradient(90deg, transparent, ${theme.vars.palette.divider} 28%, ${theme.vars.palette.divider} 72%, transparent)`,
        })}
      />
    </Stack>
  );
};
