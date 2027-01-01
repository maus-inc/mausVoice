import { Box, Stack, Tooltip } from "@mui/material";
import { useIntl } from "react-intl";
import type { ModelScaleStep } from "./model-catalogue";
import { SCALE_COLUMN_WIDTH } from "./model-row-styles";

/** The number of steps a scale draws, and therefore its maximum value. */
const SCALE_STEPS = 6;

/** One step, and the gap between steps, exactly as the board draws them. */
const STEP_WIDTH = 4.5;
const STEP_GAP = 1.8;
const STEP_HEIGHT = 10;

export type ModelScaleProps = {
  /** Already-translated label, spoken with the value and drawn by the header. */
  label: string;
  value: ModelScaleStep;
  /** Spoken explanation of the scale, shared by both columns of a row. */
  description: string;
};

/**
 * One comparative column of a catalogue row: a six-step bar, on the baseline of
 * the model name it ranks, under the column label the catalogue header draws.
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
        direction="row"
        sx={{
          width: SCALE_COLUMN_WIDTH,
          justifyContent: "center",
          flexShrink: 0,
          cursor: "help",
        }}
        role="img"
        aria-label={intl.formatMessage(
          { defaultMessage: "{label}: {value} of {max}. {description}" },
          { label, value, max: SCALE_STEPS, description },
        )}
      >
        <Stack
          direction="row"
          spacing={`${STEP_GAP}px`}
          aria-hidden="true"
          sx={{ alignItems: "center", height: STEP_HEIGHT }}
        >
          {Array.from({ length: SCALE_STEPS }, (_, index) => (
            <Box
              key={index}
              sx={{
                width: STEP_WIDTH,
                height: STEP_HEIGHT,
                borderRadius: 0.5,
                bgcolor: index < value ? "text.primary" : "divider",
              }}
            />
          ))}
        </Stack>
      </Stack>
    </Tooltip>
  );
};
