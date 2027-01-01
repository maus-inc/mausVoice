import {
  FoldHorizontal,
  Locate,
  Monitor,
  PanelTop,
  PartyPopper,
  AppWindow,
} from "lucide-react";
import type {
  DictationPillVisibility,
  PillLocateGestureModifier,
  PillResetMonitorStrategy,
} from "@maus-inc/types";
import { FormattedMessage, useIntl } from "react-intl";
import type { ChangeEvent } from "react";
import type { AppState } from "../../../state/app.state";
import { produceAppState, useAppStore } from "../../../store";
import {
  setDictationPillVisibility,
  setMenuBarIconHidden,
  setPillBoundaryDeformation,
  setPillLocateGestureModifier,
  setPillResetMonitorStrategy,
} from "../../../actions/user.actions";
import { logOnRejection } from "../../../utils/promise.utils";
import {
  getEffectivePillVisibility,
  getMyUserPreferences,
} from "../../../utils/user.utils";
import { SegmentedControl } from "../../common/SegmentedControl";
import { PillEdgePicture } from "../PillEdgePicture";
import { PillLocateModifierSetting } from "../PillLocateModifierSetting";
import { PillLoadingIndicatorSetting } from "../PillLoadingIndicatorSetting";
import { PillPlacementSetting } from "../PillPlacementSetting";
import { SettingGroup, SettingRow, SettingToggleRow } from "../SettingRow";
import { useSettingsAvailability } from "../settings-availability";
import { settingGlyphProps } from "../setting-row-chassis";

const PILL_PREFERENCE_DEFAULTS = {
  pillResetMonitorStrategy: "current",
  pillLocateGestureModifier: "none",
  menuBarIconHidden: false,
  pillBoundaryDeformation: true,
} as const;

const selectPillPreferences = (state: AppState) => {
  const preferences = getMyUserPreferences(state);
  const {
    pillResetMonitorStrategy,
    pillLocateGestureModifier,
    menuBarIconHidden,
    pillBoundaryDeformation,
  } = preferences ?? PILL_PREFERENCE_DEFAULTS;
  return [
    getEffectivePillVisibility(preferences?.dictationPillVisibility),
    pillResetMonitorStrategy,
    pillLocateGestureModifier,
    menuBarIconHidden,
    state.local.disablePillRewards,
    pillBoundaryDeformation,
  ] as const;
};

