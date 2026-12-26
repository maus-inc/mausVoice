import {
  Box,
  Slider as MuiSlider,
  type SliderProps,
  type SxProps,
  type Theme,
  useTheme,
} from "@mui/material";
import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { cssTransition, duration, easeOutQuint } from "../../styles/motion";
import { OVERLAY_RADIUS } from "../../styles/overlay";
import { sliderThumb } from "../../styles/shadows";
import {
  type SliderCommitQueue,
  createSliderCommitQueue,
} from "./slider-commit-queue";

export type ElasticSliderProps = {
  /**
   * The persisted value. The thumb follows this until the user starts
   * dragging; while dragging, the local drag value owns the thumb so it
   * tracks the pointer 1:1 (persisting on every `onChange` was what made the
   * thumb lag behind the cursor on loaded machines).
   */
  value: number;
  /** Called once when the drag commits (release / keyboard change). */
  onCommit: (value: number) => void | Promise<void>;
  min?: number;
  max?: number;
  step?: number;
  valueLabelDisplay?: SliderProps["valueLabelDisplay"];
  valueLabelFormat?: (value: number) => string;
  ariaLabel?: string;
  /** Id of the visible text that names the control, wired to `aria-labelledby`. */
  ariaLabelledBy?: string;
  /** Id of the text that explains the control, wired to `aria-describedby`. */
  ariaDescribedBy?: string;
  disabled?: boolean;
  /**
   * Mirrors the displayed value during interaction and when it synchronizes
   * with persisted state, including after a failed commit or on mount.
   */
  onChangeDisplay?: (value: number) => void;
  sx?: SliderProps["sx"];
};

/**
 * MUI centers the horizontal thumb with `translate(-50%, -50%)`. A state
 * transform that omits it (e.g. a bare `scale`) replaces the centering
 * translate and drops the thumb down-right of its track anchor, so every
 * thumb state transform must re-compose it to keep the geometric center fixed.
 */
export const THUMB_CENTER_TRANSFORM = "translate(-50%, -50%)";

/** Track and rail height, and the height they grow to under the pointer. */
const ELASTIC_TRACK_HEIGHT = 4;
const ELASTIC_TRACK_HOVER_HEIGHT = 6;
/** Thumb diameter, and the ring drawn around it. */
export const ELASTIC_THUMB_SIZE = 16;
const ELASTIC_THUMB_RING = 2;

/**
 * The colour the track and the thumb ring are drawn with.
 *
 * `chrome`, not `primary`. The thumb is the scheme's `level1` face in dark
 * (see `elasticSliderThumbFill`), and in dark mode `primary.main` is white
 * too, so a `primary.main` ring was white-on-white and the slider lost the
 * silver accent it is drawn with.
 */
export const elasticSliderAccent = (theme: {
  vars?: { palette?: { chrome?: string } };
  palette: { chrome: string };
}): string => theme.vars?.palette?.chrome ?? theme.palette.chrome;

/**
 * The thumb face follows the dialog's own surface in each scheme. A literal
 * white fill is suitable for the current light surface but reads as a hole in
 * the dark handle, so it must not replace the scheme-dependent token.
 */
export const elasticSliderThumbFill = (theme: {
  vars?: { palette?: { level1?: string } };
  palette: { level1: string };
}): string => theme.vars?.palette?.level1 ?? theme.palette.level1;

/**
 * The halo colours under and around the thumb.
 *
 * They cannot be `color-mix()`: WebKitGTK, the engine the Linux build links
 * against, rejects `color-mix()` inside `box-shadow` and drops the whole
 * declaration, so the hover, drag, and focus rings were silently absent on
 * Linux. `rgba()` over the palette's own `chromeRgb` channel token gives the
 * same wash from a syntax every supported engine parses, and it keeps
 * following the scheme because the channel is a CSS variable.
 */
type ElasticSliderHalo = {
  hover: string;
  active: string;
  focus: string;
};

