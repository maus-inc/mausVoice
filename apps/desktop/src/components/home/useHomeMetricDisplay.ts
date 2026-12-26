import { useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import type { HomeMetricValues } from "../../state/home.state";
import { produceAppState, useAppStore } from "../../store";
import { odometer, odometerWheelSeconds } from "../../styles/motion";

const sameMetrics = (a: HomeMetricValues, b: HomeMetricValues) =>
  a.streak === b.streak &&
  a.wordsThisMonth === b.wordsThisMonth &&
  a.wordsTotal === b.wordsTotal &&
  a.dictationSpeedWpm === b.dictationSpeedWpm &&
  a.dictationSpeedSampleCount === b.dictationSpeedSampleCount;

const digitPlaces = (
  from: number | null,
  to: number | null,
): { steps: number; changed: number } => {
  if (from === null || to === null) return { steps: 1, changed: 1 };
  const before = String(Math.trunc(Math.abs(from)));
  const after = String(Math.trunc(Math.abs(to)));
  const places = Math.max(before.length, after.length);
  const up = to > from;
  let steps = 1;
  let changed = 0;
  for (let index = 0; index < places; index += 1) {
    const oldDigit = Number(before[before.length - 1 - index] ?? 0);
    const newDigit = Number(after[after.length - 1 - index] ?? 0);
    if (oldDigit === newDigit) continue;
    changed += 1;
    steps = Math.max(
      steps,
      up ? (newDigit - oldDigit + 10) % 10 : (oldDigit - newDigit + 10) % 10,
    );
  }
  return { steps, changed };
};

const rollDurationMs = (
  from: HomeMetricValues,
  to: HomeMetricValues,
): number => {
  const pairs: [number | null, number | null][] = [
    [from.streak, to.streak],
    [from.wordsThisMonth, to.wordsThisMonth],
    [from.wordsTotal, to.wordsTotal],
    [from.dictationSpeedWpm, to.dictationSpeedWpm],
  ];
  const places = pairs.map(([before, after]) => digitPlaces(before, after));
  const wheel = Math.max(
    ...places.map((place) => odometerWheelSeconds(place.steps)),
  );
  const changed = Math.max(...places.map((place) => place.changed));
  return (
    Math.ceil(
      (wheel + odometer.staggerSeconds * Math.max(0, changed - 1)) * 1000,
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
    const from = snapshotRef.current ?? target;
    const timer = window.setTimeout(
      () => {
        produceAppState((draft) => {
          draft.home.metricSnapshot = target;
        });
        setTarget(null);
      },
      reduceMotion ? 0 : rollDurationMs(from, target),
    );
    return () => window.clearTimeout(timer);
  }, [target, reduceMotion]);

  return {
    from: snapshot ?? current,
    to: target ?? snapshot ?? current,
  };
};
