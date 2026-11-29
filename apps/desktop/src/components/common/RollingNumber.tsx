import { Box } from "@mui/material";
import { motion, useReducedMotion } from "framer-motion";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { visuallyHidden } from "../../styles/a11y";
import { odometer, odometerRoll } from "../../styles/motion";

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
 * same direction instead of snapping back.
 */
type DigitSlotProps = {
  glyphs: string[];
  fromDigit: string | null;
  toDigit: string | null;
  direction: Direction;
  delay: number;
  separator: string;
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

  const staticDigit = (
    <span data-odometer-digit="static">
      {toDigit ?? fromDigit}
      {separator}
    </span>
  );

  if (!entering && !leaving && !rolling) {
    return staticDigit;
  }

  const fromIndex = fromDigit === null ? -1 : glyphs.indexOf(fromDigit);
  const toIndex = toDigit === null ? -1 : glyphs.indexOf(toDigit);
  if (rolling && (fromIndex < 0 || toIndex < 0)) {
    return staticDigit;
  }

  let strip: string[];
  let targetY: string;
  let startY: string;

  if (entering) {
    strip = [toDigit ?? ""];
    startY = direction === "up" ? "100%" : "-100%";
    targetY = "0%";
  } else if (leaving) {
    strip = [fromDigit ?? ""];
    startY = "0%";
    targetY = direction === "up" ? "-100%" : "100%";
  } else {
    const steps =
      direction === "up"
        ? (toIndex - fromIndex + 10) % 10
        : (fromIndex - toIndex + 10) % 10;
    const travel = steps === 0 ? 1 : steps;
    strip = Array.from({ length: travel + 1 }, (_, index) =>
      direction === "up"
        ? glyphs[(fromIndex + index) % 10]
        : glyphs[(fromIndex - index + 10) % 10],
    );
    startY = "0%";
    targetY = `-${(travel / (travel + 1)) * 100}%`;
  }

  const widthStyle = entering
    ? { width: 0 }
    : leaving
      ? { width: contentWidth ?? "1ch" }
      : {};
  const widthAnimate = entering
    ? { width: contentWidth ?? "1ch" }
    : leaving
      ? { width: 0 }
      : undefined;

  const state = entering ? "entering" : leaving ? "leaving" : "rolling";

  return (
    <motion.span
      data-odometer-digit={state}
      data-direction={direction}
      style={{
        display: "inline-flex",
        alignItems: "baseline",
        overflow: "hidden",
        ...widthStyle,
      }}
      animate={widthAnimate}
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
        <span
          aria-hidden="true"
          style={{
            display: "inline-flex",
            alignItems: "baseline",
            overflow: "hidden",
            height: "1em",
            width: "1ch",
          }}
        >
          <motion.span
            style={{ display: "block" }}
            initial={{ y: startY }}
            animate={{ y: targetY }}
            transition={{ ...odometerRoll, delay }}
          >
            {strip.map((glyph, index) => (
              <span
                key={`${glyph}-${index}`}
                style={{ display: "block", height: "1em", lineHeight: 1 }}
              >
                {glyph}
              </span>
            ))}
          </motion.span>
        </span>
        {separator ? <span>{separator}</span> : null}
      </span>
    </motion.span>
  );
};

/**
 * Odometer-style number for the Home metrics. Each changed digit position owns
 * a vertical wheel and rolls in the direction the value moved. The visible
 * wheels are hidden from assistive technology; the settled formatted value is
 * exposed once as plain text, so no intermediate value is announced.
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

  const canRoll =
    !reduceMotion &&
    from !== null &&
    to !== null &&
    from !== to &&
    from >= 0 &&
    to >= 0;

  if (!canRoll) {
    return <span>{to === null ? placeholder : format(to)}</span>;
  }

  const fromDigits = splitDigits(format(from), isDigit);
  const toDigits = splitDigits(format(to), isDigit);
  const places = Math.max(fromDigits.length, toDigits.length);
  const separators = splitSeparators(
    format(10 ** Math.max(0, places - 1)),
    isDigit,
  );
  const direction: Direction = to > from ? "up" : "down";

  let changedIndex = 0;
  const groups: (DigitGroup & { delay: number })[] = separators.map(
    (separator, index) => {
      const place = places - 1 - index;
      const fromDigit = fromDigits[fromDigits.length - 1 - place] ?? null;
      const toDigit = toDigits[toDigits.length - 1 - place] ?? null;
      const changes = fromDigit !== toDigit;
      return {
        place,
        fromDigit,
        toDigit,
        separator,
        delay: changes ? changedIndex++ * odometer.staggerSeconds : 0,
      };
    },
  );

  return (
    <span
      data-testid="rolling-number"
      style={{ display: "inline-flex", alignItems: "baseline" }}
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
