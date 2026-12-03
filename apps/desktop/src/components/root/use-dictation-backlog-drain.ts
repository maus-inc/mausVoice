import { useEffect, type RefObject } from "react";
import type { BaseStrategy } from "../../strategies/base.strategy";
import { DictationStrategy } from "../../strategies/dictation.strategy";
import { getLogger } from "../../utils/log.utils";

/** How often an active session looks for a target to drain its backlog into. */
const BACKLOG_DRAIN_POLL_MS = 1_000;

const asDictationStrategy = (
  strategy: BaseStrategy | null,
): DictationStrategy | null =>
  strategy instanceof DictationStrategy ? strategy : null;

/**
 * Dictation backlog drain poll: while a session is active and there is a
 * non-empty backlog, periodically probe whether the user has focused an
 * editable target.  When they have, drain the full backlog once.
 *
 * This covers the case where the user clicks an input while not speaking
 * (no interim segment fires to trigger the drain).  The strategy belongs to the
 * recording that produced the backlog, so a finished take keeps draining
 * through its own reference until the next take replaces it.
 */
export const useDictationBacklogDrain = (
  strategyRef: RefObject<BaseStrategy | null>,
  enabled: boolean,
): void => {
  useEffect(() => {
    if (!enabled) return;
    const interval = setInterval(() => {
      const strategy = asDictationStrategy(strategyRef.current);
      if (!strategy) return;
      if (!strategy.hasPendingBacklog()) return;
      strategy.checkAndDrainBacklog().catch((error: unknown) => {
        getLogger().warning(`Backlog drain poll failed: ${error}`);
      });
    }, BACKLOG_DRAIN_POLL_MS);
    return () => clearInterval(interval);
  }, [enabled, strategyRef]);
};