/**
 * Halo alphas for the shared chrome accent.
 *
 * One set for both schemes: the accent already flips from warm ink to chalk,
 * so the ring's strength follows the token rather than a second table.
 */
const HALO_ALPHA = { hover: 0.16, active: 0.22, focus: 0.45 } as const;

export const elasticSliderHalo = (chromeRgb: string): ElasticSliderHalo => ({
  hover: `rgba(${chromeRgb}, ${HALO_ALPHA.hover})`,
  active: `rgba(${chromeRgb}, ${HALO_ALPHA.active})`,
  focus: `rgba(${chromeRgb}, ${HALO_ALPHA.focus})`,
});

/**
 * How far an inert slider's rail, fill and thumb recede.
 *
 * Alphas rather than palette entries: the point is that the same colour reads as
 * unavailable in both schemes, which one fixed alpha does and a scheme-specific
 * colour would not. The fill recedes further than the rail because it is the
 * part that would otherwise still promise a value.
 *
 * The thumb sits at the rail's alpha rather than at 1. Dimming it is what makes
 * the control read as inert — the hand icon and the removed shadow do less work
 * than the colour does. It stops at the rail's value because the thumb still has
 * to be findable: an inert slider whose handle had faded into the track would
 * hide the one thing that says where the value is.
 */
export const DISABLED_RAIL_OPACITY = 0.7;
const DISABLED_TRACK_OPACITY = 0.45;

/** Builds the MUI Slider `sx` for the ElasticSlider look. */
export type ElasticSliderThumbShadow = { light: string; dark: string };

export const buildElasticSliderSx = (
  fill: string,
  rail: string,
  thumbFill: string,
  halo: ElasticSliderHalo,
  thumbShadow: ElasticSliderThumbShadow,
  /**
   * The active theme, required because the thumb's two shadows are plain
   * literals with no CSS variable to resolve per scheme, so they are emitted as
   * two declarations and one has to carry the dark selector. `applyStyles` is
   * how the rest of the tree does that (`ContextMenuSurface`, `Keycap`).
   */
  themeRef: Pick<Theme, "applyStyles">,
): SxProps<Theme> => ({
  "& .MuiSlider-rail": {
    height: ELASTIC_TRACK_HEIGHT,
    borderRadius: 99,
    backgroundColor: rail,
    opacity: 1,
    transition: cssTransition("height", duration.fast, easeOutQuint),
  },
  "& .MuiSlider-track": {
    height: ELASTIC_TRACK_HEIGHT,
    borderRadius: 99,
    border: "none",
    backgroundColor: fill,
    transition: cssTransition("height", duration.fast, easeOutQuint),
  },
  "& .MuiSlider-thumb": {
    width: ELASTIC_THUMB_SIZE,
    height: ELASTIC_THUMB_SIZE,
    backgroundColor: thumbFill,
    border: `${ELASTIC_THUMB_RING}px solid ${fill}`,
    boxShadow: thumbShadow.light,
    ...themeRef.applyStyles("dark", { boxShadow: thumbShadow.dark }),
    transition: [
      cssTransition("transform", duration.fast, easeOutQuint),
      cssTransition("box-shadow", duration.fast, easeOutQuint),
    ].join(", "),
    "&:hover": {
      transform: `${THUMB_CENTER_TRANSFORM} scale(1.15)`,
      boxShadow: `${thumbShadow.light}, 0 0 0 6px ${halo.hover}`,
      ...themeRef.applyStyles("dark", {
        boxShadow: `${thumbShadow.dark}, 0 0 0 6px ${halo.hover}`,
      }),
    },
    "&.Mui-active": {
      transform: `${THUMB_CENTER_TRANSFORM} scale(1.25)`,
      boxShadow: `${thumbShadow.light}, 0 0 0 8px ${halo.active}`,
      ...themeRef.applyStyles("dark", {
        boxShadow: `${thumbShadow.dark}, 0 0 0 8px ${halo.active}`,
      }),
    },
    "&.Mui-focusVisible": {
      boxShadow: `${thumbShadow.light}, 0 0 0 3px ${halo.focus}`,
      ...themeRef.applyStyles("dark", {
        boxShadow: `${thumbShadow.dark}, 0 0 0 3px ${halo.focus}`,
      }),
    },
    // The thumb carries `Mui-disabled` itself: MUI lists `disabled` in both the
    // root's and the thumb's class composition, which a rendered disabled slider
    // confirms (`class="MuiSlider-thumb Mui-disabled"`). So this nested selector
    // matches, and moving it to the root would work too.
    //
    // MUI's own disabled treatment is `pointer-events: none` plus the theme's
    // grey, which leaves the track fully saturated and the fill still promising
    // a value. Ours keeps the pointer-events rule and dims the three parts by
    // the alphas above, at the rail's alpha for the thumb so the handle stays
    // findable.
    "&.Mui-disabled": {
      boxShadow: "none",
      backgroundColor: thumbFill,
      // The rail can be almost the same colour as the surrounding paper,
      // especially in dark mode. Keep the accent border, dimmed by opacity,
      // so the disabled value's position remains visible.
      borderColor: fill,
      opacity: DISABLED_RAIL_OPACITY,
    },
  },
  "& .MuiSlider-root.Mui-disabled, &.Mui-disabled": {
    cursor: "not-allowed",
  },
  "&.Mui-disabled .MuiSlider-rail": {
    opacity: DISABLED_RAIL_OPACITY,
  },
  "&.Mui-disabled .MuiSlider-track": {
    opacity: DISABLED_TRACK_OPACITY,
  },
  "&:hover .MuiSlider-rail, &:hover .MuiSlider-track": {
    height: ELASTIC_TRACK_HOVER_HEIGHT,
  },
  "&.Mui-disabled:hover .MuiSlider-rail, &.Mui-disabled:hover .MuiSlider-track":
    {
      height: ELASTIC_TRACK_HEIGHT,
    },
});

