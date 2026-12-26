import { ChevronRight, Info } from "lucide-react";
import { Box } from "@mui/material";
import { ConditionalTooltip } from "../common/ConditionalTooltip";
import { useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { useNavigate } from "react-router-dom";
import { settingEntryOf } from "../../utils/settings-registry";
import { settingAnchorId, settingsPagePath } from "./settings-routes";
import {
  contentControlColumnSx,
  interactiveSx,
  rowSx,
  SettingRowLabel,
  SettingRowText,
  SettingRowValue,
  TrailingGlyph,
} from "./setting-row-chassis";

/**
 * Where a summary row goes: to the setting it reports, or to the page that
 * holds it.
 *
 * `linksTo` is deliberately not called `settingKey`: an anchor is a row's own
 * identity, and these rows own no setting — the page that does keeps the
 * anchor, the search entry and the deep link. The distinction is also why a
 * quick-access page cannot accidentally register a second anchor for a row that
 * already has one.
 */
type SettingSummaryTarget =
  | {
      /** Registry key of the setting this summary reports. */
      linksTo: string;
      path?: never;
    }
  | {
      /** A page path, for a row that opens a whole page rather than a setting. */
      path: string;
      linksTo?: never;
    };

export type SettingSummaryTone = "active" | "inactive" | "attention";

export type SettingSummaryRowProps = SettingSummaryTarget & {
  /** What the row is about, above its answer: see `SettingRowText`. */
  subtitle?: ReactNode;
  title: ReactNode;
  /**
   * What the row means, on hover or on focus.
   *
   * The row states what a key does in as few words as a label allows, and a
   * label cannot carry a sentence. Rather than hanging a second line under every
   * row — six of them turn a card into a page — the explanation waits behind an
   * info glyph for the one person who wants it.
   */
  tooltip?: ReactNode;
  /** Leading glyph, in the shared row lane: these rows lead a scan. */
  icon?: ReactNode;
  /** Reported state, right aligned before the chevron. */
  value?: ReactNode;
  /** A control in place of a value, such as a keycap cluster. */
  control?: ReactNode;
  /**
   * Optional neutral typographic emphasis for summary rows reporting runtime
   * status. `"inactive"` dims the title so unset/off rows recede behind active
   * entries; `"attention"` elevates the right-aligned value without adding
   * chromatic badges or alert chips.
   */
  tone?: SettingSummaryTone;
};

/**
 * The row's title, with the glyph that marks a row whose explanation waits
 * behind a hover.
 *
 * The glyph is `aria-hidden`: it is the visual half of the affordance, not a
 * control. The explanation itself is attached to the row — see the component
 * below — so a screen reader hears it as the row's description instead of as a
 * stray control named "info".
 */
const RowTitle = ({
  title,
  tooltip,
  infoRef,
}: {
  title: ReactNode;
  tooltip?: ReactNode;
  infoRef: RefObject<HTMLSpanElement | null>;
}) => {
  if (!tooltip) {
    return <>{title}</>;
  }
  return (
    <Box
      component="span"
      sx={{ display: "inline-flex", alignItems: "center", gap: 0.75 }}
    >
      {title}
      <Box
        aria-hidden
        component="span"
        ref={infoRef}
        sx={{ display: "inline-flex", color: "text.disabled" }}
      >
        <Info size={15} strokeWidth={1.9} />
      </Box>
    </Box>
  );
};

/**
 * Where a summary row goes, or null when it has nowhere to go.
 *
 * The rule lives here rather than inline: a row that reports a setting opens
 * that setting's own row, a row that opens a page takes the page, and a
 * setting the registry no longer knows about resolves to nothing. The last
 * case is why this returns null instead of a string — see the component.
 *
 * Both spellings are optional here rather than a union because the caller has
 * already destructured its props; the union on `SettingSummaryTarget` is what
 * stops a row being given both at the call site.
 */
const resolveSummaryTarget = (
  linksTo: string | undefined,
  path?: string,
): string | null => {
  const entry = linksTo ? settingEntryOf(linksTo) : undefined;
  if (entry) {
    return `${settingsPagePath(entry.page)}#${settingAnchorId(entry.key)}`;
  }
  return path ?? null;
};

/**
 * A row that reports a setting living on another page, and links to it.
 *
 * It shares the row chassis with `SettingRow` — the same height, padding,
 * hover, press and focus treatment, and the same control column alignment — so
 * a summary cannot drift from the rows it summarizes. What it does not share is
 * the anchor: see `linksTo`.
 */
export const SettingSummaryRow = ({
  linksTo,
  path,
  subtitle,
  title,
  tooltip,
  icon,
  value,
  control,
  tone,
}: SettingSummaryRowProps) => {
  const navigate = useNavigate();
  const infoRef = useRef<HTMLSpanElement>(null);
  const rowRef = useRef<HTMLButtonElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const to = resolveSummaryTarget(linksTo, path);

  // A summary whose setting no longer exists would link nowhere, so it renders
  // nothing rather than a row that looks actionable and is not.
  if (!to) {
    return null;
  }

  const styledTitle =
    tone === "inactive" ? (
      <Box component="span" sx={{ color: "text.secondary", fontWeight: 500 }}>
        {title}
      </Box>
    ) : (
      title
    );

  const styledValue =
    value != null && tone === "attention" ? (
      <Box component="span" sx={{ color: "text.primary", fontWeight: 500 }}>
        {value}
      </Box>
    ) : (
      value
    );

  const row = (
    <Box
      component="button"
      ref={rowRef}
      type="button"
      data-model-tone={tone}
      onClick={() => navigate(to)}
      sx={[rowSx, interactiveSx]}
    >
      {/* No label ids: this row is its own control, so it is named by the
          title, tooltip and value it renders, in that order. */}
      <SettingRowLabel icon={icon}>
        <SettingRowText
          subtitle={subtitle}
          title={
            <RowTitle title={styledTitle} tooltip={tooltip} infoRef={infoRef} />
          }
        />
      </SettingRowLabel>
      <Box sx={contentControlColumnSx}>
        <SettingRowValue value={styledValue} />
        {control}
        <TrailingGlyph>
          <ChevronRight size={20} strokeWidth={1.9} />
        </TrailingGlyph>
      </Box>
    </Box>
  );

  // The tooltip wraps the row rather than the glyph beside its title, because
  // the row is what can be focused: a keyboard user tabs to the button, and a
  // tooltip listening on a span inside it would never hear that. `describeChild`
  // keeps the explanation as a description of the row, so it is read out after
  // the row's own name and the name itself is not replaced by a sentence. The
  // popper is anchored to the glyph so its arrow points to the info icon.
  return (
    <ConditionalTooltip
      enabled={tooltip != null}
      title={tooltip}
      placement="top"
      arrow
      slotProps={{ popper: { anchorEl: () => infoRef.current! } }}
      enterDelay={400}
      describeChild
      open={helpOpen}
      onOpen={() => setHelpOpen(true)}
      onClose={(event) => {
        if (
          event.type === "mouseleave" &&
          document.activeElement === rowRef.current
        )
          return;
        setHelpOpen(false);
      }}
    >
      {row}
    </ConditionalTooltip>
  );
};
