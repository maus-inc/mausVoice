import {
  Alert,
  Button,
  Box,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  SelectChangeEvent,
  Stack,
  Typography,
} from "@mui/material";
import { Nullable } from "@maus-inc/types";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FormattedMessage } from "react-intl";
import { commands } from "@maus-inc/desktop-native-apis";
import { subscribeDeviceChange } from "../../utils/device-change.utils";
import { revealAdjacentFeedback } from "../common/reveal-adjacent-feedback";
import { containerQuery } from "../../styles/viewport";

/** The menu is portaled and sized on its own, so its paper is the container
 * these rules measure. A viewport query missed a narrow dialog in a wide
 * window and left long device names clipped. */
const narrowMenuQuery = containerQuery(240);

const AUTO_OPTION_VALUE = "__microphone_auto__";

export type MicrophoneOption = {
  value: string;
  label: string;
  isDefault?: boolean;
  caution?: boolean;
  unavailable?: boolean;
  /**
   * The backend's verdict on whether this is a Bluetooth headset.
   *
   * Carried through rather than re-derived from the label by whoever needs it:
   * the backend has the transcript of the same marker list, and a second
   * derivation is a second answer.
   */
  bluetooth?: boolean;
};

export type MicrophoneSelectorProps = {
  value: Nullable<string>;
  onChange: (value: Nullable<string>) => void;
  microphones?: MicrophoneOption[];
  disabled?: boolean;
  /**
   * Reports the loaded list whenever it changes.
   *
   * The dialog needs one field of one device -- whether the selected one is
   * Bluetooth, for the keep-ready warning -- and the alternative was to load the
   * device list twice, or to re-derive the answer from a label the backend has
   * already judged. Lifting the list is the smaller of the three, and it keeps a
   * single source: whatever the selector shows is what the warning reasons about.
   */
  onDevicesKnown?: (devices: MicrophoneOption[]) => void;
};

function useRefreshErrorVisibility(error: "manual" | "background" | null) {
  const refreshRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  // Reveal feedback only for an explicit refresh whose initiator is still
  // focused. A device-change failure or a user who moved on must not scroll
  // their workspace out from underneath them.
  useLayoutEffect(() => {
    if (
      error === "manual" &&
      refreshRef.current &&
      errorRef.current &&
      document.activeElement === refreshRef.current
    ) {
      revealAdjacentFeedback(refreshRef.current, errorRef.current);
    }
  }, [error]);

  return { refreshRef, errorRef };
}

