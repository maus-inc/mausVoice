import { Box } from "@mui/material";
import { motion, useReducedMotion } from "framer-motion";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { visuallyHidden } from "../../styles/a11y";
import {
  easeOutCubic,
  odometer,
  odometerRoll,
  odometerWheelEase,
  odometerWheelSeconds,
} from "../../styles/motion";

/*
 * Digit-window geometry adapted from the Bencho Time Scrubber `Digit`
 * component and its `Scrub.css`: a 1.5em column with a -0.25em vertical
 * margin, cells of 1.5em with the glyph centred, a vertical mask that fades
 * the window edges instead of clipping them, a 220ms overshoot transition
 * and a brief 2px blur while the strip rolls. Reworked here for directional
 * truncated strips, locale separators and entering or leaving leading
 * digits, which the reference does not have.
 *
 * Copyright (c) 2026 Lorenzo Cabra
 *
 * Permission is hereby granted, free of charge, to any person obtaining a
 * copy of this software and associated documentation files (the "Software"),
 * to deal in the Software without restriction, including without limitation
 * the rights to use, copy, modify, merge, publish, distribute, sublicense,
 * and/or sell copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */

const digitWindowMask =
  "linear-gradient(transparent, #000 30%, #000 70%, transparent)";

// The 1.5em column reads as a 1em line through the negative margins, so the
// rolling strip never changes the surrounding line box. At rest the
// neighbouring cells sit wholly outside the window; on the move a digit
// leaves and arrives through the mask fade rather than a hard edge.
const digitWindow: CSSProperties = {
  display: "block",
  width: "1ch",
  height: "1.5em",
  margin: "-0.25em 0",
  overflow: "hidden",
  WebkitMaskImage: digitWindowMask,
  maskImage: digitWindowMask,
};

const digitStrip: CSSProperties = {
  display: "flex",
  flexDirection: "column",
};

const digitCell: CSSProperties = {
  display: "block",
  height: "1.5em",
  lineHeight: "1.5em",
  textAlign: "center",
};

const separatorBox: CSSProperties = {
  display: "inline-flex",
  alignItems: "baseline",
  height: "1em",
  lineHeight: 1,
};

const cellEm = 1.5;
const em = (value: number) => `${value}em`;

export type RollingNumberProps = {
  /** Value currently on screen. Null means there was no prior number. */
  from: number | null;
  /** Value to settle on. Null means the metric is unavailable. */
  to: number | null;
  /** Locale formatter, normally `intl.formatNumber`. */
  format: (value: number) => string;
  /** Shown when `to` is null. */
  placeholder?: string;
};

type Direction = "up" | "down";

type DigitGroup = {
  place: number;
  fromDigit: string | null;
  toDigit: string | null;
  separator: string;
};

const splitDigits = (text: string, isDigit: (char: string) => boolean) =>
  Array.from(text).filter((char) => isDigit(char));

const splitSeparators = (text: string, isDigit: (char: string) => boolean) => {
  const separators: string[] = [];
  let pending = "";
  let hasDigit = false;

  for (const char of Array.from(text)) {
    if (isDigit(char)) {
      if (!hasDigit) {
        separators.push("");
      } else {
        separators[separators.length - 1] += pending;
        separators.push("");
      }
      pending = "";
      hasDigit = true;
    } else {
      pending += char;
    }
  }
  if (hasDigit) separators[separators.length - 1] += pending;
  return separators;
};

/**
 * One vertical digit wheel. The strip holds only the digits between the old and
 * new value, in travel order, so a rollover such as 9 to 0 keeps moving in the
 * same direction instead of snapping back. Offsets are counted in cells; one
 * cell is 1.5em, the height of the window column.
 */
type DigitSlotProps = {
  glyphs: string[];
  fromDigit: string | null;
  toDigit: string | null;
  direction: Direction;
  delay: number;
  separator: string;
};

type Travel = {
  strip: string[];
  startCells: number;
  targetCells: number;
  steps: number;
};

const enterTravel = (toDigit: string, direction: Direction): Travel => ({
  strip: [toDigit],
  startCells: direction === "up" ? 1 : -1,
  targetCells: 0,
  steps: 1,
});

const leaveTravel = (fromDigit: string, direction: Direction): Travel => ({
  strip: [fromDigit],
  startCells: 0,
  targetCells: direction === "up" ? -1 : 1,
  steps: 1,
});

