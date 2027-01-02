import { Stack } from "@mui/material";
import { FormattedMessage } from "react-intl";
import type { Nullable } from "@maus-inc/types";

import { SettingSection } from "../common/SettingSection";
import {
  MicrophoneSelector,
  type MicrophoneOption,
} from "../microphone/MicrophoneSelector";

/**
 * The device picker and its explanation.
 *
 * Extracted from `MicrophoneDialog`, which was one function with a cyclomatic
 * complexity of 19. The three sections were already separate `<Stack>` blocks
 * with a `<Divider>` between them, so this boundary is the one the markup
 * already drew rather than a new one invented to satisfy a linter.
 */
export const PreferredMicrophoneSection = ({
  selected,
  saving,
  onSelect,
  onDevicesKnown,
}: {
  readonly selected: Nullable<string>;
  readonly saving: boolean;
  readonly onSelect: (next: Nullable<string>) => void;
  readonly onDevicesKnown: (devices: MicrophoneOption[]) => void;
}) => (
  <Stack spacing={1.5}>
    <SettingSection
      title={<FormattedMessage defaultMessage="Preferred microphone" />}
      description={
        <FormattedMessage defaultMessage="Choose which microphone mausVoice should use when recording. Automatic picks the best available device each time." />
      }
      sx={{ pb: 0.5 }}
    />
    <MicrophoneSelector
      value={selected ?? null}
      onChange={onSelect}
      disabled={saving}
      onDevicesKnown={onDevicesKnown}
    />
  </Stack>
);