/**
 * The floating value bubble MUI paints while the thumb is held.
 *
 * MUI's default is `#757575` grey with white text in both schemes: it ignored
 * the product palette and, being opaque, it covered the helper text directly
 * above the track each time somebody dragged. The pointer now wears an ink
 * bubble with paper text, mirroring the app's own tooltip chrome.
 *
 * It deliberately keeps MUI's own `transform` and typography here. Both are
 * inherited from the tooltip's base rules, and a `transform` declared in `sx`
 * replaces the ones that position and rotate the pointer, which turned the
 * rounded bubble into a blob.
 */
export const buildElasticSliderValueLabelSx = (
  bubble: string,
  text: string,
): SxProps<Theme> => ({
  "& .MuiSlider-valueLabel": {
    backgroundColor: bubble,
    color: text,
    // The bubble is a floating surface, and the ladder puts it on the tooltip
    // rung (`OVERLAY_RADIUS.tooltip`); without this it kept MUI's default
    // radius and was the one overlay corner in the app outside the ladder.
    borderRadius: OVERLAY_RADIUS.tooltip,
    "&.MuiSlider-valueLabelOpen": {
      transform: "translateY(-100%) scale(1)",
    },
    "&::before": {
      backgroundColor: bubble,
    },
  },
});

/**
 * ElasticSlider — the ElasticSlider look (reactbits.dev) adapted to MUI and
 * the Maus Voice palette: flat rounded track with the accent fill, circular
 * thumb with an accent ring that blooms on hover/drag, subtle press feedback
 * via framer-motion (static under reduced motion).
 *
 * Interaction contract: local state during drag, `onCommit` on release.
 */
