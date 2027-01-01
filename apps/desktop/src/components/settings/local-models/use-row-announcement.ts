import { useEffect, useRef, useState } from "react";
import type { IntlShape } from "react-intl";
import type { LocalModelPresentation } from "../../../utils/local-model-presentation";
import { announcementLabel, DELETED_ANNOUNCEMENT } from "./model-row-labels";

/**
 * Verification belongs to the transfer that preceded it, and a delete is the
 * same kind of short-lived work, so both speak and neither counts as the row's
 * resting state.
 */
const WORKING_KINDS: ReadonlySet<LocalModelPresentation["kind"]> = new Set([
  "pending",
  "downloading",
  "paused",
  "deleting",
  "verifying",
]);

const isWorking = (kind: LocalModelPresentation["kind"]): boolean =>
  WORKING_KINDS.has(kind);

const spokenWhileWorking = (
  word: string | null,
  bucket: number | null,
  intl: IntlShape,
): string | null =>
  word && bucket != null
    ? `${word} ${intl.formatNumber(bucket / 100, { style: "percent" })}`
    : word;

/**
 * Only a delete that ran for this row can have removed it, because a cancelled
 * download reaches the same resting state without one.
 */
const spokenWhenWorkEnds = (
  workedAsDelete: boolean,
  kind: LocalModelPresentation["kind"],
  word: string | null,
  intl: IntlShape,
): string | null =>
  workedAsDelete && kind === "not-installed"
    ? intl.formatMessage(DELETED_ANNOUNCEMENT)
    : word;

/**
 * What a screen reader hears while a row works and when the work lands.
 *
 * Progress is bucketed to ten percent steps so a tick does not become a stream
 * of interruptions. A row that has not worked stays silent, because the first
 * status read moves every row from Checking to its stored state at once, and
 * ten announcements in one breath is noise rather than information.
 */
export const useRowAnnouncement = (
  presentation: LocalModelPresentation,
  modelName: string,
  intl: IntlShape,
): string | null => {
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const sawWork = useRef(false);
  const workedAsDelete = useRef(false);
  const kind = presentation.kind;
  const percent =
    kind === "downloading" || kind === "paused"
      ? (presentation.progress?.percent ?? null)
      : null;
  const bucket = percent == null ? null : Math.round(percent / 10) * 10;
  const label = announcementLabel(presentation);
  const word = label ? intl.formatMessage(label) : null;

  // Two transfers can report at once, so the row says which model changed. A
  // separator rather than a sentence keeps ten catalogs free of a new string.
  const spoken = (words: string | null): string | null =>
    words ? `${modelName}, ${words}` : null;

  useEffect(() => {
    if (isWorking(kind)) {
      sawWork.current = true;
      workedAsDelete.current = kind === "deleting";
      setAnnouncement(spoken(spokenWhileWorking(word, bucket, intl)));
      return;
    }
    // A delete whose status read failed lands on `unknown`, not on the state
    // that proves the model is gone. The record survives so the word is spoken
    // when the read is retried and the row settles.
    const settlesDelete = workedAsDelete.current && kind === "not-installed";
    if (!sawWork.current && !settlesDelete) {
      return;
    }
    setAnnouncement(
      spoken(spokenWhenWorkEnds(workedAsDelete.current, kind, word, intl)),
    );
    sawWork.current = false;
    if (kind !== "unknown") {
      workedAsDelete.current = false;
    }
  }, [kind, bucket, word, intl, spoken]);

  return announcement;
};