function useMicrophoneOptions(microphones: MicrophoneOption[] | undefined) {
  const [devices, setDevices] = useState<MicrophoneOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<"manual" | "background" | null>(null);
  const requestGeneration = useRef(0);
  const loadingRef = useRef(false);

  const loadDevices = useCallback(async (manual = false) => {
    const generation = ++requestGeneration.current;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      // The backend disambiguates names; labels are persisted preference keys.
      const result = await commands.listMicrophones();
      if (generation !== requestGeneration.current) return;
      setDevices(
        result.map((device) => ({
          value: device.label,
          label: device.label,
          isDefault: device.isDefault,
          caution: device.caution,
          bluetooth: device.bluetooth,
        })),
      );
    } catch {
      if (generation !== requestGeneration.current) return;
      // Native errors may contain device names or local user paths.
      setError(manual ? "manual" : "background");
    } finally {
      if (generation === requestGeneration.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    if (microphones !== undefined) {
      setDevices(microphones);
      loadingRef.current = false;
      setLoading(false);
      setError(null);
    } else {
      void loadDevices();
      if (typeof navigator !== "undefined") {
        unsubscribe = subscribeDeviceChange(navigator.mediaDevices, () => {
          void loadDevices();
        });
      }
    }
    return () => {
      // Invalidate native requests on unmount, mode changes and StrictMode replay.
      ++requestGeneration.current;
      loadingRef.current = false;
      unsubscribe?.();
    };
  }, [loadDevices, microphones]);

  return { devices, loading, loadingRef, error, loadDevices };
}

export const MicrophoneSelector = ({
  value,
  onChange,
  microphones,
  disabled = false,
  onDevicesKnown,
}: MicrophoneSelectorProps) => {
  const { devices, loading, loadingRef, error, loadDevices } =
    useMicrophoneOptions(microphones);

  // Reported from an effect rather than from inside `loadDevices`, so the owner
  // hears about the `microphones` prop path too, and so the callback cannot fire
  // during the render that is still deciding whether to load anything.
  useEffect(() => {
    onDevicesKnown?.(devices);
  }, [devices, onDevicesKnown]);

  const { refreshRef, errorRef } = useRefreshErrorVisibility(error);

  const selectValue = value ?? AUTO_OPTION_VALUE;

  const options = useMemo(() => {
    const base = [...devices];
    if (value && !base.some((device) => device.value === value)) {
      base.push({
        value,
        label: value,
        caution: true,
        unavailable: true,
      });
    }
    return base;
  }, [devices, value]);

  const handleSelectChange = useCallback(
    (event: SelectChangeEvent<string>) => {
      const nextValue = event.target.value;
      const normalized = nextValue === AUTO_OPTION_VALUE ? null : nextValue;
      onChange(normalized);
    },
    [onChange],
  );

  const handleRefresh = useCallback(() => {
    if (!loadingRef.current && !disabled && microphones === undefined) {
      void loadDevices(true);
    }
  }, [loadDevices, loadingRef, disabled, microphones]);

  return (
    <Stack spacing={1.5}>
      <FormControl fullWidth size="small" disabled={disabled || loading}>
        <InputLabel id="microphone-select-label">
          <FormattedMessage defaultMessage="Microphone" />
        </InputLabel>
        <Select
          labelId="microphone-select-label"
          value={selectValue}
          label={<FormattedMessage defaultMessage="Microphone" />}
          onChange={handleSelectChange}
          MenuProps={{
            slotProps: {
              paper: {
                sx: {
                  containerType: "inline-size",
                  [narrowMenuQuery]: {
                    maxHeight: "calc(100dvh - 16px)",
                    overflowY: "auto",
                    "& .MuiMenuItem-root": {
                      alignItems: "flex-start",
                      whiteSpace: "normal",
                    },
                  },
                },
              },
            },
          }}
        >
          <MenuItem value={AUTO_OPTION_VALUE}>
            <Stack
              direction="row"
              spacing={1}
              sx={{
                justifyContent: "space-between",
                alignItems: "center",
                [narrowMenuQuery]: {
                  flexDirection: "column",
                  alignItems: "flex-start",
                  gap: 0.5,
                  width: "100%",
                },
              }}
            >
              <Typography>
                <FormattedMessage defaultMessage="Automatic" />
              </Typography>
              <Chip
                size="small"
                label={<FormattedMessage defaultMessage="Recommended" />}
                color="primary"
                variant="filled"
              />
            </Stack>
          </MenuItem>
          <Divider aria-hidden="true" sx={{ my: 0.5 }} />
          {options.map((option) => (
            <MenuItem
              key={option.value}
              value={option.value}
              sx={{ whiteSpace: "normal" }}
            >
              <Stack
                direction="row"
                spacing={2}
                sx={{
                  justifyContent: "space-between",
                  width: "100%",
                  minWidth: 0,
                  [narrowMenuQuery]: {
                    flexDirection: "column",
                    alignItems: "flex-start",
                    gap: 0.5,
                  },
                }}
              >
                <Box
                  sx={{
                    display: "flex",
                    flexDirection: "column",
                    minWidth: 0,
                  }}
                >
                  <Typography
                    noWrap
                    sx={{
                      [narrowMenuQuery]: {
                        whiteSpace: "normal",
                        overflow: "visible",
                        overflowWrap: "anywhere",
                        textOverflow: "clip",
                      },
                    }}
                  >
                    {option.unavailable ? (
                      <FormattedMessage
                        defaultMessage="{microphone} (unavailable)"
                        values={{ microphone: option.label }}
                      />
                    ) : (
                      option.label
                    )}
                  </Typography>
                  {option.unavailable && (
                    <Typography
                      variant="caption"
                      sx={{
                        color: "warning.main",
                      }}
                    >
                      <FormattedMessage defaultMessage="Currently unavailable" />
                    </Typography>
                  )}
                  {option.caution && !option.unavailable && (
                    <Typography
                      variant="caption"
                      sx={{
                        color: "text.secondary",
                      }}
                    >
                      <FormattedMessage defaultMessage="May provide lower audio quality" />
                    </Typography>
                  )}
                </Box>
                <Stack
                  direction="row"
                  spacing={0.75}
                  sx={{
                    alignItems: "center",
                    flexWrap: "wrap",
                  }}
                >
                  {option.isDefault && (
                    <Chip
                      size="small"
                      label={<FormattedMessage defaultMessage="Default" />}
                      color="primary"
                      variant="outlined"
                    />
                  )}
                  {option.caution && !option.unavailable && (
                    <Chip
                      size="small"
                      label={<FormattedMessage defaultMessage="Caution" />}
                      color="warning"
                      variant="outlined"
                    />
                  )}
                </Stack>
              </Stack>
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: "center",
        }}
      >
        <Button
          ref={refreshRef}
          variant="text"
          onClick={handleRefresh}
          size="small"
          disabled={disabled || microphones !== undefined}
          aria-disabled={loading || undefined}
          aria-busy={loading || undefined}
          sx={{
            '&[aria-disabled="true"]': {
              color: "action.disabled",
            },
          }}
        >
          <FormattedMessage defaultMessage="Refresh devices" />
        </Button>
        {loading && <CircularProgress size={18} aria-hidden="true" />}
      </Stack>

      {error && (
        <Alert ref={errorRef} severity="error">
          <FormattedMessage defaultMessage="Unable to fetch microphones. Please try again." />
        </Alert>
      )}
    </Stack>
  );
};