/** The slider's colours, resolved once per render from the active scheme. */
const elasticSliderPaint = (theme: Theme) => ({
  accentFill: elasticSliderAccent(theme),
  rail: theme.vars?.palette.level3 ?? theme.palette.level3,
  thumbFill: elasticSliderThumbFill(theme),
  // `rgba(var(--app-palette-chromeRgb), a)` resolves per active scheme, so one
  // declaration serves both. The resolved value is the fallback for an
  // environment rendered without CSS variables, which is what the jsdom tests
  // do.
  halo: elasticSliderHalo(
    theme.vars?.palette.chromeRgb ?? theme.palette.chromeRgb,
  ),
  // The bubble is the app's inverted ink chip, the same pair its tooltips use.
  bubble: theme.vars?.palette.text.primary ?? theme.palette.text.primary,
  bubbleText:
    theme.vars?.palette.background.paper ?? theme.palette.background.paper,
  // Shadow colours live in `styles/shadows.ts` and follow each scheme's ink.
  //
  // Both are emitted, each under its own scheme, rather than picking one from
  // `theme.palette.mode`. This theme declares its colours through CSS
  // `colorSchemes`, so `theme.palette` is always the default (light) palette and
  // only `theme.vars` follows the active scheme. Reading `palette.mode` here
  // therefore selected the light shadow in dark mode too, which is measurable:
  // the thumb's `box-shadow` came back as the light `ink` in both. They are
  // plain literals with no var() to resolve per scheme, so unlike the halo they
  // have to be switched by the generated `[data-mui-color-scheme="dark"]` rule
  // that `applyStyles` emits.
  thumbShadow: {
    light: sliderThumb.light,
    dark: sliderThumb.dark,
  },
});

/**
 * The save side of the slider: one queue per mounted slider, created on first
 * use, plus the interaction counter that decides whether a rollback is still
 * wanted.
 *
 * The counter lives here and is handed back to the component. It has to be one
 * ref, not two: the component increments it on every drag and the queue compares
 * against it when a commit settles. When those were separate refs the queue
 * always compared against zero, so a cancelled save could not roll back.
 *
 * The callbacks are read through refs that a commit-phase effect refreshes, so a
 * parent that swaps `onCommit` while the slider stays mounted is honoured; the
 * queue itself is created once and would otherwise capture the first handlers
 * forever.
 */
/**
 * The attributes the inner range input carries.
 *
 * Two rules, both about not saying the same thing twice. A visible label wins
 * over a string: it is the text the person can point at, so the spoken name and
 * the drawn name cannot diverge later. And the value text is only emitted when
 * there is a formatter, because MUI already announces the raw value otherwise.
 */
const inputAccessibilityProps = ({
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  valueLabelFormat,
  dragValue,
}: {
  ariaLabel: string | undefined;
  ariaLabelledBy: string | undefined;
  ariaDescribedBy: string | undefined;
  valueLabelFormat: ((value: number) => string) | undefined;
  dragValue: number;
}) => ({
  "aria-label": ariaLabelledBy ? undefined : ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-valuetext": valueLabelFormat ? valueLabelFormat(dragValue) : undefined,
});

/**
 * MUI hands back a number or a one-element range, depending on whether the
 * slider is a range. Both handlers had the same ternary; one helper means the
 * fallback to the current value is decided in one place.
 */
const sliderValueOf = (next: number | number[], fallback: number): number =>
  typeof next === "number" ? next : (next[0] ?? fallback);

/** Decimal places needed to represent a finite step/min/max value. */
const decimalPlaces = (value: number): number => {
  const [, fraction = "", exponent = "0"] =
    /^-?(?:\d+)?(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value.toString()) ?? [];
  return Math.max(0, fraction.length - Number(exponent));
};

/**
 * MUI's keyboard handler adds `step` directly, so decimal steps can commit a
 * binary floating-point artifact (0.35 + 0.05 becomes 0.39999999999999997).
 * Clean only the representational tail at the commit boundary; keep enough
 * decimal places for the configured step and both endpoints.
 */
const normalizeCommittedValue = (
  value: number,
  min: number,
  max: number,
  step: number,
): number => {
  const precision = Math.max(
    decimalPlaces(min),
    decimalPlaces(max),
    decimalPlaces(step),
  );
  // Number#toFixed only accepts 0–100 digits; leave exotic sub-10^-100
  // configurations untouched rather than throwing during a user interaction.
  if (precision > 100) return value;
  return Number(value.toFixed(precision));
};

