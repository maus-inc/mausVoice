import { Button, Typography } from "@mui/material";
import { Stack } from "@mui/system";
import { FormattedMessage } from "react-intl";
import { loadHotkeys } from "../../actions/hotkey.actions";
import { produceAppState, useAppStore } from "../../store";
import {
  DICTATE_HOTKEY,
  getHotkeyCombosForAction,
} from "../../utils/keyboard.utils";
import { HotkeyBadge } from "./HotkeyBadge";
import { shortcutRetryButtonSx } from "./shortcut-retry.styles";

const openShortcuts = () =>
  produceAppState((draft) => {
    draft.settings.shortcutsDialogOpen = true;
  });

export const DictationInstruction = ({
  use3dKeycaps = true,
}: {
  use3dKeycaps?: boolean;
}) => {
  const hotkeysStatus = useAppStore((state) => state.settings.hotkeysStatus);
  const firstCombo = useAppStore((state) => {
    if (state.settings.hotkeysStatus !== "success") return null;
    const combos = getHotkeyCombosForAction(state, DICTATE_HOTKEY);
    return combos.length > 0 ? combos[0] : null;
  });

  if (hotkeysStatus !== "success") {
    return (
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        sx={{ alignItems: "center", flexWrap: "wrap" }}
      >
        <Typography variant="body2" color="text.secondary" role="status">
          {hotkeysStatus === "error" ? (
            <FormattedMessage defaultMessage="Could not load shortcuts" />
          ) : (
            <FormattedMessage defaultMessage="Loading shortcuts" />
          )}
        </Typography>
        {hotkeysStatus === "error" && (
          <Button
            size="small"
            onClick={() => void loadHotkeys()}
            sx={shortcutRetryButtonSx}
          >
            <FormattedMessage defaultMessage="Try again" />
          </Button>
        )}
      </Stack>
    );
  }

  if (!firstCombo) {
    return null;
  }

  return (
    <Stack
      direction="row"
      spacing={1}
      sx={{
        alignItems: "center",
      }}
    >
      <Typography
        variant="body2"
        component="div"
        sx={{
          color: "text.secondary",
        }}
      >
        <FormattedMessage defaultMessage="Press your hotkey to dictate anywhere" />
      </Typography>
      <HotkeyBadge
        keys={firstCombo}
        appearance={use3dKeycaps ? "3d" : "classic"}
        onClick={openShortcuts}
        sx={{ flexShrink: 0 }}
      />
    </Stack>
  );
};
