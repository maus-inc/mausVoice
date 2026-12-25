import { Box, Tooltip } from "@mui/material";
import { Flame } from "lucide-react";
import { useRef, useState } from "react";
import { FormattedMessage, useIntl, type IntlShape } from "react-intl";
import type {
  DailyActivityStatus,
  DailyWordActivity,
} from "../../types/home.types";
import type { DictationSpeed } from "../../utils/user.utils";
import { activityHeatmapGeometry } from "../../styles/activity-heatmap";
import { activityHeatmap } from "../../styles/palette";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import type { HomeMetricValues } from "../../state/home.state";
import { RollingNumber } from "../common/RollingNumber";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { HomeMetricCard } from "./HomeMetricCard";

type HomeAnalyticsGridProps = {
  streak: number;
  wordsThisMonth: number;
  wordsTotal: number;
  dictationSpeed: DictationSpeed | null;
  activity: DailyWordActivity[];
  activityStatus: DailyActivityStatus;
  today: Date;
  /** Values currently on screen. Defaults to the live values. */
  fromMetrics?: HomeMetricValues;
  /** Values the odometer settles on. Defaults to the live values. */
  toMetrics?: HomeMetricValues;
};

const metricValues = (
  streak: number,
  wordsThisMonth: number,
  wordsTotal: number,
  dictationSpeed: DictationSpeed | null,
): HomeMetricValues => ({
  streak,
  wordsThisMonth,
  wordsTotal,
  dictationSpeedWpm: dictationSpeed?.wpm ?? null,
  dictationSpeedSampleCount: dictationSpeed?.sampleCount ?? null,
});

const settledSpeed = (metrics: HomeMetricValues): DictationSpeed | null => {
  if (metrics.dictationSpeedWpm === null) return null;
  return {
    wpm: metrics.dictationSpeedWpm,
    sampleCount: metrics.dictationSpeedSampleCount ?? 1,
  };
};

const speedTooltip = (intl: IntlShape, speed: DictationSpeed | null) => {
  if (speed === null) {
    return intl.formatMessage({
      defaultMessage:
        "Dictation speed needs text and a valid recording duration.",
    });
  }
  return intl.formatMessage(
    {
      defaultMessage:
        "Average words per minute across your last {count, plural, one {# dictation} other {# dictations}}. Compared against a median typing speed of 40 WPM.",
    },
    { count: speed.sampleCount },
  );
};

export const HomeAnalyticsGrid = ({
  streak,
  wordsThisMonth,
  wordsTotal,
  dictationSpeed,
  activity,
  activityStatus,
  today,
  fromMetrics,
  toMetrics,
}: HomeAnalyticsGridProps) => {
  const intl = useIntl();
  const speedRef = useRef<HTMLDivElement>(null);
  const [speedHelpOpen, setSpeedHelpOpen] = useState(false);
  const isDark = useIsDarkMode();
  const streakFlame = isDark
    ? activityHeatmap.dark[4]
    : activityHeatmap.light[4];

  const current = metricValues(
    streak,
    wordsThisMonth,
    wordsTotal,
    dictationSpeed,
  );
  const from = fromMetrics ?? current;
  const to = toMetrics ?? current;
  // The speed copy follows the value the card settles on, so a multiplier never
  // describes a number that is still rolling in.
  const displayedSpeed = settledSpeed(to);

  return (
    <Box
      data-testid="home-analytics-grid"
      sx={{
        display: "grid",
        minWidth: 0,
        gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
        // Pair left- and right-aligned metrics in each compact row.
        gridTemplateAreas: '"streak total" "month speed" "activity activity"',
        gap: 1.5,
        alignItems: "stretch",
        "@container home-page (min-width: 560px)": {
          width: "calc(100% - 4px)",
          gridTemplateColumns:
            "minmax(140px, 1fr) minmax(0, 1.82fr) minmax(140px, 1fr)",
          gridTemplateRows: "repeat(2, minmax(76px, auto))",
          rowGap: 1.375,
          gridTemplateAreas: '"streak activity total" "month activity speed"',
        },
      }}
    >
      <Box
        data-home-grid-area="streak"
        sx={{ gridArea: "streak", minWidth: 0 }}
      >
        <HomeMetricCard
          value={
            <RollingNumber
              from={from.streak}
              to={to.streak}
              format={intl.formatNumber}
            />
          }
          label={<FormattedMessage defaultMessage="Day streak" />}
          icon={<Flame size={22} strokeWidth={1.9} color={streakFlame} />}
        />
      </Box>
      <Box data-home-grid-area="month" sx={{ gridArea: "month", minWidth: 0 }}>
        <HomeMetricCard
          value={
            <RollingNumber
              from={from.wordsThisMonth}
              to={to.wordsThisMonth}
              format={intl.formatNumber}
            />
          }
          label={<FormattedMessage defaultMessage="Words this month" />}
        />
      </Box>
      <Box
        data-home-grid-area="total"
        sx={{
          gridArea: "total",
          minWidth: 0,
        }}
      >
        <HomeMetricCard
          value={
            <RollingNumber
              from={from.wordsTotal}
              to={to.wordsTotal}
              format={intl.formatNumber}
            />
          }
          label={<FormattedMessage defaultMessage="Words total" />}
          align="right"
        />
      </Box>
      <Box data-home-grid-area="speed" sx={{ gridArea: "speed", minWidth: 0 }}>
        <Tooltip
          title={speedTooltip(intl, displayedSpeed)}
          arrow
          describeChild
          placement="bottom"
          open={speedHelpOpen}
          onOpen={() => setSpeedHelpOpen(true)}
          onClose={(event) => {
            if (
              event.type === "mouseleave" &&
              document.activeElement === speedRef.current
            )
              return;
            setSpeedHelpOpen(false);
          }}
        >
          <Box
            ref={speedRef}
            role="group"
            aria-label={intl.formatMessage({
              defaultMessage: "Dictation speed",
            })}
            tabIndex={0}
          >
            <HomeMetricCard
              value={
                <FormattedMessage
                  defaultMessage="{wpm} WPM"
                  values={{
                    wpm: (
                      <RollingNumber
                        key="wpm"
                        from={from.dictationSpeedWpm}
                        to={to.dictationSpeedWpm}
                        format={intl.formatNumber}
                      />
                    ),
                  }}
                />
              }
              detail={
                displayedSpeed ? (
                  <FormattedMessage
                    defaultMessage="{multiplier}x faster than typing"
                    values={{
                      multiplier: (displayedSpeed.wpm / 40).toFixed(1),
                    }}
                  />
                ) : (
                  <FormattedMessage defaultMessage="Dictation speed unavailable" />
                )
              }
              align="right"
            />
          </Box>
        </Tooltip>
      </Box>
      <Box
        data-home-grid-area="activity"
        sx={{
          gridArea: "activity",
          minWidth: 0,
          alignSelf: "center",
          justifySelf: "center",
          maxWidth: activityHeatmapGeometry.viewportWidth,
          width: "100%",
          "@container home-page (min-width: 560px)": {
            // The heatmap owns its rail and plot gutters; keep its hitbox in this track.
            justifySelf: "start",
          },
        }}
      >
        <ActivityHeatmap
          activity={activity}
          status={activityStatus}
          today={today}
        />
      </Box>
    </Box>
  );
};