type SliderQueueState = {
  mountedRef: React.RefObject<boolean>;
  draggingRef: React.RefObject<boolean>;
  savedValueRef: React.RefObject<number>;
  onCommitRef: React.RefObject<(value: number) => void | Promise<void>>;
  onChangeDisplayRef: React.RefObject<((value: number) => void) | undefined>;
  setDragValue: (value: number) => void;
  setSettled: React.Dispatch<React.SetStateAction<number>>;
};

type SliderCommitState = Pick<
  SliderQueueState,
  "draggingRef" | "onChangeDisplayRef" | "setDragValue"
> & {
  value: number;
  min: number;
  max: number;
  step: number;
  getCommitQueue: () => SliderCommitQueue;
  interactionRef: React.RefObject<number>;
};

const commitSliderValue = (
  next: number | number[],
  {
    value,
    min,
    max,
    step,
    draggingRef,
    onChangeDisplayRef,
    setDragValue,
    getCommitQueue,
    interactionRef,
  }: SliderCommitState,
): void => {
  const reportedValue = sliderValueOf(next, value);
  const nextValue = normalizeCommittedValue(reportedValue, min, max, step);
  draggingRef.current = false;
  setDragValue(nextValue);
  if (nextValue !== reportedValue) {
    onChangeDisplayRef.current?.(nextValue);
  }
  const commitQueue = getCommitQueue();
  // A return to the old value still needs saving if an earlier change is
  // in flight; otherwise that earlier change would win after it completes.
  if (nextValue === value && commitQueue.getPendingCount() === 0) return;
  commitQueue.submit(nextValue, interactionRef.current);
};

/**
 * The queue's handlers, built outside the hook.
 *
 * They were inline in `getCommitQueue`, three closures deep inside the hook that
 * owns them, which is where the slider's complexity budget went. Nothing in them
 * needs the closure: each one reaches its state through a ref that the hook
 * already threads in, so naming them at module scope costs nothing and leaves the
 * hook readable.
 */
const queueHandlers = ({
  mountedRef,
  draggingRef,
  savedValueRef,
  onCommitRef,
  onChangeDisplayRef,
  setDragValue,
  setSettled,
  interactionRef,
}: SliderQueueState & { interactionRef: React.RefObject<number> }) => ({
  runCommit: (nextValue: number) => onCommitRef.current(nextValue),
  onRollback: (interaction: number) => {
    // A rollback only applies if nothing has moved since: the slider is still
    // mounted, this is the newest interaction, and the hand is off the thumb.
    // Any of those going stale means the person has taken over, so the saved
    // value would be the wrong thing to snap back to.
    if (
      !mountedRef.current ||
      interaction !== interactionRef.current ||
      draggingRef.current
    ) {
      return;
    }
    const saved = savedValueRef.current;
    setDragValue(saved);
    onChangeDisplayRef.current?.(saved);
  },
  onSettled: () => {
    if (mountedRef.current) {
      setSettled((count) => count + 1);
    }
  },
});

