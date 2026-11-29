import { Stack, Typography } from "@mui/material";
import { useMemo } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { useAppStore } from "../../store";
import { getLocalStyleNames } from "../../utils/post-processing.utils";

/**
 * What still runs while AI post-processing is off.
 *
 * One component serves the page that reports the setting, the dialog that sets
 * it, and the style picker that labels its options, so no two of those surfaces
 * can describe the off state differently. The styles it names come from the same
 * predicate the processing path uses, so the sentence cannot promise a style
 * the engine would leave untouched.
 */
export const LocalStylingNotice = () => {
  const intl = useIntl();
  const toneById = useAppStore((state) => state.toneById);
  const styles = useMemo(() => {
    const names = getLocalStyleNames(toneById);
    if (names.length === 0) {
      return null;
    }
    return new Intl.ListFormat(intl.locale, {
      style: "long",
      type: "conjunction",
    }).format(names);
  }, [intl.locale, toneById]);

  return (
    <Stack spacing={0.5} sx={{ maxWidth: "60ch" }}>
      <Typography
        variant="subtitle2"
        component="p"
        sx={{ color: "text.primary" }}
      >
        <FormattedMessage defaultMessage="AI post-processing is off" />
      </Typography>
      <Typography variant="body2" component="p" color="text.secondary">
        {styles ? (
          <FormattedMessage
            defaultMessage="Built-in writing styles still apply on this device, with no network call: {styles}"
            values={{ styles }}
          />
        ) : (
          // Only before the tone list has loaded. Worded differently from the
          // list variant on purpose: message ids are the start of the text, so
          // two sentences that agree in their first 64 characters collide.
          <FormattedMessage defaultMessage="Built-in writing styles still apply, with no network call." />
        )}
      </Typography>
      <Typography variant="body2" component="p" color="text.secondary">
        <FormattedMessage defaultMessage="Custom styles need AI post-processing." />
      </Typography>
    </Stack>
  );
};
