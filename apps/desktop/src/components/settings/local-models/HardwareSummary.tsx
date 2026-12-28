import {
  Box,
  Divider,
  FormControl,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import { Cpu, MemoryStick, Monitor } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import type { LocalSidecarDevice } from "../../../sidecars";
import { settingGlyphProps } from "../setting-row-chassis";
import type { HardwareSummary as HardwareValues } from "../../../utils/model-recommendation.utils";

const HardwareFact = ({
  icon,
  children,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
}) => (
  <Stack
    direction="row"
    spacing={0.5}
    sx={{ alignItems: "center", color: "text.secondary", minWidth: 0 }}
  >
    {icon}
    <Typography
      variant="caption"
      sx={{ color: "inherit", whiteSpace: "nowrap" }}
    >
      {children}
    </Typography>
  </Stack>
);

const deviceModeLabel = (device: LocalSidecarDevice): string =>
  device.mode === "gpu" ? "GPU" : "CPU";

export type HardwareSummaryProps = {
  summary: HardwareValues | null;
  loading: boolean;
  devices: LocalSidecarDevice[];
  devicesLoading: boolean;
  device: string;
  onDeviceChange: (device: string) => void;
};

/**
 * The detected machine, and the one control that overrides which device runs a
 * model. The values are the real ones `SystemCapabilities` returned; loading and
 * unavailable are separate states, and an answered machine with no compatible
 * adapter says so rather than leaving the slot empty.
 */
export const HardwareSummary = ({
  summary,
  loading,
  devices,
  devicesLoading,
  device,
  onDeviceChange,
}: HardwareSummaryProps) => {
  const intl = useIntl();

  return (
    <Stack spacing={1} sx={{ minWidth: 0, flex: "1 1 auto" }}>
      <Stack
        direction="row"
        spacing={1.5}
        useFlexGap
        sx={{
          alignItems: "center",
          flexWrap: "wrap",
          color: "text.secondary",
        }}
        aria-live="polite"
      >
        {loading && (
          <Typography variant="caption" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Reading this device..." />
          </Typography>
        )}
        {!loading && !summary && (
          <Typography variant="caption" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Device details unavailable" />
          </Typography>
        )}
        {summary && (
          <>
            <Typography variant="caption" sx={{ color: "inherit" }}>
              <FormattedMessage defaultMessage="This device:" />
            </Typography>
            <HardwareFact
              icon={
                <MemoryStick
                  {...settingGlyphProps}
                  size={14}
                  aria-hidden="true"
                />
              }
            >
              {intl.formatMessage(
                { defaultMessage: "{size} GB RAM" },
                { size: intl.formatNumber(Math.round(summary.ramGb)) },
              )}
            </HardwareFact>
            {summary.cpuCores > 0 && (
              <HardwareFact
                icon={
                  <Cpu {...settingGlyphProps} size={14} aria-hidden="true" />
                }
              >
                {intl.formatMessage(
                  {
                    defaultMessage:
                      "{count, plural, one {# core} other {# cores}}",
                  },
                  { count: summary.cpuCores },
                )}
              </HardwareFact>
            )}
            <HardwareFact
              icon={
                <Monitor {...settingGlyphProps} size={14} aria-hidden="true" />
              }
            >
              {summary.gpu ? (
                summary.gpu.name
              ) : (
                <FormattedMessage defaultMessage="No compatible GPU" />
              )}
            </HardwareFact>
          </>
        )}

        {devices.length > 0 && (
          <>
            <Divider
              orientation="vertical"
              flexItem
              sx={{ alignSelf: "center", height: 16 }}
            />
            <FormControl size="small" sx={{ minWidth: 0 }}>
              <Select
                value={device}
                onChange={(event) => onDeviceChange(String(event.target.value))}
                disabled={devicesLoading}
                inputProps={{
                  "aria-label": intl.formatMessage({
                    defaultMessage: "Processing device",
                  }),
                }}
                sx={{
                  typography: "body2",
                  bgcolor: "transparent",
                  "& .MuiSelect-select": { py: 0.5, pl: 1 },
                  "& .MuiOutlinedInput-notchedOutline": { borderRadius: 1 },
                  "& .MuiSelect-icon": { right: 6 },
                }}
              >
                {devices.map((item) => (
                  <MenuItem key={item.id} value={item.id}>
                    {`${item.name} (${deviceModeLabel(item)})`}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </>
        )}
        {devicesLoading && devices.length === 0 && (
          <Typography variant="caption" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Loading devices..." />
          </Typography>
        )}
        {!devicesLoading && devices.length === 0 && (
          <Typography variant="caption" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Device list unavailable" />
          </Typography>
        )}
      </Stack>

      {summary?.gpu && (
        <Box>
          <Typography variant="caption" sx={{ color: "text.secondary" }}>
            <FormattedMessage defaultMessage="Whisper can use the GPU. Parakeet, Canary and SenseVoice run on the CPU." />
          </Typography>
        </Box>
      )}
    </Stack>
  );
};
