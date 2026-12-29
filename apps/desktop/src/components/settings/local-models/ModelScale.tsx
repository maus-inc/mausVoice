import { Box, Stack, Tooltip, Typography } from "@mui/material";
import { useIntl } from "react-intl";
import type { ModelScaleStep } from "./model-catalogue";

/** The number of steps a scale draws, and therefore its maximum value. */
const SCALE_STEPS = 6;

/** Fixed so the two columns line up down the whole catalogue. */
const SCALE_WIDTH = 56;

export type ModelScaleProps = {
  /** Already-translated label, for example "Speed". */
  label: string;
  value: ModelScaleStep;
  /** Spoken explanation of the scale, shared by both columns of a row. */
  description: string;
};

/**
 * One comparative column of a catalogue row: a label over a six-step bar.
 *
 * The bar is a ranking, not a measurement. The app ships no benchmark table for
 * these models, so the value comes from the ordering each model's own
 * description states, and the tooltip says so. Filled steps use the scheme's
 * ink and empty steps its hairline, so the reading never depends on hue.
 */
export const ModelScale = ({ label, value, description }: ModelScaleProps) => {
  const intl = useIntl();

  return (
    <Tooltip title={description} placement="top">
      <Stack
        spacing={0.5}
        sx={{ width: SCALE_WIDTH, flexShrink: 0, cursor: "help" }}
        role="img"
        aria-label={intl.formatMessage(
          { defaultMessage: "{label}: {value} of {max}. {description}" },
          { label, value, max: SCALE_STEPS, description },
        )}
      >
        <Typography
          variant="caption"
          sx={{
            color: "text.secondary",
            whiteSpace: "nowrap",
            lineHeight: 1,
          }}
        >
          {label}
        </Typography>
        <Stack
          direction="row"
          spacing="2px"
          aria-hidden="true"
          sx={{ alignItems: "flex-end", height: 10 }}
        >
          {Array.from({ length: SCALE_STEPS }, (_, index) => (
            <Box
              key={index}
              sx={{
                width: 5,
                height: index < value ? 10 : 6,
                borderRadius: 1,
                bgcolor: index < value ? "text.primary" : "divider",
                opacity: index < value ? 0.85 : 1,
              }}
            />
          ))}
        </Stack>
      </Stack>
    </Tooltip>
  );
};
