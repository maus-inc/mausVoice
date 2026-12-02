import { Box, Container, Divider, Stack } from "@mui/material";
import { useMemo } from "react";
import { FormattedMessage } from "react-intl";
import { useAppStore } from "../../store";
import { useLocalToday } from "../../hooks/use-local-today";
import type { HomeMetricValues } from "../../state/home.state";
import {
  getDictationSpeed,
  getEffectiveStreak,
  getMyUser,
  getMyUserFirstName,
} from "../../utils/user.utils";
import { toLocalMonthKey } from "../../utils/date.utils";
import { CollapsingHeaderPage } from "../common/CollapsingHeaderPage";
import { DictationInstruction } from "../common/DictationInstruction";
import { VoquillMigrationBanner } from "../migration/VoquillMigrationBanner";
import { GettingStartedList } from "./GettingStartedList";
import { HomeAnalyticsGrid } from "./HomeAnalyticsGrid";
import { HomeRecentTranscriptions } from "./HomeRecentTranscriptions";
import { HomeSideEffects } from "./HomeSideEffects";
import { useHomeMetricDisplay } from "./useHomeMetricDisplay";

/**
 * The page is one centred column. The body is a 620px frame inside the
 * Container's default gutters, and the caption band is that same frame in
 * those same gutters, so the greeting stays over the left edge of the cards
 * it sits above at every width, expanded or collapsed. The banner, the
 * getting-started list and the recent transcriptions step a further inset in.
 */
const homeColumn = {
  maxWidth: 620,
  // The body Container's default gutters, `theme.spacing(3)`.
  gutter: 24,
  inset: 3.5,
} as const;
const homeTitleSx = { fontWeight: 500 };
const homeBandContainerProps = {
  maxWidth: false,
  disableGutters: true,
  sx: {
    maxWidth: homeColumn.maxWidth + homeColumn.gutter * 2,
    px: `${homeColumn.gutter}px`,
  },
} as const;

export default function HomePage() {
  const user = useAppStore(getMyUser);
  const userFirstName = useAppStore(getMyUserFirstName);
  const streak = useAppStore(getEffectiveStreak);
  const dictationSpeed = useAppStore(getDictationSpeed);
  const activity = useAppStore((state) => state.home.dailyActivity);
  const activityStatus = useAppStore((state) => state.home.dailyActivityStatus);
  const today = useLocalToday();

  const month = toLocalMonthKey(today);
  const wordsThisMonth =
    user?.wordsThisMonthMonth === month ? (user.wordsThisMonth ?? 0) : 0;
  const wordsTotal = user?.wordsTotal ?? 0;

  const currentMetrics = useMemo<HomeMetricValues>(
    () => ({
      streak,
      wordsThisMonth,
      wordsTotal,
      dictationSpeedWpm: dictationSpeed?.wpm ?? null,
      dictationSpeedSampleCount: dictationSpeed?.sampleCount ?? null,
    }),
    [streak, wordsThisMonth, wordsTotal, dictationSpeed],
  );
  const { from, to } = useHomeMetricDisplay(currentMetrics, user !== null);

  return (
    <>
      <HomeSideEffects today={today} />
      <CollapsingHeaderPage
        title={
          <FormattedMessage
            defaultMessage="Welcome back, {name}"
            values={{
              name: (
                <span
                  key="user-name"
                  style={{
                    fontFamily: "var(--font-display)",
                    fontSize: "0.92em",
                  }}
                >
                  {userFirstName}
                </span>
              ),
            }}
          />
        }
        subtitle={<DictationInstruction use3dKeycaps />}
        titleSx={homeTitleSx}
        headerContainerProps={homeBandContainerProps}
      >
        <Container maxWidth="xl" sx={{ pt: 1.5, pb: 8 }}>
          <Box
            data-testid="home-page-frame"
            sx={{
              width: "100%",
              maxWidth: homeColumn.maxWidth,
              minWidth: 0,
              mx: "auto",
              containerName: "home-page",
              containerType: "inline-size",
            }}
          >
            <Stack sx={{ minWidth: 0 }}>
              <Box
                sx={{
                  px: homeColumn.inset,
                  mb: 3,
                  "&:empty": { display: "none" },
                }}
              >
                <VoquillMigrationBanner />
              </Box>

              <HomeAnalyticsGrid
                streak={streak}
                wordsThisMonth={wordsThisMonth}
                wordsTotal={wordsTotal}
                dictationSpeed={dictationSpeed}
                activity={activity}
                activityStatus={activityStatus}
                today={today}
                fromMetrics={from}
                toMetrics={to}
              />

              <Box sx={{ mt: 4 }}>
                <Box
                  sx={{
                    "&:empty": { display: "none" },
                    mb: 3.5,
                  }}
                >
                  <GettingStartedList />
                </Box>
                <Box sx={{ px: homeColumn.inset }}>
                  <Divider data-testid="home-section-divider" sx={{ mb: 3 }} />
                  <HomeRecentTranscriptions />
                </Box>
              </Box>
            </Stack>
          </Box>
        </Container>
      </CollapsingHeaderPage>
    </>
  );
}
