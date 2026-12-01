import { Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";

/**
 * What Local mode promises, in the words the user needs before they trust it
 * with a transcript.
 *
 * One component serves the page that reports the mode and the dialog that sets
 * it, so the two cannot describe the local engine differently. It states the
 * one thing Local mode cannot do, because a promise that hides its limit is the
 * promise a user stops believing.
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
      <FormattedMessage defaultMessage="Every local style runs here at any dictation length, with no network call. A custom prompt style cannot run here, so the transcript is left unchanged and a notice says why." />
    </Typography>
  </Stack>
);
