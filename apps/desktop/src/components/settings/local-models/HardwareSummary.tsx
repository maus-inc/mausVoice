import {
  Box,
  FormControl,
  MenuItem,
  Select,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { Cpu, Gpu, MemoryStick } from "lucide-react";
import { FormattedMessage, useIntl } from "react-intl";
import type { LocalSidecarDevice } from "../../../sidecars";
import type { HardwareSummary as HardwareValues } from "../../../utils/model-recommendation.utils";
import { visuallyHidden } from "../../../styles/a11y";

const FACT_GLYPH_SIZE = 15;

const HardwareFact = ({
  icon,
  struck = false,
  children,
}: {
  icon: React.ReactNode;
  struck?: boolean;
  children: React.ReactNode;
}) => (
  <Stack
    direction="row"
    spacing="6px"
    sx={{ alignItems: "center", color: "text.secondary", minWidth: 0 }}
  >
    {icon}
    <Typography
      variant="caption"
      sx={{
        color: "inherit",
        fontSize: 13,
        whiteSpace: "nowrap",
        textDecoration: struck ? "line-through" : undefined,
      }}
    >
      {children}
    </Typography>
  </Stack>
);

const deviceModeLabel = (device: LocalSidecarDevice): string =>
  device.mode === "gpu" ? "GPU" : "CPU";

/**
 * The one sentence that explains which families the adapter accelerates. It
 * lives on the GPU fact rather than on a line of its own, so the header stays
 * the board's single row of facts.
 */
const GpuScopeNote = () => (
  <FormattedMessage defaultMessage="Whisper can use the GPU. Parakeet, Canary and SenseVoice run on the CPU." />
);

export type HardwareSummaryProps = {
  summary: HardwareValues | null;
  loading: boolean;
  devices: LocalSidecarDevice[];
  devicesLoading: boolean;
  device: string;
  onDeviceChange: (device: string) => void;
  /** Rendered at the end of the facts line, where a row count or a link goes. */
  trailing?: React.ReactNode;
};

/**
 * The detected machine, and the control that overrides which device runs a
 * model. The values are the real ones `SystemCapabilities` returned; loading and
 * unavailable are separate states, and an answered machine with no compatible
 * adapter says so in the same line, struck through so it reads as a capability
 * this machine does not have rather than a value it does.
 *
 * The device picker appears only when there is a choice to make. One device is
 * not a decision, and a select that cannot change anything is a control that
 * reports a non-choice.
 */
export const HardwareSummary = ({
  summary,
  loading,
  devices,
  devicesLoading,
  device,
  onDeviceChange,
  trailing,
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
          flexWrap: "nowrap",
          overflow: "hidden",
          color: "text.secondary",
        }}
        aria-live="polite"
      >
        {loading && (
          <Typography variant="caption" sx={{ color: "inherit", fontSize: 13 }}>
            <FormattedMessage defaultMessage="Reading this device..." />
          </Typography>
        )}
        {!loading && !summary && (
          <Typography variant="caption" sx={{ color: "inherit", fontSize: 13 }}>
            <FormattedMessage defaultMessage="Device details unavailable" />
          </Typography>
        )}
        {summary && (
          <>
            <Typography
              variant="caption"
              sx={{ color: "inherit", fontSize: 13, whiteSpace: "nowrap" }}
            >
              <FormattedMessage defaultMessage="This device:" />
            </Typography>
            <HardwareFact
              icon={
                <MemoryStick
                  size={FACT_GLYPH_SIZE}
                  strokeWidth={1.9}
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
                  <Cpu
                    size={FACT_GLYPH_SIZE}
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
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
            <Tooltip
              title={summary.gpu ? <GpuScopeNote /> : ""}
              placement="top"
            >
              <Stack
                component="span"
                sx={{
                  display: "inline-flex",
                  minWidth: 0,
                  maxWidth: 260,
                  overflow: "hidden",
                  "& .MuiTypography-root": {
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  },
                }}
              >
                <HardwareFact
                  struck={!summary.gpu}
                  icon={
                    <Gpu
                      size={FACT_GLYPH_SIZE}
                      strokeWidth={1.9}
                      aria-hidden="true"
                    />
                  }
                >
                  {summary.gpu ? (
                    summary.gpu.name
                  ) : (
                    <FormattedMessage defaultMessage="No compatible GPU" />
                  )}
                </HardwareFact>
              </Stack>
            </Tooltip>
            {devices.length > 1 ? (
              <FormControl size="small" sx={{ flexShrink: 0 }}>
                <Select
                  value={device}
                  onChange={(event) =>
                    onDeviceChange(String(event.target.value))
                  }
                  disabled={devicesLoading}
                  renderValue={(selected) => {
                    const chosen = devices.find((item) => item.id === selected);
                    return chosen ? deviceModeLabel(chosen) : "";
                  }}
                  inputProps={{
                    "aria-label": intl.formatMessage({
                      defaultMessage: "Processing device",
                    }),
                  }}
                  sx={(theme) => ({
                    typography: "caption",
                    fontSize: 13,
                    color: "text.secondary",
                    bgcolor: "transparent",
                    "& .MuiSelect-select": {
                      py: 0,
                      pl: 0,
                      pr: `${theme.spacing(2)} !important`,
                    },
                    "& .MuiOutlinedInput-notchedOutline": { border: 0 },
                    "& .MuiSelect-icon": { right: 0, color: "text.secondary" },
                    // The chip has no border of its own, so focus draws one.
                    "&.Mui-focused .MuiSelect-select": {
                      outline: `2px solid ${theme.vars.palette.primary.main}`,
                      outlineOffset: 2,
                      borderRadius: 4,
                    },
                  })}
                >
                  {devices.map((item) => (
                    <MenuItem key={item.id} value={item.id}>
                      {`${item.name} (${deviceModeLabel(item)})`}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            ) : null}
            {summary.gpu ? (
              <Box component="span" sx={visuallyHidden}>
                <GpuScopeNote />
              </Box>
            ) : null}
          </>
        )}

        {devicesLoading && devices.length === 0 && (
          <Typography variant="caption" sx={{ color: "inherit", fontSize: 13 }}>
            <FormattedMessage defaultMessage="Loading devices..." />
          </Typography>
        )}
        {!devicesLoading && devices.length === 0 && (
          <Typography variant="caption" sx={{ color: "inherit", fontSize: 13 }}>
            <FormattedMessage defaultMessage="Device list unavailable" />
          </Typography>
        )}
        {trailing}
      </Stack>
    </Stack>
  );
};