const rollTravel = (
  glyphs: string[],
  fromIndex: number,
  toIndex: number,
  direction: Direction,
): Travel => {
  const steps =
    direction === "up"
      ? (toIndex - fromIndex + 10) % 10
      : (fromIndex - toIndex + 10) % 10;
  const distance = steps === 0 ? 1 : steps;
  if (direction === "down") {
    // Target first so the lower digit enters from above and the wheel turns
    // downward with the value.
    return {
      strip: Array.from(
        { length: distance + 1 },
        (_, index) => glyphs[(toIndex + index) % 10],
      ),
      startCells: -distance,
      targetCells: 0,
      steps: distance,
    };
  }
  const strip = Array.from(
    { length: distance + 1 },
    (_, index) => glyphs[(fromIndex + index) % 10],
  );
  return { strip, startCells: 0, targetCells: -distance, steps: distance };
};

const travelFor = (
  glyphs: string[],
  fromDigit: string | null,
  toDigit: string | null,
  direction: Direction,
  entering: boolean,
  leaving: boolean,
): Travel | null => {
  if (entering) return enterTravel(toDigit ?? "", direction);
  if (leaving) return leaveTravel(fromDigit ?? "", direction);
  const fromIndex = glyphs.indexOf(fromDigit ?? "");
  const toIndex = glyphs.indexOf(toDigit ?? "");
  if (fromIndex < 0 || toIndex < 0) return null;
  return rollTravel(glyphs, fromIndex, toIndex, direction);
};

const slotState = (entering: boolean, leaving: boolean) => {
  if (entering) return "entering";
  if (leaving) return "leaving";
  return "rolling";
};

// Width is left alone until the layout effect has measured the group, so the
// first frame never compresses an entering or leaving digit to a guessed
// width. The settled slot measures the same natural width, so the width
// animation always lands on the resting width.
const slotWidths = (
  entering: boolean,
  leaving: boolean,
  contentWidth: number | null,
) => {
  if (entering) {
    return {
      style: { width: 0 },
      animate: contentWidth === null ? undefined : { width: contentWidth },
    };
  }
  if (leaving) {
    return {
      style: { width: contentWidth ?? undefined },
      animate: contentWidth === null ? undefined : { width: 0 },
    };
  }
  return { style: {}, animate: undefined };
};

const DigitSlot = ({
  glyphs,
  fromDigit,
  toDigit,
  direction,
  delay,
  separator,
}: DigitSlotProps) => {
  const contentRef = useRef<HTMLSpanElement>(null);
  const [contentWidth, setContentWidth] = useState<number | null>(null);

  const entering = fromDigit === null;
  const leaving = toDigit === null;
  const rolling = !entering && !leaving && fromDigit !== toDigit;

  useLayoutEffect(() => {
    if (!entering && !leaving) return;
    const element = contentRef.current;
    if (!element) return;
    const width = element.getBoundingClientRect().width;
    setContentWidth(width > 0 ? width : null);
  }, [entering, leaving, fromDigit, toDigit, separator]);

  const separatorNode = separator ? (
    <span style={separatorBox}>{separator}</span>
  ) : null;

  const staticSlot = (
    <span
      data-odometer-digit="static"
      style={{ display: "inline-flex", alignItems: "baseline" }}
    >
      <span data-odometer-window="true" style={digitWindow}>
        <span style={digitStrip}>
          <span style={digitCell}>{toDigit ?? fromDigit}</span>
        </span>
      </span>
      {separatorNode}
    </span>
  );

  if (!entering && !leaving && !rolling) {
    return staticSlot;
  }

  const travel = travelFor(
    glyphs,
    fromDigit,
    toDigit,
    direction,
    entering,
    leaving,
  );
  if (!travel) {
    return staticSlot;
  }

  const widths = slotWidths(entering, leaving, contentWidth);
  const state = slotState(entering, leaving);
  const duration = odometerWheelSeconds(travel.steps);

  return (
    <motion.span
      data-odometer-digit={state}
      data-direction={direction}
      style={{
        display: "inline-flex",
        alignItems: "baseline",
        // The digit window extends 0.25em above and below this box through
        // its negative margins. The matching padding moves the overflow
        // clip out to the window bounds, where the mask is fully
        // transparent, and the negative margins cancel the padding in
        // layout, so the line box and baseline stay unchanged.
        padding: "0.25em 0",
        margin: "-0.25em 0",
        overflow: "hidden",
        ...widths.style,
      }}
      animate={widths.animate}
      transition={{ ...odometerRoll, delay }}
    >
      <span
        ref={contentRef}
        style={{
          display: "inline-flex",
          alignItems: "baseline",
          whiteSpace: "nowrap",
          flexShrink: 0,
        }}
      >
        <span data-odometer-window="true" style={digitWindow}>
          <motion.span
            key={`${fromDigit}-${toDigit}`}
            style={digitStrip}
            initial={{
              y: em(travel.startCells * cellEm),
            }}
            animate={{
              y: em(travel.targetCells * cellEm),
              // Keyframed so the blur starts with the delayed movement
              // instead of sitting blurred at rest during the stagger
              // wait. The envelope spans the same step-scaled duration
              // as the travel, so it peaks mid-roll and is sharp at
              // both ends.
              filter: ["blur(0px)", `blur(${odometer.blurPx}px)`, "blur(0px)"],
            }}
            transition={{
              y: { duration, ease: odometerWheelEase, delay },
              filter: { duration, ease: easeOutCubic, delay },
            }}
          >
            {travel.strip.map((glyph, index) => (
              <span key={`${glyph}-${index}`} style={digitCell}>
                {glyph}
              </span>
            ))}
          </motion.span>
        </span>
        {separatorNode}
      </span>
    </motion.span>
  );
};

