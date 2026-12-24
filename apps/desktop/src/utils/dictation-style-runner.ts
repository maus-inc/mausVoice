/**
 * The style steps a dictation take runs at its own edges.
 *
 * `DictationSideEffects` seeds a take's start snapshot after the focused app's
 * remembered style has loaded, and snapshots the live selection again when the
 * take stops. Both read the same live selection the pill names, and the stop
 * snapshot is the one the transcript finalizes with.
 *
 * They live here so the ordering the lifecycle test replays is the ordering the
 * component runs, not a copy of it. The load and the abort checks between the
 * two steps stay in the component, because only it knows which take is current.
 */

import { getAppState } from "../store";
import type { UtteranceToneSnapshotStore } from "./dictation-style.utils";
import { snapshotLiveManualTone } from "./tone.utils";

/** Seed the take's start snapshot from the live selection. */
export const seedDictationStyleAtStart = (
  store: Pick<UtteranceToneSnapshotStore, "seed">,
): void => {
  store.seed(snapshotLiveManualTone(getAppState()));
};

/** Snapshot the live selection at stop, the style the take finalizes with. */
export const captureDictationStyleAtStop = (
  store: Pick<UtteranceToneSnapshotStore, "snapshotAtStop">,
): void => {
  store.snapshotAtStop(snapshotLiveManualTone(getAppState()));
};
