import { useEffect, useRef, useState } from "react";
import type { IntlShape } from "react-intl";
import type { LocalModelPresentation } from "../../../utils/local-model-presentation";
import { announcementLabel } from "./model-row-labels";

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
  intl: IntlShape,
): string | null => {
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const sawWork = useRef(false);
  const kind = presentation.kind;
  const percent =
    kind === "downloading" || kind === "paused"
      ? (presentation.progress?.percent ?? null)
      : null;
  const bucket = percent == null ? null : Math.round(percent / 10) * 10;
  const label = announcementLabel(presentation);
  const word = label ? intl.formatMessage(label) : null;

  useEffect(() => {
    // Verification belongs to the transfer that preceded it, and a delete is
    // the same kind of short-lived work, so both speak and neither counts as
    // the row's resting state.
    const active =
      kind === "pending" ||
      kind === "downloading" ||
      kind === "paused" ||
      kind === "deleting" ||
      kind === "verifying";
    if (active) {
      sawWork.current = true;
      setAnnouncement(
        word && bucket != null
          ? `${word} ${intl.formatNumber(bucket / 100, { style: "percent" })}`
          : word,
      );
      return;
    }
    if (!sawWork.current) {
      return;
    }
    sawWork.current = false;
    setAnnouncement(word);
  }, [kind, bucket, word, intl]);

  return announcement;
};
