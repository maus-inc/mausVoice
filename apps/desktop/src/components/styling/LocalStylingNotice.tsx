import { Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";

/**
 * What still runs while AI post-processing is off.
 *
 * One component serves the page that reports the setting, the dialog that sets
 * it, and the style pages that used to grey their pickers out, so no two of
 * those surfaces can describe the off state differently. It names no styles on
 * purpose: the list was eight names long, it read as a promise of provider
 * quality for the structured styles, and it had to be translated and kept in
 * step with the tone list. The docs name them for anyone who wants the detail.
 */
export const LocalStylingNotice = () => (
  <Stack spacing={0.5} sx={{ maxWidth: "60ch" }}>
    <Typography
      variant="subtitle2"
      component="p"
      sx={{ color: "text.primary" }}
    >
      <FormattedMessage defaultMessage="AI post-processing is off" />
    </Typography>
    <Typography variant="body2" component="p" color="text.secondary">
      <FormattedMessage defaultMessage="Built-in styles still run on this device, with no network call. Custom styles need AI." />
    </Typography>
  </Stack>
);