/**
 * Odometer-style number for the Home metrics. Each changed digit position owns
 * a vertical wheel and rolls in the direction the value moved. Settled digits
 * render in the same window boxes as rolling ones, so the commit that follows
 * a roll changes no geometry. The visible wheels are hidden from assistive
 * technology; the settled formatted value is exposed once as plain text, so
 * no intermediate value is announced.
 */
export const RollingNumber = ({
  from,
  to,
  format,
  placeholder = "--",
}: RollingNumberProps) => {
  const reduceMotion = useReducedMotion();
  const digitGlyphs = useMemo(
    () => Array.from({ length: 10 }, (_, digit) => format(digit)),
    [format],
  );
  const isDigit = useMemo(() => {
    const set = new Set(digitGlyphs);
    return (char: string) => set.has(char);
  }, [digitGlyphs]);

  if (reduceMotion || to === null || !Number.isFinite(to) || to < 0) {
    return <span>{to === null ? placeholder : format(to)}</span>;
  }

  const toDigits = splitDigits(format(to), isDigit);
  if (toDigits.length === 0) {
    return <span>{format(to)}</span>;
  }

  const settled =
    from === null || !Number.isFinite(from) || from < 0 || from === to;
  const fromDigits = settled ? toDigits : splitDigits(format(from), isDigit);
  const places = Math.max(fromDigits.length, toDigits.length);
  const separators = splitSeparators(
    format(10 ** Math.max(0, places - 1)),
    isDigit,
  );
  const direction: Direction = !settled && to > from ? "up" : "down";

  const groups: (DigitGroup & { delay: number })[] = separators.map(
    (separator, index) => {
      const place = places - 1 - index;
      const fromDigit = fromDigits[fromDigits.length - 1 - place] ?? null;
      const toDigit = toDigits[toDigits.length - 1 - place] ?? null;
      return { place, fromDigit, toDigit, separator, delay: 0 };
    },
  );
  const changedCount = groups.filter(
    (group) => group.fromDigit !== group.toDigit,
  ).length;
  let changedIndex = 0;
  for (const group of groups) {
    if (group.fromDigit === group.toDigit) continue;
    group.delay = (changedCount - 1 - changedIndex++) * odometer.staggerSeconds;
  }

  return (
    <span
      data-testid="rolling-number"
      style={{
        display: "inline-flex",
        alignItems: "baseline",
        fontVariantNumeric: "tabular-nums",
      }}
    >
      <Box
        component="span"
        aria-hidden="true"
        sx={{ display: "inline-flex", alignItems: "baseline" }}
      >
        {groups.map((group) => (
          <DigitSlot
            key={group.place}
            glyphs={digitGlyphs}
            fromDigit={group.fromDigit}
            toDigit={group.toDigit}
            direction={direction}
            delay={group.delay}
            separator={group.separator}
          />
        ))}
      </Box>
      <Box
        component="span"
        data-testid="rolling-number-accessible"
        sx={visuallyHidden}
      >
        {format(to)}
      </Box>
    </span>
  );
};
