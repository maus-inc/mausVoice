import { Box, Divider, Stack, TextField, Typography } from "@mui/material";
import { Boxes } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import type { LocalSidecarDevice } from "../../../sidecars";
import type { HardwareSummary } from "../../../utils/model-recommendation.utils";
import { settingGlyphProps } from "../setting-row-chassis";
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
 * one field that narrows it. The count on the right reports the filter result
 * rather than repeating the section name above the section.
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
    <Stack spacing={1.5} sx={{ width: "100%" }}>
      <Stack
        direction="row"
        useFlexGap
        sx={{
          alignItems: "center",
          flexWrap: "wrap",
          gap: 1.5,
        }}
      >
        <Typography component="h3" variant="h6" sx={{ flex: "1 1 auto" }}>
          <FormattedMessage defaultMessage="Models" />
        </Typography>
        <Stack
          direction="row"
          sx={{
            alignItems: "center",
            gap: 1,
            flex: "0 1 300px",
            minWidth: 200,
          }}
        >
          <Box
            component="span"
            sx={{
              display: "inline-flex",
              color: "text.secondary",
              flexShrink: 0,
            }}
          >
            <Boxes {...settingGlyphProps} size={18} aria-hidden="true" />
          </Box>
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
            fullWidth
            sx={{ "& .MuiOutlinedInput-root": { borderRadius: 1 } }}
          />
        </Stack>
      </Stack>

      <Stack direction="row" useFlexGap sx={{ alignItems: "center", gap: 1.5 }}>
        <HardwareSummaryLine
          summary={summary}
          loading={summaryLoading}
          devices={devices}
          devicesLoading={devicesLoading}
          device={device}
          onDeviceChange={onDeviceChange}
        />
        <Typography
          variant="caption"
          sx={{ color: "text.secondary", ml: "auto", whiteSpace: "nowrap" }}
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
      </Stack>

      <Divider />
    </Stack>
  );
};
