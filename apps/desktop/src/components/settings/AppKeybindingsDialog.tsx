import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Select,
  SelectChangeEvent,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import { AppTarget } from "@maus-inc/types";
import type { ChangeEvent } from "react";
import { useMemo } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  setAppTargetInsertionMethod,
  setAppTargetPasteKeybind,
  setAppTargetTypingSpeed,
} from "../../actions/app-target.actions";
import { updateUserPreferences } from "../../actions/user.actions";
import { produceAppState, useAppStore } from "../../store";
import { getMyUserPreferences } from "../../utils/user.utils";
import { ElasticSlider } from "../common/ElasticSlider";
import { StorageImage } from "../common/StorageImage";
import { withSelectListboxLabel } from "../common/chromeMenu";

export const AppKeybindingsDialog = () => {
  const intl = useIntl();
  const open = useAppStore((state) => state.settings.appKeybindingsDialogOpen);
  const appTargets = useAppStore((state) => state.appTargetById);
  const defaultPasteKeybind = useAppStore(
    (state) => getMyUserPreferences(state)?.pasteKeybind ?? "shift+insert",
  );
  const defaultInsertionMethod = useAppStore(
    (state) => getMyUserPreferences(state)?.insertionMethod ?? "paste",
  );
  const defaultTypingSpeedMs = useAppStore(
    (state) => getMyUserPreferences(state)?.typingSpeedMs ?? 5,
  );
  const defaultInsertionMethodLabel = intl.formatMessage({
    defaultMessage: "Default insertion method",
  });
  const defaultPasteBindingLabel = intl.formatMessage({
    defaultMessage: "Default paste binding",
  });

  const sortedTargets = useMemo(
    () =>
      Object.values(appTargets).sort((a, b) =>
        (a.name ?? "").localeCompare(b.name ?? ""),
      ),
    [appTargets],
  );

  const handleClose = () => {
    produceAppState((draft) => {
      draft.settings.appKeybindingsDialogOpen = false;
    });
  };

  const handleDefaultChange = (event: SelectChangeEvent<string>) => {
    const value = event.target.value;
    void updateUserPreferences((prefs) => {
      prefs.pasteKeybind = value === "shift+insert" ? null : value;
    }).catch(() => {});
  };

  const handleDefaultInsertionMethodChange = (
    event: SelectChangeEvent<string>,
  ) => {
    const value = event.target.value;
    void updateUserPreferences((prefs) => {
      prefs.insertionMethod = value === "paste" ? null : value;
    }).catch(() => {});
  };

  const handleDefaultTypingSpeedCommit = (num: number) =>
    updateUserPreferences((prefs) => {
      prefs.typingSpeedMs = num;
    });

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        <FormattedMessage defaultMessage="Text insertion options" />
      </DialogTitle>
      <DialogContent>
        <Typography
          variant="body2"
          sx={{
            color: "text.secondary",
            mb: 2,
          }}
        >
          <FormattedMessage defaultMessage="Choose how mausVoice inserts text and which paste shortcut to use when paste insertion is selected." />
        </Typography>
        <Stack
          direction={{ xs: "column", sm: "row" }}
          spacing={1.5}
          useFlexGap
          sx={{
            alignItems: { xs: "stretch", sm: "center" },
            justifyContent: "space-between",
            backgroundColor: "level1",
            mb: 2,
            borderRadius: 1,
            px: 1.5,
            py: 1,
          }}
        >
          <Stack sx={{ minWidth: 0 }}>
            <Typography variant="body2">
              <FormattedMessage defaultMessage="Default insertion method" />
            </Typography>
            <Typography
              variant="caption"
              sx={{
                color: "text.secondary",
              }}
            >
              <FormattedMessage defaultMessage="How text is inserted into applications" />
            </Typography>
          </Stack>
          <Select
            value={defaultInsertionMethod}
            inputProps={{ "aria-label": defaultInsertionMethodLabel }}
            MenuProps={withSelectListboxLabel({}, defaultInsertionMethodLabel)}
            onChange={handleDefaultInsertionMethodChange}
            size="small"
            variant="outlined"
            sx={{ minWidth: 170, flexShrink: 0 }}
          >
            <MenuItem value="paste">
              <FormattedMessage defaultMessage="Paste (clipboard)" />
            </MenuItem>
            <MenuItem value="type">
              <FormattedMessage defaultMessage="Simulated typing" />
            </MenuItem>
          </Select>
        </Stack>
        {defaultInsertionMethod === "type" && (
          <Stack
            sx={{
              backgroundColor: "level1",
              mb: 2,
              borderRadius: 1,
              px: 1.5,
              py: 1,
            }}
          >
            <Typography variant="body2">
              <FormattedMessage defaultMessage="Default simulated typing speed" />
            </Typography>
            <Stack
              direction="row"
              spacing={2}
              sx={{
                alignItems: "center",
                // Keep the active value bubble clear of the heading above.
                pt: 4,
              }}
            >
              <ElasticSlider
                value={defaultTypingSpeedMs}
                ariaLabel={intl.formatMessage({
                  defaultMessage: "Default simulated typing speed",
                })}
                onCommit={handleDefaultTypingSpeedCommit}
                min={1}
                max={40}
                step={1}
                valueLabelDisplay="auto"
                valueLabelFormat={(value) => `${value}ms`}
              />
            </Stack>
          </Stack>
        )}
        {defaultInsertionMethod === "paste" && (
          <Stack
            direction={{ xs: "column", sm: "row" }}
            spacing={1.5}
            useFlexGap
            sx={{
              alignItems: { xs: "stretch", sm: "center" },
              justifyContent: "space-between",
              backgroundColor: "level1",
              mb: 2,
              borderRadius: 1,
              px: 1.5,
              py: 1,
            }}
          >
            <Stack sx={{ minWidth: 0 }}>
              <Typography variant="body2">
                <FormattedMessage defaultMessage="Default paste binding" />
              </Typography>
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                }}
              >
                <FormattedMessage defaultMessage="Used for unregistered apps and as the default for new apps" />
              </Typography>
            </Stack>
            <Select
              value={defaultPasteKeybind}
              inputProps={{ "aria-label": defaultPasteBindingLabel }}
              MenuProps={withSelectListboxLabel({}, defaultPasteBindingLabel)}
              onChange={handleDefaultChange}
              size="small"
              variant="outlined"
              sx={{ minWidth: 170, flexShrink: 0 }}
            >
              <MenuItem value="shift+insert">
                <FormattedMessage defaultMessage="Default (Shift+Insert)" />
              </MenuItem>
              <MenuItem value="ctrl+v">
                <FormattedMessage defaultMessage="Ctrl+V" />
              </MenuItem>
              <MenuItem value="ctrl+shift+v">
                <FormattedMessage defaultMessage="Terminal (Ctrl+Shift+V)" />
              </MenuItem>
            </Select>
          </Stack>
        )}
        {sortedTargets.length === 0 ? (
          <Typography
            variant="body2"
            sx={{
              color: "text.secondary",
              py: 2,
            }}
          >
            <FormattedMessage defaultMessage="No apps registered yet. Start dictating in an app and it will appear here." />
          </Typography>
        ) : (
          <>
            <Stack
              direction="row"
              sx={{
                display: { xs: "none", sm: "flex" },
                justifyContent: "space-between",
                px: 1,
                mb: 1,
              }}
            >
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                }}
              >
                <FormattedMessage defaultMessage="App" />
              </Typography>
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                }}
              >
                <FormattedMessage defaultMessage="Insertion method" />
              </Typography>
            </Stack>
            {sortedTargets.map((target) => (
              <AppKeybindingRow
                key={target.id}
                target={target}
                defaultInsertionMethod={defaultInsertionMethod}
                defaultPasteKeybind={defaultPasteKeybind}
                defaultTypingSpeedMs={defaultTypingSpeedMs}
              />
            ))}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>
          <FormattedMessage defaultMessage="Close" />
        </Button>
      </DialogActions>
    </Dialog>
  );
};