const useSliderCommitQueue = ({
  value,
  mountedRef,
  draggingRef,
  savedValueRef,
  onCommitRef,
  onChangeDisplayRef,
  setDragValue,
  setSettled,
}: SliderQueueState & { value: number }) => {
  const interactionRef = useRef(0);
  const commitQueueRef = useRef<SliderCommitQueue | null>(null);

  useEffect(() => {
    savedValueRef.current = value;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, [mountedRef]);

  const getCommitQueue = () => {
    commitQueueRef.current ??= createSliderCommitQueue(
      queueHandlers({
        mountedRef,
        draggingRef,
        savedValueRef,
        onCommitRef,
        onChangeDisplayRef,
        setDragValue,
        setSettled,
        interactionRef,
      }),
    );
    return commitQueueRef.current;
  };

  return { interactionRef, getCommitQueue };
};

const normalizeSliderSx = (
  sx: SxProps<Theme> | undefined,
): SxProps<Theme>[] => {
  if (sx == null) return [];
  return Array.isArray(sx) ? [...sx] : [sx];
};

export const ElasticSlider = ({
  value,
  onCommit,
  min = 0,
  max = 100,
  step = 1,
  valueLabelDisplay = "auto",
  valueLabelFormat,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  disabled = false,
  onChangeDisplay,
  sx,
}: ElasticSliderProps) => {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const callerSx = normalizeSliderSx(sx);
  const [dragValue, setDragValue] = useState(value);
  const [settled, setSettled] = useState(0);
  const draggingRef = useRef(false);
  const mountedRef = useRef(true);
  // Keep the latest callbacks and saved value available to queued handlers.
  // Updated in a commit-phase effect so an abandoned concurrent render cannot
  // replace the committed save handler.
  const savedValueRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  const onChangeDisplayRef = useRef(onChangeDisplay);
  const { interactionRef, getCommitQueue } = useSliderCommitQueue({
    value,
    mountedRef,
    draggingRef,
    savedValueRef,
    onCommitRef,
    onChangeDisplayRef,
    setDragValue,
    setSettled,
  });

  // A parent may replace these while the slider stays mounted; the queue reads
  // them through refs, so they have to be refreshed in the commit phase rather
  // than captured on first render.
  useEffect(() => {
    onCommitRef.current = onCommit;
    onChangeDisplayRef.current = onChangeDisplay;
  });

  const paint = elasticSliderPaint(theme);

  useEffect(() => {
    if (!draggingRef.current && getCommitQueue().getPendingCount() === 0) {
      setDragValue(value);
      onChangeDisplay?.(value);
    }
  }, [value, settled, onChangeDisplay]);

  const handleChange: SliderProps["onChange"] = (_event, next) => {
    const nextValue = sliderValueOf(next, value);
    draggingRef.current = true;
    interactionRef.current += 1;
    setDragValue(nextValue);
    onChangeDisplay?.(nextValue);
  };

  const handleCommit: SliderProps["onChangeCommitted"] = (_event, next) =>
    commitSliderValue(next, {
      value,
      min,
      max,
      step,
      draggingRef,
      onChangeDisplayRef,
      setDragValue,
      getCommitQueue,
      interactionRef,
    });

  return (
    <Box
      component={reduceMotion ? "div" : motion.div}
      {...(reduceMotion
        ? {}
        : {
            whileTap: { scale: 1.015 },
            transition: { type: "spring", stiffness: 500, damping: 30 },
          })}
      sx={[{ flex: 1 }, ...callerSx] as SxProps<Theme>}
    >
      <MuiSlider
        value={dragValue}
        onChange={handleChange}
        onChangeCommitted={handleCommit}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        valueLabelDisplay={valueLabelDisplay}
        valueLabelFormat={valueLabelFormat}
        getAriaValueText={valueLabelFormat}
        // MUI forwards unknown props to the styled root and then to the inner
        // range input, which is the node a screen reader reads. Passing these
        // through `slotProps.input` keeps the name on one node instead of
        // leaving a duplicate label on the decorative wrapper.
        slotProps={{
          input: inputAccessibilityProps({
            ariaLabel,
            ariaLabelledBy,
            ariaDescribedBy,
            valueLabelFormat,
            dragValue,
          }),
        }}
        sx={
          [
            buildElasticSliderSx(
              paint.accentFill,
              paint.rail,
              paint.thumbFill,
              paint.halo,
              paint.thumbShadow,
              theme,
            ),
            buildElasticSliderValueLabelSx(paint.bubble, paint.bubbleText),
            // Caller overrides go last so they win, and on the slider rather
            // than only on the wrapper, which is where the track and thumb
            // classes hang.
            ...callerSx,
          ] as SxProps<Theme>
        }
      />
    </Box>
  );
};
