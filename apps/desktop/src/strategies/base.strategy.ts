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
  adoptDeliveryBarrier(_delivery: Promise<void>): void {}
}