type AppKeybindingRowProps = {
  target: AppTarget;
  defaultInsertionMethod: string;
  defaultPasteKeybind: string;
  defaultTypingSpeedMs: number;
};

const pasteKeybindLabel = (keybind: string) => {
  switch (keybind) {
    case "ctrl+v":
      return "Ctrl+V";
    case "ctrl+shift+v":
      return "Ctrl+Shift+V";
    default:
      return "Shift+Insert";
  }
};

const AppKeybindingRow = ({
  target,
  defaultInsertionMethod,
  defaultPasteKeybind,
  defaultTypingSpeedMs,
}: AppKeybindingRowProps) => {
  const intl = useIntl();
  const appName = target.name ?? target.id;
  const insertionMethodLabel = intl.formatMessage(
    { defaultMessage: "Insertion method for {app}" },
    { app: appName },
  );
  const pasteBindingLabel = intl.formatMessage(
    { defaultMessage: "Paste binding for {app}" },
    { app: appName },
  );
  const pasteKeybindValue = target.pasteKeybind ?? "default";
  const insertionMethodValue = target.insertionMethod ?? "default";
  const effectiveInsertionMethod =
    target.insertionMethod ?? defaultInsertionMethod;
  const typingSpeedValue = target.typingSpeedMs ?? defaultTypingSpeedMs;
  const useDefaultTypingSpeed = target.typingSpeedMs == null;
  const defaultInsertionMethodLabel =
    defaultInsertionMethod === "type"
      ? intl.formatMessage({ defaultMessage: "Simulated typing" })
      : intl.formatMessage({ defaultMessage: "Paste" });

  const handlePasteKeybindChange = (event: SelectChangeEvent<string>) => {
    const value = event.target.value;
    void setAppTargetPasteKeybind(
      target.id,
      value === "default" ? null : value,
    );
  };

  const handleInsertionMethodChange = (event: SelectChangeEvent<string>) => {
    const value = event.target.value;
    void setAppTargetInsertionMethod(
      target.id,
      value === "default" ? null : value,
    );
  };

  const handleTypingSpeedCommit = async (num: number) => {
    if (!(await setAppTargetTypingSpeed(target.id, num))) {
      throw new Error("Failed to update app target typing speed");
    }
  };

  const handleUseDefaultTypingSpeedChange = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    void setAppTargetTypingSpeed(
      target.id,
      event.target.checked ? null : defaultTypingSpeedMs,
    );
  };

  const showPasteKeybind = effectiveInsertionMethod === "paste";
  const showSpeedSlider = effectiveInsertionMethod === "type";

  return (
    <Stack
      sx={{ backgroundColor: "level1", mb: 1, borderRadius: 1, px: 1.5, py: 1 }}
    >
      <Stack
        direction={{ xs: "column", sm: "row" }}
        spacing={1}
        useFlexGap
        sx={{
          alignItems: { xs: "stretch", sm: "center" },
          justifyContent: "space-between",
        }}
      >
        <Stack
          direction="row"
          spacing={1.5}
          sx={{
            alignItems: "center",
            minWidth: 0,
          }}
        >
          <Box
            sx={{
              overflow: "hidden",
              borderRadius: 0.75,
              minWidth: 32,
              minHeight: 32,
              maxWidth: 32,
              maxHeight: 32,
              bgcolor: "level2",
              flexShrink: 0,
            }}
          >
            {target.iconPath && (
              <StorageImage
                path={target.iconPath}
                alt={
                  target.name ??
                  intl.formatMessage({ defaultMessage: "App icon" })
                }
                size={32}
              />
            )}
          </Box>
          <Typography variant="body2" noWrap>
            {target.name}
          </Typography>
        </Stack>
        <Stack
          spacing={0.5}
          sx={{
            alignItems: { xs: "stretch", sm: "flex-end" },
            flexShrink: 0,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Insertion method" />
          </Typography>
          <Select
            value={insertionMethodValue}
            inputProps={{ "aria-label": insertionMethodLabel }}
            MenuProps={withSelectListboxLabel({}, insertionMethodLabel)}
            onChange={handleInsertionMethodChange}
            size="small"
            variant="outlined"
            sx={{ minWidth: 190, flexShrink: 0 }}
          >
            <MenuItem value="default">
              {intl.formatMessage(
                { defaultMessage: "Use default ({method})" },
                { method: defaultInsertionMethodLabel },
              )}
            </MenuItem>
            <MenuItem value="paste">
              <FormattedMessage defaultMessage="Paste" />
            </MenuItem>
            <MenuItem value="type">
              <FormattedMessage defaultMessage="Simulated typing" />
            </MenuItem>
          </Select>
        </Stack>
      </Stack>
      {showPasteKeybind && (
        <Stack
          direction={{ xs: "column", sm: "row" }}
          spacing={0.5}
          useFlexGap
          sx={{
            alignItems: { xs: "stretch", sm: "center" },
            justifyContent: "space-between",
            mt: 1,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              color: "text.secondary",
            }}
          >
            <FormattedMessage defaultMessage="Paste binding" />
          </Typography>
          <Select
            value={pasteKeybindValue}
            inputProps={{ "aria-label": pasteBindingLabel }}
            MenuProps={withSelectListboxLabel({}, pasteBindingLabel)}
            onChange={handlePasteKeybindChange}
            size="small"
            variant="outlined"
            sx={{ minWidth: 190, flexShrink: 0 }}
          >
            <MenuItem value="default">
              {intl.formatMessage(
                { defaultMessage: "Use default ({keybind})" },
                { keybind: pasteKeybindLabel(defaultPasteKeybind) },
              )}
            </MenuItem>
            <MenuItem value="shift+insert">
              <FormattedMessage defaultMessage="Default (Shift+Insert)" />
            </MenuItem>
            <MenuItem value="ctrl+v">
              <FormattedMessage defaultMessage="Ctrl+V" />
            </MenuItem>
            <MenuItem value="ctrl+shift+v">
              <FormattedMessage defaultMessage="Terminal (Ctrl+Shift+V)" />
            </MenuItem>
          </Select>
        </Stack>
      )}
      {showSpeedSlider && (
        <Stack sx={{ mt: 1 }}>
          <Stack
            direction="row"
            sx={{
              alignItems: "center",
              justifyContent: "space-between",
              mb: 0.5,
            }}
          >
            <Typography
              variant="caption"
              sx={{
                color: "text.secondary",
              }}
            >
              <FormattedMessage defaultMessage="Simulated typing speed" />
            </Typography>
            <Stack
              direction="row"
              spacing={0.5}
              sx={{
                alignItems: "center",
              }}
            >
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                }}
              >
                <FormattedMessage
                  defaultMessage="Use default ({speed}ms)"
                  values={{ speed: defaultTypingSpeedMs }}
                />
              </Typography>
              <Switch
                size="small"
                slotProps={{
                  input: {
                    "aria-label": intl.formatMessage(
                      { defaultMessage: "Use default typing speed for {app}" },
                      { app: appName },
                    ),
                  },
                }}
                checked={useDefaultTypingSpeed}
                onChange={handleUseDefaultTypingSpeedChange}
              />
            </Stack>
          </Stack>
          {!useDefaultTypingSpeed && (
            <Stack
              direction="row"
              spacing={2}
              sx={{
                alignItems: "center",
                // Leave room for the active thumb's value bubble so it does
                // not cover the default-speed switch above the track.
                pt: 4,
              }}
            >
              <Typography
                variant="caption"
                sx={{
                  color: "text.secondary",
                  minWidth: 80,
                }}
              >
                <FormattedMessage defaultMessage="Speed" />
              </Typography>
              <ElasticSlider
                value={typingSpeedValue}
                ariaLabel={intl.formatMessage(
                  { defaultMessage: "Simulated typing speed for {app}" },
                  { app: appName },
                )}
                onCommit={handleTypingSpeedCommit}
                min={1}
                max={40}
                step={1}
                valueLabelDisplay="auto"
                valueLabelFormat={(value) => `${value}ms`}
              />
            </Stack>
          )}
        </Stack>
      )}
    </Stack>
  );
};
