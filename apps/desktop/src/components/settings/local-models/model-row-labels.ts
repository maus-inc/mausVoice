import { defineMessage, type MessageDescriptor } from "react-intl";
import type { LocalModelPresentation } from "../../../utils/local-model-presentation";
import type { ModelFit } from "../../../utils/model-recommendation.utils";

/**
 * The two comparative columns. The header draws these words once; each row
 * speaks its own value with the same word, so the visible label and the
 * accessible name cannot disagree.
 */
export const SCALE_LABELS = {
  speed: defineMessage({ defaultMessage: "Speed" }),
  accuracy: defineMessage({ defaultMessage: "Accuracy" }),
} as const;

/**
 * The two labels the state table cannot hold, because which one applies depends
 * on whether the runtime itself refused the model.
 */
const RUNTIME_UNAVAILABLE_LABEL = defineMessage({
  defaultMessage: "Won't run",
});
const CHECK_FAILED_LABEL = defineMessage({ defaultMessage: "Check failed" });

/**
 * The one line that stands where the file size stands: the transfer and install
 * state of a row. A row prints either its size or its state, never both, which
 * is what keeps the right column one width in every state.
 *
 * The words live in one table because two readers print them: the column a
 * sighted user reads and the live region a screen reader hears when the state
 * changes.
 *
 * `pending` has no word on purpose, because the pill beside it already says
 * "Starting" until a fraction arrives.
 */
const STATE_LABEL: Partial<
  Record<LocalModelPresentation["kind"], MessageDescriptor>
> = {
  unknown: defineMessage({ defaultMessage: "Checking" }),
  verifying: defineMessage({ defaultMessage: "Verifying" }),
  downloading: defineMessage({ defaultMessage: "Downloading..." }),
  paused: defineMessage({ defaultMessage: "Paused" }),
  deleting: defineMessage({ defaultMessage: "Deleting..." }),
  "download-failed": defineMessage({ defaultMessage: "Failed" }),
  unchecked: defineMessage({ defaultMessage: "Unchecked" }),
  ready: defineMessage({ defaultMessage: "Downloaded" }),
};

/**
 * The word a live region speaks. A pending row prints no label, because the
 * pill beside it already says Starting, but a region has no pill, so it needs
 * the word.
 */
const PENDING_ANNOUNCEMENT = defineMessage({ defaultMessage: "Starting" });

export const stateLabel = (
  presentation: LocalModelPresentation,
): MessageDescriptor | null => {
  if (presentation.kind === "validation-failed") {
    return presentation.runtimeUnavailable
      ? RUNTIME_UNAVAILABLE_LABEL
      : CHECK_FAILED_LABEL;
  }
  return STATE_LABEL[presentation.kind] ?? null;
};

export const announcementLabel = (
  presentation: LocalModelPresentation,
): MessageDescriptor | null =>
  stateLabel(presentation) ??
  (presentation.kind === "pending" ? PENDING_ANNOUNCEMENT : null);

/**
 * The word a live region speaks when a delete lands. A model that is gone has
 * no state label, so without this the row clears its region and says nothing,
 * while every other short-lived job announces how it ended.
 */
export const DELETED_ANNOUNCEMENT = defineMessage({
  defaultMessage: "Deleted",
});

/**
 * The sentence a row prints when this machine is a poor fit for the model. It
 * replaces the catalogue blurb in the same line rather than sitting behind a
 * glyph, because it is the one fact that differs between two people reading the
 * same list.
 */
const FIT_NOTE: Record<"caution" | "discouraged", MessageDescriptor> = {
  caution: defineMessage({
    defaultMessage: "May be slow on this device",
  }),
  discouraged: defineMessage({
    defaultMessage: "Too heavy for this device",
  }),
};

export const fitNote = (fit: ModelFit | null): MessageDescriptor | null => {
  if (fit?.level === "caution" || fit?.level === "discouraged") {
    return FIT_NOTE[fit.level];
  }
  return null;
};

/**
 * The failure a row carries, whether or not the backend recorded a reason. The
 * recovery lives with it, so a model that will not load with no error text
 * still offers the re-download that can replace it.
 */
export const failureDetail = (
  presentation: LocalModelPresentation,
): { message: string | null } | null => {
  if (presentation.kind === "download-failed") {
    return { message: presentation.message };
  }
  if (presentation.kind === "validation-failed") {
    return { message: presentation.message };
  }
  return null;
};
