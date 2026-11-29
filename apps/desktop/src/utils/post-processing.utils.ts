import type { Tone } from "@maus-inc/types";
import type { AppState } from "../state/app.state";
import { canApplyFastStyle } from "./fast-style.utils";
import {
  getEffectivePostProcessingMode,
  getGenerativePrefs,
} from "./user.utils";

/** Whether the configured LLM post-processing provider can actually be used. */
export const isPostProcessingEnabled = (state: AppState): boolean =>
  getGenerativePrefs(state).mode !== "none";

/**
 * Whether AI post-processing is switched off, so only the local transforms can
 * run.
 *
 * Distinct from `isPostProcessingEnabled`, which also answers no for a mode
 * that is switched on but has no usable provider: that state still shows the
 * provider controls, because the fix is to configure one.
 */
export const isPostProcessingOff = (state: AppState): boolean =>
  getEffectivePostProcessingMode(state) === "none";

/**
 * Whether style selection should be shown. Always true: a style is applied by
 * the deterministic local transform when no LLM provider is configured, and by
 * the LLM when one is, so there is no state in which picking a style is inert.
 */
export const isStyleSelectionAvailable = (_state: AppState): boolean => true;

/**
 * Whether this style's text only exists when a provider writes it.
 *
 * True for a custom or organization style, whose free-form prompt no local
 * transform can honour, and for a deprecated tone that lost its transform.
 * False for the built-in styles `canApplyFastStyle` knows and for the tones
 * that ask for no processing at all, because both produce their promised text
 * without a provider.
 */
export const toneNeedsLlm = (
  tone: Pick<Tone, "id" | "shouldDisablePostProcessing">,
): boolean => !tone.shouldDisablePostProcessing && !canApplyFastStyle(tone.id);

/**
 * The built-in styles whose local transform still runs while AI post-processing
 * is off, in the order the style pickers list them.
 *
 * Read through the same predicate the processing path uses, so a sentence that
 * names these styles cannot promise one the engine would leave untouched. Names
 * come from the store because that is where they are localized.
 *
 * No sort of its own. The picker orders by style group and then by creation
 * time, and every system style is created at zero, so it shows them in store
 * order. Sorting by `sortOrder` reads sensibly and then disagrees with the menu
 * on a real install, which is worse than either order alone.
 */
export const getLocalStyleNames = (toneById: Record<string, Tone>): string[] =>
  Object.values(toneById)
    .filter((tone) => tone.isSystem && canApplyFastStyle(tone.id))
    .map((tone) => tone.name);
