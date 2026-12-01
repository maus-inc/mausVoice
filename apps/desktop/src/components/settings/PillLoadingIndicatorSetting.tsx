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
import { SettingRow } from "./SettingRow";
import { SettingSelect, type SettingSelectOption } from "./SettingRowControls";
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
      // The artwork is 240 by 64. A fixed box reserves its height before the
      // animated file decodes, so the menu is measured at its final size.
      sx={{
        display: "block",
        flexShrink: 0,
        width: 104,
        height: 28,
        objectFit: "contain",
      }}
    />
  );
};

/** Fits the 104px preview, its gap, and the longest label with its padding. */
const MENU_MIN_WIDTH = 296;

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

  const labels: Record<PillLoadingIndicator, string> = {
    verbatim: intl.formatMessage({ defaultMessage: "Verbatim" }),
    circular: intl.formatMessage({ defaultMessage: "Circular" }),
    "circular-only": intl.formatMessage({ defaultMessage: "Circular only" }),
    "text-only": intl.formatMessage({ defaultMessage: "Text only" }),
    "line-only": intl.formatMessage({ defaultMessage: "Moving line" }),
  };

  const options: SettingSelectOption<PillLoadingIndicator>[] = (
    Object.keys(labels) as PillLoadingIndicator[]
  ).map((value) => ({
    value,
    label: labels[value],
    ariaLabel: labels[value],
    testId: value,
    node: (
      <Box
        component="span"
        sx={{ display: "inline-flex", alignItems: "center", gap: 1.5 }}
      >
        <PillLoadingPreview style={value} />
        <Box component="span">{labels[value]}</Box>
      </Box>
    ),
  }));

  return (
    <SettingRow
      settingKey="pill_loading_indicator"
      title={<FormattedMessage defaultMessage="Pill loading indicator" />}
      titleHeadingLevel={3}
      icon={<LoaderCircle {...settingGlyphProps} />}
      description={
        <FormattedMessage defaultMessage="How the pill shows that a transcription is in progress. Verbatim sweeps a line across the pill behind the status text. Circular turns a short arc beside the status text. Circular only shows the arc alone. Text only shows the status text alone. Moving line sweeps the line alone." />
      }
      control={
        <SettingSelect<PillLoadingIndicator>
          value={style}
          options={options}
          onChange={handleChange}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Loading indicator",
          })}
          displayEmpty
          minWidth={{ xs: 168, sm: 192 }}
          // The widest preview row is the preview, a gap and "Moving line".
          menuMinWidth={MENU_MIN_WIDTH}
          testId="pill_loading_indicator"
          renderValue={(selected) => (
            <Box component="span">{labels[selected]}</Box>
          )}
        />
      }
    />
  );
};
