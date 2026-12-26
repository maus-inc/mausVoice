import type {
  DailyActivityStatus,
  DailyWordActivity,
} from "../types/home.types";

/** The four Home analytics values, in display order. */
export type HomeMetricValues = {
  streak: number;
  wordsThisMonth: number;
  wordsTotal: number;
  dictationSpeedWpm: number | null;
  dictationSpeedSampleCount: number | null;
};

export type HomeState = {
  dailyActivity: DailyWordActivity[];
  dailyActivityStatus: DailyActivityStatus;
  /**
   * Last values actually presented on Home. Transient on purpose: it survives
   * dashboard route unmounts because the store is global, and stays out of the
   * persisted `local` slice because it is display state, not a preference.
   */
  metricSnapshot: HomeMetricValues | null;
};

export const INITIAL_HOME_STATE: HomeState = {
  dailyActivity: [],
  dailyActivityStatus: "idle",
  metricSnapshot: null,
};
