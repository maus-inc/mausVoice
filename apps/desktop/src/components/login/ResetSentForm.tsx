import { Stack, Typography } from "@mui/material";
import { FormattedMessage } from "react-intl";
import { LoginBackToSignInButton } from "./login-fields";

export const ResetSentForm = () => (
  <Stack spacing={2.5} sx={{ alignItems: "center" }}>
    <Typography
      variant="body2"
      color="text.secondary"
      sx={{ textAlign: "center", maxWidth: 300, lineHeight: 1.5 }}
    >
      <FormattedMessage defaultMessage="An email has been sent to you with a link to reset your password." />
    </Typography>
    <LoginBackToSignInButton />
  </Stack>
);
