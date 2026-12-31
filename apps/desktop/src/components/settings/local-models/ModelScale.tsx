import { Box, Stack, Tooltip, Typography } from "@mui/material";
import { useIntl } from "react-intl";
import type { ModelScaleStep } from "./model-catalogue";

/** The number of steps a scale draws, and therefore its maximum value. */
const SCALE_STEPS = 6;

/** One step, and the gap between steps, exactly as the board draws them. */
const STEP_WIDTH = 4.5;
const STEP_GAP = 1.8;
const STEP_HEIGHT = 10;
export const SCALE_BAR_WIDTH =
  SCALE_STEPS * STEP_WIDTH + (SCALE_STEPS - 1) * STEP_GAP;

/** The label sits this far from its own bar, right-aligned against it. */
export const SCALE_LABEL_GAP = 8;

export type ModelScaleProps = {
  /** Already-translated label, for example "Speed". */
  label: string;
  value: ModelScaleStep;
  /**
   * Width of the label slot, measured from the board: 34 for "Speed", 58 for
   * "Accuracy". Fixing it keeps the bars at one x down the whole catalogue
   * even when a translation is longer than the English word.
   */
  labelWidth: number;
  /** Spoken explanation of the scale, shared by both columns of a row. */
  description: string;
};

/**
 * One comparative column of a catalogue row: a label beside a six-step bar, on
 * the baseline of the model name it ranks.
 *
 * The bar is a ranking, not a measurement. The app ships no benchmark table for
 * these models, so the value comes from the ordering each model's own
 * description states, and the tooltip says so. Filled steps use the scheme's
 * ink and empty steps its hairline, so the reading never depends on hue.
 */
export const ModelScale = ({
  label,
  value,
  labelWidth,
  description,
}: ModelScaleProps) => {
  const intl = useIntl();

  return (
    <Tooltip title={description} placement="top">
      <Stack
        direction="row"
        spacing={`${SCALE_LABEL_GAP}px`}
        sx={{
          width: labelWidth + SCALE_LABEL_GAP + SCALE_BAR_WIDTH,
          flexShrink: 0,
          cursor: "help",
        }}
        role="img"
        aria-label={intl.formatMessage(
          { defaultMessage: "{label}: {value} of {max}. {description}" },
          { label, value, max: SCALE_STEPS, description },
        )}
      >
        <Typography
          variant="caption"
          sx={{
            width: labelWidth,
            flexShrink: 0,
            color: "text.secondary",
            lineHeight: "12px",
            textAlign: "right",
            // A translation longer than the English slot wraps inside it, so
            // it never runs into the steps beside it.
            overflowWrap: "anywhere",
          }}
        >
          {label}
        </Typography>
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
