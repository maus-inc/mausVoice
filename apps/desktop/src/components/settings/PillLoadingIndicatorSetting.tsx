import type { PillLoadingIndicator } from "@maus-inc/types";
import { FormattedMessage, useIntl } from "react-intl";
import { LoaderCircle } from "lucide-react";
import { setPillLoadingIndicator } from "../../actions/user.actions";
import { useAppStore } from "../../store";
import { logOnRejection } from "../../utils/promise.utils";
import { getMyUserPreferences } from "../../utils/user.utils";
import { SegmentedControl } from "../common/SegmentedControl";
import { SettingRow } from "./SettingRow";
import { settingGlyphProps } from "./setting-row-chassis";

/**
 * Chooses how the native pill draws its loading state. Both presentations run
 * on macOS, Windows, and Linux, so the row is shown on every platform. A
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

  return (
    <SettingRow
      settingKey="pill_loading_indicator"
      title={<FormattedMessage defaultMessage="Pill loading indicator" />}
      titleHeadingLevel={3}
      icon={<LoaderCircle {...settingGlyphProps} />}
      description={
        <FormattedMessage defaultMessage="How the pill shows that a transcription is in progress. Verbatim sweeps a line across the pill. Circular turns a short arc beside the status text." />
      }
      control={
        <SegmentedControl<PillLoadingIndicator>
          value={style}
          onChange={handleChange}
          options={[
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
          ]}
          ariaLabel={intl.formatMessage({
            defaultMessage: "Loading indicator",
          })}
        />
      }
    />
  );
};
