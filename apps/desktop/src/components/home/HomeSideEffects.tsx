import { useCallback, useEffect, useRef } from "react";
import { resumeAllInterruptedPostProcessEditRetries } from "../../actions/transcriptions.actions";
import { refreshCurrentUser } from "../../actions/user.actions";
import { refreshVisibleTranscriptions } from "../../utils/visible-transcriptions";
import { getDailyActivityRepo } from "../../repos";
import { produceAppState } from "../../store";
import { getActivityDateRange } from "../../utils/activity-grid.utils";
import { getLogger } from "../../utils/log.utils";
import { subscribeToDailyActivityChanges } from "../../utils/daily-activity.events";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
} from "../../utils/local-data-write-gate";

type HomeSideEffectsProps = {
  today: Date;
};

const useRefreshCurrentUser = () => {
  const pendingRef = useRef(false);

  return useCallback(async () => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    try {
      await refreshCurrentUser();
    } finally {
      pendingRef.current = false;
    }
  }, []);
};

export const HomeSideEffects = ({ today }: HomeSideEffectsProps) => {
  const refresh = useRefreshCurrentUser();
  const activityRequestRef = useRef(0);
  const { startDate, endDate } = getActivityDateRange(today);

  const loadDailyActivity = useCallback(async () => {
    const requestId = ++activityRequestRef.current;
    const clearGeneration = getLocalDataClearGeneration();
    produceAppState((draft) => {
      if (draft.home.dailyActivityStatus !== "success") {
        draft.home.dailyActivityStatus = "loading";
      }
    });
    try {
      const activity = await getDailyActivityRepo().listDailyActivity(
        startDate,
        endDate,
      );
      if (
        activityRequestRef.current !== requestId ||
        clearGeneration !== getLocalDataClearGeneration() ||
        isLocalDataClearRequested()
      ) {
        return;
      }
      produceAppState((draft) => {
        draft.home.dailyActivity = activity;
        draft.home.dailyActivityStatus = "success";
      });
    } catch (error) {
      if (
        activityRequestRef.current !== requestId ||
        clearGeneration !== getLocalDataClearGeneration() ||
        isLocalDataClearRequested()
      ) {
        return;
      }
      getLogger().warning(`Failed to load daily activity: ${error}`);
      produceAppState((draft) => {
        if (draft.home.dailyActivityStatus !== "success") {
          draft.home.dailyActivityStatus = "error";
        }
      });
    }
  }, [startDate, endDate]);

  useEffect(() => {
    let current = true;
    void Promise.all([
      refresh(),
      refreshVisibleTranscriptions(() => current),
    ]).catch((error: unknown) => {
      getLogger().warning("Failed to refresh home data", error);
    });
    // Same handoff as the History page: a claim written before a restart has no
    // process behind it, so the first surface that loads History delivers it.
    // The scan walks every History page, not just the rows loaded above.
    resumeAllInterruptedPostProcessEditRetries();
    return () => {
      current = false;
    };
  }, [refresh]);

  useEffect(() => {
    // Activity refreshes only on initial mount, date-range changes, or explicit
    // mutation events, never on incidental window focus/visibility transitions
    // (such as title-bar drags or focus switching).
    const unsubscribeActivity = subscribeToDailyActivityChanges(() => {
      void loadDailyActivity();
    });
    void loadDailyActivity();

    return () => {
      activityRequestRef.current += 1;
      unsubscribeActivity();
    };
  }, [loadDailyActivity]);

  return null;
};
