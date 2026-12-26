import { Box, Stack, Typography } from "@mui/material";
import {
  type FocusEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";
import { useIntl } from "react-intl";
import { ElasticSlider } from "./ElasticSlider";

export type SettingSliderProps = {
  title: ReactNode;
  description: ReactNode;
  value: number;
  onCommit: (value: number) => void | Promise<void>;
  min?: number;
  max?: number;
  step?: number;
  /** Formats the readout and the thumb's value bubble from the raw value. */
  formatValue?: (value: number) => string;
  disabled?: boolean;
  /** An extra line under the track, for a consequence worth stating. */
  caption?: ReactNode;
  /** Keep the heading and control together in short, narrow dialogs. */
  compactControlFirst?: boolean;
};

/**
 * A percentage in the reader's locale.
 *
 * The value is written as a number through `Intl`, not as a template string:
 * a fixed `${n}%` puts the sign in the wrong place for the locales that lead
 * with it, and skips the grouping and digit shaping the rest of the app gets
 * from `react-intl`.
 */
const usePercentFormatter = () => {
  const intl = useIntl();
  return (value: number) =>
    intl.formatNumber(value, {
      style: "percent",
      maximumFractionDigits: 0,
    });
};

/** After focus scroll, keep a compact slider's visible name beside its thumb. */
const keepCompactContextVisible = (
  target: HTMLInputElement,
  heading: HTMLElement,
  control: HTMLElement,
  content: Element | null,
): void => {
  if (!heading.isConnected || document.activeElement !== target) return;
  const paper = target.closest('[role="dialog"]');
  const viewport =
    content && getComputedStyle(content).overflowY !== "visible"
      ? content
      : paper;
  if (!viewport) return;
  const fits =
    control.getBoundingClientRect().bottom -
      heading.getBoundingClientRect().top +
      4 <=
    viewport.getBoundingClientRect().height;
  if (fits) heading.scrollIntoView({ block: "start", inline: "nearest" });
};

const isVisibleRangeTarget = (
  target: EventTarget | null,
): target is HTMLInputElement =>
  target instanceof HTMLInputElement &&
  target.type === "range" &&
  target.matches(":focus-visible");

const usesCompactContext = (
  compactControlFirst: boolean,
  heading: HTMLElement | null,
  control: HTMLElement | null,
): boolean =>
  compactControlFirst &&
  heading !== null &&
  control !== null &&
  getComputedStyle(control).order === "1";

const fitsContent = (
  currentTarget: HTMLElement,
  content: Element | null,
): boolean =>
  content !== null &&
  currentTarget.getBoundingClientRect().height + 4 <=
    content.getBoundingClientRect().height;

const keepSliderContextVisible = (
  event: FocusEvent<HTMLDivElement>,
  compactControlFirst: boolean,
  heading: HTMLElement | null,
  control: HTMLElement | null,
): void => {
  const target = event.target;
  if (!isVisibleRangeTarget(target)) return;
  const content = event.currentTarget.closest(".MuiDialogContent-root");
  if (
    usesCompactContext(compactControlFirst, heading, control) &&
    heading &&
    control
  ) {
    requestAnimationFrame(() =>
      keepCompactContextVisible(target, heading, control, content),
    );
    return;
  }
  if (fitsContent(event.currentTarget, content)) {
    event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
};

/**
 * One slider setting: a name, its explanation, the control, and the value.
 *
 * The Audio dialog carried two hand-written copies of this block that had
 * drifted apart. One was indented so its label started 14px right of every
 * other heading in the dialog, and each printed its percentage in a fixed
 * 40px column hung off the far right of the track, which read as a stray
 * number rather than as the slider's own gauge. Naming the parts once makes
 * the label sit on the same edge as the section headings, puts the readout
 * above the track's right end where it belongs to the control, and gives the
 * slider an accessible description that did not exist before.
 */
export const SettingSlider = ({
  title,
  description,
  value,
  onCommit,
  min = 0,
  max = 1,
  step = 0.05,
  formatValue,
  disabled = false,
  caption,
  compactControlFirst = false,
}: SettingSliderProps) => {
  const localePercent = usePercentFormatter();
  const format = formatValue ?? localePercent;
  const id = useId();
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  // The readout is shown from the slider's own display callback rather than
  // mirrored from `value` in an effect. `ElasticSlider` knows whether a drag is
  // in flight and whether a save is still queued, so it only reports a value
  // that is safe to show: the live drag, or the settled saved value. An effect
  // here would copy a late-arriving older commit over a newer drag, which is
  // the one way the number and the thumb could disagree.
  const [display, setDisplay] = useState(value);
  const headingRef = useRef<HTMLDivElement>(null);
  const controlRef = useRef<HTMLDivElement>(null);

  return (
    <Stack
      spacing={1}
      data-compact-control-first={compactControlFirst}
      onFocusCapture={(event) =>
        keepSliderContextVisible(
          event,
          compactControlFirst,
          headingRef.current,
          controlRef.current,
        )
      }
      sx={{
        scrollMarginBlock: "2px",
        '&[data-compact-control-first="true"] > [id$="-description"]': {
          "@container (max-width: 280px)": { order: 2 },
          "@media (max-height: 320px)": { order: 2 },
        },
        '&[data-compact-control-first="true"] > .MuiBox-root': {
          "@container (max-width: 280px)": { order: 1 },
          "@media (max-height: 320px)": { order: 1 },
        },
      }}
    >
      <Stack
        ref={headingRef}
        direction="row"
        spacing={2}
        sx={{ alignItems: "baseline", justifyContent: "space-between" }}
      >
        <Typography
          id={titleId}
          variant="body2"
          component="h3"
          sx={{ fontWeight: 600 }}
        >
          {title}
        </Typography>
        <Typography
          variant="body2"
          sx={{
            color: "text.secondary",
            fontVariantNumeric: "tabular-nums",
            flexShrink: 0,
          }}
        >
          {format(display)}
        </Typography>
      </Stack>
      <Typography
        id={descriptionId}
        variant="body2"
        sx={{ color: "text.secondary" }}
      >
        {description}
      </Typography>
      <Box ref={controlRef} sx={{ pt: 0.5 }}>
        <ElasticSlider
          value={value}
          onCommit={onCommit}
          onChangeDisplay={setDisplay}
          min={min}
          max={max}
          step={step}
          valueLabelFormat={format}
          // The readout beside the title already follows the drag, so the
          // floating bubble would be the same number twice, drawn on top of
          // the sentence explaining the slider. It stays off here and remains
          // available to any caller that has no readout of its own.
          valueLabelDisplay="off"
          disabled={disabled}
          // The name comes from the visible heading, not from a separate string.
          // A second name is how "Dim audio while dictating" and "Dictation
          // audio dim level" end up as the same control described two ways.
          ariaLabelledBy={titleId}
          ariaDescribedBy={descriptionId}
        />
      </Box>
      {caption && (
        <Typography variant="body2" sx={{ color: "text.secondary" }}>
          {caption}
        </Typography>
      )}
    </Stack>
  );
};
