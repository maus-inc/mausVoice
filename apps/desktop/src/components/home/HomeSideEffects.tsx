import { useCallback, useEffect, useRef } from "react";
import { resumeAllInterruptedPostProcessEditRetries } from "../../actions/transcriptions.actions";
import { refreshCurrentUser } from "../../actions/user.actions";
import { getDailyActivityRepo } from "../../repos";
import { produceAppState } from "../../store";
import { getActivityDateRange } from "../../utils/activity-grid.utils";
import { subscribeToDailyActivityChanges } from "../../utils/daily-activity.events";
import { subscribeToDesktopResume } from "../../utils/desktop-lifecycle";
import {
  getLocalDataClearGeneration,
  isLocalDataClearRequested,
} from "../../utils/local-data-write-gate";
import { getLogger } from "../../utils/log.utils";
import { refreshVisibleTranscriptions } from "../../utils/visible-transcriptions";

type HomeSideEffectsProps = {
  today: Date;
};

const useRefreshCurrentUser = () => {
  const pendingRef = useRef<{
    promise: Promise<void>;
    clearGeneration: number;
  } | null>(null);

  return useCallback((force = false) => {
    const clearGeneration = getLocalDataClearGeneration();
    if (!force && pendingRef.current?.clearGeneration === clearGeneration) {
      return pendingRef.current.promise;
    }
    const promise = refreshCurrentUser().finally(() => {
      if (pendingRef.current?.promise === promise) {
        pendingRef.current = null;
      }
    });
    pendingRef.current = { promise, clearGeneration };
    return promise;
  }, []);
};

export const HomeSideEffects = ({ today }: HomeSideEffectsProps) => {
  const refresh = useRefreshCurrentUser();
  const mountedRef = useRef(true);
  const activityRequestRef = useRef(0);
  const userAndTranscriptionsPromiseRef = useRef<{
    promise: Promise<void>;
    clearGeneration: number;
  } | null>(null);
  const resumePromiseRef = useRef<{
    promise: Promise<void>;
    rangeKey: string;
    clearGeneration: number;
  } | null>(null);
  const previousRangeKeyRef = useRef<string | null>(null);
  const { startDate, endDate } = getActivityDateRange(today);
  const rangeKey = `${startDate}:${endDate}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      userAndTranscriptionsPromiseRef.current = null;
      resumePromiseRef.current = null;
    };
  }, []);

  const refreshUserAndTranscriptions = useCallback(
    (force = false) => {
      const clearGeneration = getLocalDataClearGeneration();
      if (!mountedRef.current || isLocalDataClearRequested()) {
        return Promise.resolve();
      }
      if (
        !force &&
        userAndTranscriptionsPromiseRef.current?.clearGeneration ===
          clearGeneration
      ) {
        return userAndTranscriptionsPromiseRef.current.promise;
      }
      const isActive = () =>
        mountedRef.current &&
        clearGeneration === getLocalDataClearGeneration() &&
        !isLocalDataClearRequested();

      const promise = Promise.all([
        refresh(force),
        refreshVisibleTranscriptions(isActive),
      ])
        .then(() => undefined)
        .catch((error: unknown) => {
          if (isActive()) {
            getLogger().warning("Failed to refresh home data", error);
          }
        })
        .finally(() => {
          if (userAndTranscriptionsPromiseRef.current?.promise === promise) {
            userAndTranscriptionsPromiseRef.current = null;
          }
        });

      userAndTranscriptionsPromiseRef.current = { promise, clearGeneration };
      return promise;
    },
    [refresh],
  );

  // Empty deps are safe because every read inside uses refs or store-gate
  // getters evaluated at call time.
  const isActivityRequestCurrent = useCallback(
    (requestId: number, clearGeneration: number) =>
      mountedRef.current &&
      activityRequestRef.current === requestId &&
      clearGeneration === getLocalDataClearGeneration() &&
      !isLocalDataClearRequested(),
    [],
  );

  const loadDailyActivity = useCallback(async () => {
    const requestId = ++activityRequestRef.current;
    const clearGeneration = getLocalDataClearGeneration();
    if (!mountedRef.current || isLocalDataClearRequested()) {
      return;
    }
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
      if (!isActivityRequestCurrent(requestId, clearGeneration)) {
        return;
      }
      produceAppState((draft) => {
        draft.home.dailyActivity = activity;
        draft.home.dailyActivityStatus = "success";
      });
    } catch (error) {
      if (!isActivityRequestCurrent(requestId, clearGeneration)) {
        return;
      }
      getLogger().warning(`Failed to load daily activity: ${String(error)}`);
      produceAppState((draft) => {
        draft.home.dailyActivityStatus = "error";
      });
    }
  }, [startDate, endDate, isActivityRequestCurrent]);

  const refreshOnResume = useCallback(() => {
    const clearGeneration = getLocalDataClearGeneration();
    if (!mountedRef.current || isLocalDataClearRequested()) {
      return Promise.resolve();
    }
    const existing = resumePromiseRef.current;
    if (
      existing?.rangeKey === rangeKey &&
      existing.clearGeneration === clearGeneration
    ) {
      return existing.promise;
    }

    const promise = Promise.all([
      refreshUserAndTranscriptions(true),
      loadDailyActivity(),
    ])
      .then(() => undefined)
      .finally(() => {
        if (resumePromiseRef.current?.promise === promise) {
          resumePromiseRef.current = null;
        }
      });

    resumePromiseRef.current = {
      promise,
      rangeKey,
      clearGeneration,
    };
    return promise;
  }, [refreshUserAndTranscriptions, loadDailyActivity, rangeKey]);

  useEffect(() => {
    void refreshUserAndTranscriptions();
    // Same handoff as the History page: a claim written before a restart has no
    // process behind it, so the first surface that loads History delivers it.
    // The scan walks every History page, not just the rows loaded above.
    resumeAllInterruptedPostProcessEditRetries();
  }, [refreshUserAndTranscriptions]);

  useEffect(() => {
    const isRangeRollover =
      previousRangeKeyRef.current !== null &&
      previousRangeKeyRef.current !== rangeKey;
    previousRangeKeyRef.current = rangeKey;

    // Activity refreshes on initial mount, date-range rollover, explicit
    // mutation events, or genuine application resume, never on incidental
    // window focus or short visibility transitions (such as title-bar drags).
    const unsubscribeActivity = subscribeToDailyActivityChanges(() => {
      void loadDailyActivity();
    });
    void loadDailyActivity();
    if (isRangeRollover) {
      // Reuse an in-flight resume refresh instead of forcing a second request
      // whose newer sequence ID could discard the wake fetch.
      const hasInFlightResume = resumePromiseRef.current !== null;
      void refreshUserAndTranscriptions(!hasInFlightResume);
    }

    return () => {
      activityRequestRef.current += 1;
      unsubscribeActivity();
    };
  }, [loadDailyActivity, rangeKey, refreshUserAndTranscriptions]);

  useEffect(() => {
    return subscribeToDesktopResume(() => {
      void refreshOnResume();
    });
  }, [refreshOnResume]);

  return null;
};
