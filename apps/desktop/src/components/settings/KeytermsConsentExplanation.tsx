import { Box } from "@mui/material";
import { FormattedMessage, useIntl } from "react-intl";
import { FOCUS_OUTLINE_WIDTH } from "../../styles/a11y";

/** A keyboard scroll target for the surcharge disclosure in short windows. */
export const KeytermsConsentExplanation = () => {
  const intl = useIntl();
  return (
    <Box
      component="span"
      role="region"
      aria-label={intl.formatMessage({
        defaultMessage: "Enable ElevenLabs keyterms?",
      })}
      tabIndex={0}
      sx={{
        display: "block",
        padding: 0.5,
        "&:focus-visible": {
          outline: `${FOCUS_OUTLINE_WIDTH} solid`,
          outlineColor: "text.primary",
          outlineOffset: "-2px",
        },
      }}
    >
      <FormattedMessage defaultMessage="Sending your dictionary as ElevenLabs keyterms adds a 20% surcharge to every ElevenLabs transcription. Only your non-empty dictionary is sent, and you can turn this off at any time." />
    </Box>
  );
};
