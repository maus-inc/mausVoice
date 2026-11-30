import type { PillLoadingIndicator } from "@maus-inc/types";
import { Box } from "@mui/material";
import { useReducedMotion } from "framer-motion";
import { FormattedMessage, useIntl } from "react-intl";
import { LoaderCircle } from "lucide-react";
import circularPreview from "../../assets/pill-loading/circular.webp";
import circularOnlyPreview from "../../assets/pill-loading/circular-only.webp";
import lineOnlyPreview from "../../assets/pill-loading/line-only.webp";
import textOnlyPreview from "../../assets/pill-loading/text-only.webp";
import verbatimPreview from "../../assets/pill-loading/verbatim.webp";
import circularStill from "../../assets/pill-loading/circular-still.png";
import circularOnlyStill from "../../assets/pill-loading/circular-only-still.png";
import lineOnlyStill from "../../assets/pill-loading/line-only-still.png";
import textOnlyStill from "../../assets/pill-loading/text-only-still.png";
import verbatimStill from "../../assets/pill-loading/verbatim-still.png";
import { setPillLoadingIndicator } from "../../actions/user.actions";
import { useAppStore } from "../../store";
import { logOnRejection } from "../../utils/promise.utils";
import { getMyUserPreferences } from "../../utils/user.utils";
import { SegmentedControl } from "../common/SegmentedControl";
import { SettingRow } from "./SettingRow";
import { settingGlyphProps } from "./setting-row-chassis";

/** Looping placeholder and its static poster, per loading indicator style. */
const PILL_LOADING_PREVIEWS: Record<
  PillLoadingIndicator,
  { animated: string; still: string }
> = {
  verbatim: { animated: verbatimPreview, still: verbatimStill },
  circular: { animated: circularPreview, still: circularStill },
  "circular-only": { animated: circularOnlyPreview, still: circularOnlyStill },
  "text-only": { animated: textOnlyPreview, still: textOnlyStill },
  "line-only": { animated: lineOnlyPreview, still: lineOnlyStill },
};

/**
 * The placeholder shown beside each option. Reduced motion gets the static
 * poster, so the option still shows what the style draws without moving.
 */
const PillLoadingPreview = ({ style }: { style: PillLoadingIndicator }) => {
  const reduceMotion = useReducedMotion();
  const preview = PILL_LOADING_PREVIEWS[style];
  return (
    <Box
      component="img"
      src={reduceMotion ? preview.still : preview.animated}
      alt=""
      aria-hidden="true"
      sx={{ display: "block", width: "100%", maxWidth: 104, height: "auto" }}
    />
  );
};

/**
 * Chooses how the native pill draws its loading state. Every style runs on
 * macOS, Windows, and Linux, so the row is shown on every platform. A
 * missing or unknown stored value reads as "verbatim", the existing default.
 */
export const PillLoadingIndicatorSetting = () => {
  const intl = useIntl();
  const style = useAppStore(
    (state) => getMyUserPreferences(state)?.pillLoadingIndicator ?? "verbatim",
  );

  const handleChange = (next: PillLoadingIndicator) => {
    // `setPillLoadingIndicator` shows its own snackbar and rethrows on a save
    // failure, so the rejection is already reported here.
    logOnRejection(
      setPillLoadingIndicator(next),
      "pill loading indicator setting: setPillLoadingIndicator",
    );
  };

  const options: {
    value: PillLoadingIndicator;
    label: string;
  }[] = [
    {
      value: "verbatim",
      label: intl.formatMessage({ defaultMessage: "Verbatim" }),
    },
    {
      value: "circular",
      label: intl.formatMessage({ defaultMessage: "Circular" }),
    },
    {
      value: "circular-only",
      label: intl.formatMessage({ defaultMessage: "Circular only" }),
    },
    {
      value: "text-only",
      label: intl.formatMessage({ defaultMessage: "Text only" }),
    },
    {
      value: "line-only",
      label: intl.formatMessage({ defaultMessage: "Line only" }),
    },
  ];

  return (
    <SettingRow
      settingKey="pill_loading_indicator"
      title={<FormattedMessage defaultMessage="Pill loading indicator" />}
      titleHeadingLevel={3}
      icon={<LoaderCircle {...settingGlyphProps} />}
      description={
        <FormattedMessage defaultMessage="How the pill shows that a transcription is in progress. Verbatim sweeps a line across the pill beside the status text. Circular turns a short arc beside the status text. Circular only shows the arc alone. Text only shows the status text alone. Line only sweeps the line alone." />
      }
      control={
        <SegmentedControl<PillLoadingIndicator>
          value={style}
          onChange={handleChange}
          options={options.map((option) => ({
            ...option,
            preview: <PillLoadingPreview style={option.value} />,
          }))}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Loading indicator",
          })}
        />
      }
    />
  );
};
