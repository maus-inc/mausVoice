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
import { useId } from "react";
import type { LocalSidecarDevice } from "../../../sidecars";
import type { HardwareSummary as HardwareValues } from "../../../utils/model-recommendation.utils";
import { visuallyHidden } from "../../../styles/a11y";
import { rowFocusRingSx } from "./model-row-styles";

const FACT_GLYPH_SIZE = 16;

const HardwareFact = ({
  icon,
  children,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
}) => (
  <Stack
    direction="row"
    spacing="6px"
    sx={{ alignItems: "center", color: "text.secondary", minWidth: 0 }}
  >
    {icon}
    <Typography
      variant="bodySmall"
      sx={{
        color: "inherit",
        overflowWrap: "anywhere",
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
};

/**
 * The detected machine, and the control that overrides which device runs a
 * model. The values are the real ones `SystemCapabilities` returned; loading and
 * unavailable are separate states, and an answered machine with no compatible
 * adapter says so in the same line, in words.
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
}: HardwareSummaryProps) => {
  const intl = useIntl();
  const gpuNoteId = useId();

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
          <Typography variant="bodySmall" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Reading this device..." />
          </Typography>
        )}
        {!loading && !summary && (
          <Typography variant="bodySmall" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Device details unavailable" />
          </Typography>
        )}
        {summary && (
          <>
            <Typography
              variant="bodySmall"
              sx={{ color: "inherit", whiteSpace: "nowrap" }}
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
            {summary.gpu ? (
              <>
                {/* A tooltip only a mouse can open hides the note from every
                    keyboard user, so the GPU fact is a focus stop and the note
                    is its description, present whether or not the tip opened. */}
                <Box
                  component="span"
                  tabIndex={0}
                  aria-describedby={gpuNoteId}
                  sx={{
                    display: "inline-flex",
                    minWidth: 0,
                    ...rowFocusRingSx,
                  }}
                >
                  <Tooltip
                    title={<GpuScopeNote />}
                    placement="top"
                    describeChild
                  >
                    <Stack
                      component="span"
                      sx={{ display: "inline-flex", minWidth: 0 }}
                    >
                      <HardwareFact
                        icon={
                          <Gpu
                            size={FACT_GLYPH_SIZE}
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                        }
                      >
                        {summary.gpu.name}
                      </HardwareFact>
                    </Stack>
                  </Tooltip>
                </Box>
                <Box component="span" id={gpuNoteId} sx={visuallyHidden}>
                  <GpuScopeNote />
                </Box>
              </>
            ) : (
              <HardwareFact
                icon={
                  <Gpu
                    size={FACT_GLYPH_SIZE}
                    strokeWidth={1.9}
                    aria-hidden="true"
                  />
                }
              >
                <FormattedMessage defaultMessage="No GPU" />
              </HardwareFact>
            )}
          </>
        )}

        {/* The picker reads the device list, not the capability summary, so a
            failed capability read must not take it away. */}
        {devices.length > 1 ? (
          <FormControl size="small" sx={{ flexShrink: 0 }}>
            <Select
              value={device}
              onChange={(event) => onDeviceChange(String(event.target.value))}
              disabled={devicesLoading}
              renderValue={(selected) => {
                const chosen = devices.find((item) => item.id === selected);
                if (!chosen) {
                  return "";
                }
                // "GPU" cannot tell two GPUs apart, so the chip names the
                // device whenever the mode alone would be ambiguous.
                const sameMode = devices.filter(
                  (item) => item.mode === chosen.mode,
                );
                return sameMode.length > 1
                  ? chosen.name
                  : deviceModeLabel(chosen);
              }}
              inputProps={{
                "aria-label": intl.formatMessage({
                  defaultMessage: "Processing device",
                }),
              }}
              sx={(theme) => ({
                typography: "bodySmall",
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
                  outline: "2px solid var(--app-focus-ring)",
                  outlineOffset: 2,
                  borderRadius: 0.5,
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

        {devicesLoading && devices.length === 0 && (
          <Typography variant="bodySmall" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Loading devices..." />
          </Typography>
        )}
        {!devicesLoading && devices.length === 0 && (
          <Typography variant="bodySmall" sx={{ color: "inherit" }}>
            <FormattedMessage defaultMessage="Device list unavailable" />
          </Typography>
        )}
      </Stack>
    </Stack>
  );
};
