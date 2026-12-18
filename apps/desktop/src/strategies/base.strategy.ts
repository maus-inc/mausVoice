import type { Nullable } from "@maus-inc/types";
import type { OverlayPhase } from "../types/overlay.types";
import type {
  HandleTranscriptParams,
  HandleTranscriptResult,
  StrategyValidationError,
} from "../types/strategy.types";

export abstract class BaseStrategy {
  constructor() {}

  abstract validateAvailability(): Nullable<StrategyValidationError>;
  abstract onBeforeStart(): Promise<void>;
  abstract setPhase(phase: OverlayPhase): Promise<void>;
  abstract handleTranscript(
    params: HandleTranscriptParams,
  ): Promise<HandleTranscriptResult>;
  abstract shouldStoreTranscript(): boolean;

  abstract cleanup(): Promise<void>;

  handleInterimSegment(_segment: string): void {}

  /**
   * Wait for an earlier utterance's delivery before inserting anything.
   *
   * A strategy that streams interim text needs it: a take can start while the
   * previous transcript is still in flight. A strategy that only answers on the
   * pill has nothing to order and keeps the default.
   */
  adoptDeliveryBarrier(_delivery: Promise<void>): void {
    // Nothing to order: this strategy does not stream interim text.
  }

  /**
   * Give the strategy a live cancellation check.
   *
   * A take can be cancelled while it is still finalizing: the audio is
   * captured, the pill is idle, and the user has already moved on. The check is
   * read at the last moment before text is inserted or a History row is
   * written, because that is when cancelling has to win.
   */
  setCancellationCheck(_isCancelled: () => boolean): void {
    // Nothing to refuse: this strategy never inserts text of its own.
  }

  /**
   * Mark this strategy's take as detached from the pill.
   *
   * A detached take may draw progress labels only on a pill no recording owns;
   * a serial one still owns the pill it is drawing on.
   */
  markDetached(): void {
    // Nothing to relabel: this strategy does not draw on the pill.
  }
}