export default function AppearanceSettingsPage() {
  const intl = useIntl();
  const availability = useSettingsAvailability();
  const [
    pillVisibility,
    pillResetMonitorStrategy,
    pillLocateGestureModifier,
    menuBarIconHidden,
    disablePillRewards,
    pillBoundaryDeformation,
  ] = useAppStore(selectPillPreferences);

  const handleVisibilityChange = (value: DictationPillVisibility) => {
    logOnRejection(
      setDictationPillVisibility(value),
      "settings page: setDictationPillVisibility",
    );
  };

  const handleResetStrategyChange = (value: PillResetMonitorStrategy) => {
    logOnRejection(
      setPillResetMonitorStrategy(value),
      "settings page: setPillResetMonitorStrategy",
    );
  };

  const handleToggleMenuBarIcon = (event: ChangeEvent<HTMLInputElement>) => {
    logOnRejection(
      setMenuBarIconHidden(!event.target.checked),
      "settings page: setMenuBarIconHidden",
    );
  };

  const handleTogglePillLocateGesture = (value: PillLocateGestureModifier) => {
    logOnRejection(
      setPillLocateGestureModifier(value),
      "settings page: setPillLocateGestureModifier",
    );
  };

  const handleTogglePillBoundaryDeformation = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    logOnRejection(
      setPillBoundaryDeformation(event.target.checked),
      "settings page: setPillBoundaryDeformation",
    );
  };

  const handleTogglePillRewards = (event: ChangeEvent<HTMLInputElement>) => {
    produceAppState((draft) => {
      draft.local.disablePillRewards = !event.target.checked;
    });
  };

  return (
    <>
      <SettingGroup title={<FormattedMessage defaultMessage="Pill" />}>
        <SettingRow
          settingKey="dictation_pill_visibility"
          title={
            <FormattedMessage defaultMessage="Dictation pill visibility" />
          }
          description={
            // The three labels carry their own meanings; only the middle one
            // is ambiguous, so the helper glosses that and stops.
            <FormattedMessage defaultMessage="While active shows it while dictation runs and while a result is still on screen." />
          }
          icon={<AppWindow {...settingGlyphProps} />}
          control={
            <SegmentedControl<DictationPillVisibility>
              value={pillVisibility}
              onChange={handleVisibilityChange}
              options={[
                {
                  value: "persistent",
                  label: intl.formatMessage({
                    defaultMessage: "Persistent",
                  }),
                },
                {
                  value: "while_active",
                  label: intl.formatMessage({
                    defaultMessage: "While active",
                  }),
                },
                {
                  value: "hidden",
                  label: intl.formatMessage({ defaultMessage: "Hidden" }),
                },
              ]}
              ariaLabel={intl.formatMessage({
                defaultMessage: "Dictation pill visibility",
              })}
            />
          }
        />
        {availability.pill_placement && <PillPlacementSetting />}
        {availability.show_pill_position_with_modifier_double_tap && (
          <SettingRow
            settingKey="show_pill_position_with_modifier_double_tap"
            title={
              <FormattedMessage defaultMessage="Point out the pill with a double-tap" />
            }
            description={
              <FormattedMessage defaultMessage="Double-tap the chosen key to make the pill show where it is." />
            }
            icon={<Locate {...settingGlyphProps} />}
            control={
              <PillLocateModifierSetting
                value={pillLocateGestureModifier}
                onChange={handleTogglePillLocateGesture}
                ariaLabel={intl.formatMessage({
                  // The gesture taps the chosen key twice; it is not held
                  // alongside the tap. The earlier wording, here and in every
                  // translation, said "pressed with the double-tap", which
                  // describes a second key and points at a gesture
                  // `locate-gesture.utils.ts` refuses: a held key makes the
                  // press not a lone tap, so following the label breaks it.
                  defaultMessage: "Key you double-tap",
                })}
              />
            }
          />
        )}
        <SettingRow
          settingKey="reset_pill_position"
          title={<FormattedMessage defaultMessage="Reset pill position" />}
          description={
            <FormattedMessage defaultMessage="Which screen the pill returns to when you reset its position from the tray. This does not move it now." />
          }
          icon={<Monitor {...settingGlyphProps} />}
          control={
            <SegmentedControl<PillResetMonitorStrategy>
              value={pillResetMonitorStrategy}
              onChange={handleResetStrategyChange}
              options={[
                {
                  value: "current",
                  label: intl.formatMessage({
                    defaultMessage: "Current monitor",
                  }),
                },
                {
                  value: "cursor",
                  label: intl.formatMessage({
                    defaultMessage: "Cursor monitor",
                  }),
                },
              ]}
              ariaLabel={intl.formatMessage({
                defaultMessage: "Reset pill position monitor",
              })}
            />
          }
        />
        <PillLoadingIndicatorSetting />
        <SettingToggleRow
          settingKey="pill_boundary_deformation"
          title={<FormattedMessage defaultMessage="Give way at window edges" />}
          description={
            <>
              <FormattedMessage defaultMessage="Turn this off to keep the pill's shape fixed when it meets the edge of a window." />
              <PillEdgePicture />
            </>
          }
          icon={<FoldHorizontal {...settingGlyphProps} />}
          checked={pillBoundaryDeformation}
          onChange={handleTogglePillBoundaryDeformation}
        />
      </SettingGroup>

      <SettingGroup title={<FormattedMessage defaultMessage="Menu bar" />}>
        <SettingToggleRow
          settingKey="show_menu_bar_icon"
          title={<FormattedMessage defaultMessage="Show menu bar icon" />}
          description={
            <FormattedMessage defaultMessage="Keeps the icon in your menu bar. Leave another way to open the app first." />
          }
          icon={<PanelTop {...settingGlyphProps} />}
          checked={!menuBarIconHidden}
          onChange={handleToggleMenuBarIcon}
        />
      </SettingGroup>

      <SettingGroup title={<FormattedMessage defaultMessage="Celebrations" />}>
        <SettingToggleRow
          settingKey="streak_celebrations"
          title={<FormattedMessage defaultMessage="Streak celebrations" />}
          description={
            <FormattedMessage defaultMessage="Flame and firework animations on the pill when you hit a streak milestone." />
          }
          icon={<PartyPopper {...settingGlyphProps} />}
          checked={!disablePillRewards}
          onChange={handleTogglePillRewards}
        />
      </SettingGroup>
    </>
  );
}
