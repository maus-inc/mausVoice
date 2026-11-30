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
  odometer,
  odometerRoll,
  odometerWheelSeconds,
  odometerWheelSpring,
} from "../../styles/motion";

const digitBox: CSSProperties = {
  display: "inline-flex",
  alignItems: "baseline",
  overflow: "hidden",
  height: "1em",
  width: "1ch",
};

const glyphBox: CSSProperties = {
  display: "block",
  height: "1em",
  lineHeight: 1,
};

const separatorBox: CSSProperties = {
  display: "inline-flex",
  alignItems: "baseline",
  height: "1em",
  lineHeight: 1,
};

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

type Travel = {
  strip: string[];
  startY: string;
  targetY: string;
  steps: number;
};

const enterTravel = (toDigit: string, direction: Direction): Travel => ({
  strip: [toDigit],
  startY: direction === "up" ? "100%" : "-100%",
  targetY: "0%",
  steps: 1,
});

const leaveTravel = (fromDigit: string, direction: Direction): Travel => ({
  strip: [fromDigit],
  startY: "0%",
  targetY: direction === "up" ? "-100%" : "100%",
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
  const travel = (distance / (distance + 1)) * 100;
  if (direction === "down") {
    // Target first so the lower digit enters from above and the wheel turns
    // downward with the value.
    return {
      strip: Array.from(
        { length: distance + 1 },
        (_, index) => glyphs[(toIndex + index) % 10],
      ),
      startY: `-${travel}%`,
      targetY: "0%",
      steps: distance,
    };
  }
  const strip = Array.from(
    { length: distance + 1 },
    (_, index) => glyphs[(fromIndex + index) % 10],
  );
  return { strip, startY: "0%", targetY: `-${travel}%`, steps: distance };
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

const slotWidths = (
  entering: boolean,
  leaving: boolean,
  contentWidth: number | null,
) => {
  if (entering) {
    return {
      style: { width: 0 },
      animate: { width: contentWidth ?? "1ch" },
    };
  }
  if (leaving) {
    return {
      style: { width: contentWidth ?? "1ch" },
      animate: { width: 0 },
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

  const staticDigit = (
    <span
      data-odometer-digit="static"
      style={{ display: "inline-flex", alignItems: "baseline" }}
    >
      <span style={digitBox}>
        <span style={glyphBox}>{toDigit ?? fromDigit}</span>
      </span>
      {separator ? <span style={separatorBox}>{separator}</span> : null}
    </span>
  );

  if (!entering && !leaving && !rolling) {
    return staticDigit;
  }

  const travel = travelFor(
    glyphs,
    fromDigit,
    toDigit,
    direction,
    entering,
    leaving,
  );
  if (!travel) return staticDigit;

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
        <span aria-hidden="true" style={digitBox}>
          <motion.span
            key={`${fromDigit}-${toDigit}`}
            style={{ display: "block" }}
            initial={{ y: travel.startY }}
            animate={{ y: travel.targetY }}
            transition={{
              ...odometerWheelSpring,
              visualDuration: duration,
              delay,
            }}
          >
            {travel.strip.map((glyph, index) => (
              <span key={`${glyph}-${index}`} style={glyphBox}>
                {glyph}
              </span>
            ))}
          </motion.span>
        </span>
        {separator ? <span style={separatorBox}>{separator}</span> : null}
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
