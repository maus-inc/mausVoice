import { useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { HomeMetricValues } from "../../state/home.state";
import { produceAppState, useAppStore } from "../../store";
import { odometer } from "../../styles/motion";

const sameMetrics = (a: HomeMetricValues, b: HomeMetricValues) =>
  a.streak === b.streak &&
  a.wordsThisMonth === b.wordsThisMonth &&
  a.wordsTotal === b.wordsTotal &&
  a.dictationSpeedWpm === b.dictationSpeedWpm &&
  a.dictationSpeedSampleCount === b.dictationSpeedSampleCount;

const digitCount = (value: number | null) =>
  value === null ? 0 : String(Math.trunc(Math.abs(value))).length;

const rollDurationMs = (values: HomeMetricValues) => {
  const digits = Math.max(
    digitCount(values.streak),
    digitCount(values.wordsThisMonth),
    digitCount(values.wordsTotal),
    digitCount(values.dictationSpeedWpm),
  );
  return (
    Math.ceil(
      (odometer.rollSeconds +
        odometer.staggerSeconds * Math.max(0, digits - 1)) *
        1000,
    ) + odometer.commitBufferMs
  );
};

export type HomeMetricDisplay = {
  /** Values to keep on screen until the change settles. */
  from: HomeMetricValues;
  /** Values to settle on. Equals `from` while nothing is pending. */
  to: HomeMetricValues;
};

/**
 * Keeps the last Home values on screen, waits for a change to settle, then
 * hands the grid a from/to pair to roll. The snapshot lives in the store so it
 * survives the route unmount that `DashboardPage` performs between sections.
 */
export const useHomeMetricDisplay = (
  current: HomeMetricValues,
  ready: boolean,
): HomeMetricDisplay => {
  const snapshot = useAppStore((state) => state.home.metricSnapshot);
  const [target, setTarget] = useState<HomeMetricValues | null>(null);
  const reduceMotion = useReducedMotion();

  const currentRef = useRef(current);
  const snapshotRef = useRef(snapshot);

  useEffect(() => {
    currentRef.current = current;
    snapshotRef.current = snapshot;
  }, [current, snapshot]);

  const signature = [
    current.streak,
    current.wordsThisMonth,
    current.wordsTotal,
    current.dictationSpeedWpm ?? "none",
    current.dictationSpeedSampleCount ?? "none",
  ].join("|");

  useEffect(() => {
    if (!ready || snapshot !== null) return;
    produceAppState((draft) => {
      draft.home.metricSnapshot = currentRef.current;
    });
  }, [ready, snapshot]);

  useEffect(() => {
    if (!ready || snapshot === null || target !== null) return;
    if (sameMetrics(snapshot, currentRef.current)) return;

    if (reduceMotion) {
      setTarget(currentRef.current);
      return;
    }

    const timer = window.setTimeout(() => {
      const latest = currentRef.current;
      const shown = snapshotRef.current ?? latest;
      if (sameMetrics(shown, latest)) return;
      setTarget(latest);
    }, odometer.settleMs);

    return () => window.clearTimeout(timer);
  }, [ready, snapshot, target, signature, reduceMotion]);

  useEffect(() => {
    if (target === null) return;
    const timer = window.setTimeout(
      () => {
        produceAppState((draft) => {
          draft.home.metricSnapshot = target;
        });
        setTarget(null);
      },
      reduceMotion ? 0 : rollDurationMs(target),
    );
    return () => window.clearTimeout(timer);
  }, [target, reduceMotion]);

  return {
    from: snapshot ?? current,
    to: target ?? snapshot ?? current,
  };
};
