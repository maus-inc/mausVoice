import { Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";

/**
 * What runs while Local mode is selected.
 *
 * The copy names both halves honestly: every built-in and local style runs on
 * this device at any dictation length, and a custom prompt still needs a
 * provider. It names no individual style, because the style list already does.
 */
export const LocalModeNotice = () => (
  <Stack spacing={0.5} sx={{ maxWidth: "60ch" }}>
    <Typography
      variant="subtitle2"
      component="p"
      sx={{ color: "text.primary" }}
    >
      <FormattedMessage defaultMessage="Styling stays on this device" />
    </Typography>
    <Typography variant="body2" component="p" color="text.secondary">
      <FormattedMessage defaultMessage="Built-in styles and local styles process dictations of any length without a network call. Custom prompt styles still need AI post-processing." />
    </Typography>
  </Stack>
);
