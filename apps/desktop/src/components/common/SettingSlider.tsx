import { Box, Stack, Typography } from "@mui/material";
import { type ReactNode, useEffect, useId, useState } from "react";
import { FormattedMessage } from "react-intl";
import { ElasticSlider } from "./ElasticSlider";

export type SettingSliderProps = {
  title: ReactNode;
  description: ReactNode;
  value: number;
  onCommit: (value: number) => void | Promise<void>;
  min?: number;
  max?: number;
  step?: number;
  /** Formats the readout and the thumb's value bubble from the raw value. */
  formatValue?: (value: number) => string;
  /** Accessible name of the slider. Defaults to the rendered title text. */
  ariaLabel: string;
  disabled?: boolean;
  /** An extra line under the track, for a consequence worth stating. */
  caption?: ReactNode;
};

const percent = (value: number) => `${Math.round(value * 100)}%`;

/**
 * One slider setting: a name, its explanation, the control, and the value.
 *
 * The Audio dialog carried two hand-written copies of this block that had
 * drifted apart. One was indented so its label started 14px right of every
 * other heading in the dialog, and each printed its percentage in a fixed
 * 40px column hung off the far right of the track, which read as a stray
 * number rather than as the slider's own gauge. Naming the parts once makes
 * the label sit on the same edge as the section headings, puts the readout
 * above the track's right end where it belongs to the control, and gives the
 * slider an accessible description that did not exist before.
 */
export const SettingSlider = ({
  title,
  description,
  value,
  onCommit,
  min = 0,
  max = 1,
  step = 0.05,
  formatValue = percent,
  ariaLabel,
  disabled = false,
  caption,
}: SettingSliderProps) => {
  const id = useId();
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  // The readout follows the drag, so it agrees with the bubble and with the
  // persisted value once the commit lands. `onCommit` owns the save; this only
  // mirrors what the person is doing to the control right now.
  const [display, setDisplay] = useState(value);

  useEffect(() => {
    setDisplay(value);
  }, [value]);

  return (
    <Stack spacing={1}>
      <Stack
        direction="row"
        spacing={2}
        sx={{ alignItems: "baseline", justifyContent: "space-between" }}
      >
        <Typography
          id={titleId}
          variant="body2"
          component="h3"
          sx={{ fontWeight: 600 }}
        >
          {title}
        </Typography>
        <Typography
          variant="body2"
          sx={{
            color: "text.secondary",
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
          }}
        >
          {formatValue(display)}
        </Typography>
      </Stack>
      <Typography
        id={descriptionId}
        variant="body2"
        sx={{ color: "text.secondary" }}
      >
        {description}
      </Typography>
      <Box sx={{ pt: 0.5 }}>
        <ElasticSlider
          value={value}
          onCommit={onCommit}
          onChangeDisplay={setDisplay}
          min={min}
          max={max}
          step={step}
          valueLabelFormat={formatValue}
          // The readout beside the title already follows the drag, so the
          // floating bubble would be the same number twice, drawn on top of
          // the sentence explaining the slider. It stays off here and remains
          // available to any caller that has no readout of its own.
          valueLabelDisplay="off"
          disabled={disabled}
          ariaLabel={ariaLabel}
          ariaDescribedBy={descriptionId}
        />
      </Box>
      {caption && (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          {caption}
        </Typography>
      )}
    </Stack>
  );
};

/** The one-line explanation the dim slider carries under its track. */
export const DimSliderCaption = () => (
  <FormattedMessage defaultMessage="At 100% the rest of your audio plays at its normal level." />
);
