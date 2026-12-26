import { Box, Button, Typography, type TypographyProps } from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { FormattedMessage } from "react-intl";
import {
  defaultClampStyles,
  resolveHiddenTypographySx,
  resolveTypographySx,
  toggleButtonSx,
  type OverlaySurface,
  type ToggleStyleOptions,
} from "./typography-with-more.styles";

type TypographyWithMoreProps = TypographyProps & {
  maxLines?: number;
  initiallyExpanded?: boolean;
  moreLabel?: ReactNode;
  lessLabel?: ReactNode;
  fontSize?: number | string;
  lineHeight?: number | string;
  clampPaddingRight?: number | string;
  inlineToggleRight?: number | string;
  /** Surface the clamp sits on; the inline toggle's mask paints it. */
  overlaySurface?: OverlaySurface;
  /**
   * Where the expansion toggle sits. `inline` overlays it on the clamp line
   * (default, unchanged behaviour); `block` renders it as a quiet chip on its
   * own row below the text in both clamped and expanded states, so it can
   * never collide with the content it reveals.
   */
  togglePlacement?: "inline" | "block";
  /** Controlled expansion; pair with `onExpandedChange`. */
  expanded?: boolean;
  /** Called with the next expansion state (controlled and uncontrolled). */
  onExpandedChange?: (expanded: boolean) => void;
  /** Notified when the overflow measurement flips. */
  onOverflowChange?: (overflowing: boolean) => void;
  /** Suppress the built-in toggle(s) so the caller can render its own. */
  hideToggle?: boolean;
};

type MoreToggleProps = ToggleStyleOptions & {
  expanded: boolean;
  moreLabel: ReactNode;
  lessLabel: ReactNode;
  onToggle: () => void;
};

const MoreToggle = ({
  expanded,
  moreLabel,
  lessLabel,
  onToggle,
  ...styleOptions
}: MoreToggleProps) => (
  <Button
    size="small"
    variant="text"
    onClick={onToggle}
    sx={toggleButtonSx(styleOptions)}
  >
    {expanded ? lessLabel : moreLabel}
  </Button>
);

const MoreToggleSlot = ({
  show,
  ...toggle
}: MoreToggleProps & { show: boolean }) =>
  show ? <MoreToggle {...toggle} /> : null;

/** Tracks whether the unclamped text is taller than its clamp. */
const useOverflowMeasurement = (
  maxLines: number,
  hiddenTypographyRef: RefObject<HTMLElement | null>,
  containerRef: RefObject<HTMLDivElement | null>,
): { isOverflowing: boolean; measureOverflow: () => void } => {
  const [isOverflowing, setIsOverflowing] = useState(false);

  const measureOverflow = useCallback(() => {
    if (typeof window === "undefined" || !hiddenTypographyRef.current) {
      setIsOverflowing(false);
      return;
    }

    const hiddenNode = hiddenTypographyRef.current;
    const computedStyles = window.getComputedStyle(hiddenNode);
    const lineHeight = parseFloat(computedStyles.lineHeight || "0");

    if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
      setIsOverflowing(false);
      return;
    }

    const collapsedHeight = lineHeight * maxLines;
    const fullHeight = hiddenNode.scrollHeight;
    setIsOverflowing(fullHeight - collapsedHeight > 1);
  }, [maxLines, hiddenTypographyRef]);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") {
      measureOverflow();
      return;
    }

    const hiddenNode = hiddenTypographyRef.current;
    const containerNode = containerRef.current;
    if (!hiddenNode && !containerNode) {
      measureOverflow();
      return;
    }

    const observer = new ResizeObserver(() => measureOverflow());
    if (hiddenNode) {
      observer.observe(hiddenNode);
    }
    if (containerNode) {
      observer.observe(containerNode);
    }
    measureOverflow();

    return () => {
      observer.disconnect();
    };
  }, [measureOverflow, hiddenTypographyRef, containerRef]);

  return { isOverflowing, measureOverflow };
};

/** Controlled/uncontrolled expansion, with latest-callback notification. */
const useControlledExpansion = ({
  controlledExpanded,
  initiallyExpanded,
  onExpandedChange,
}: {
  controlledExpanded: boolean | undefined;
  initiallyExpanded: boolean;
  onExpandedChange: ((expanded: boolean) => void) | undefined;
}): { expanded: boolean; toggleExpanded: () => void } => {
  const [internalExpanded, setInternalExpanded] = useState(initiallyExpanded);
  // Always notify through the latest callback so the effect below never has
  // to resubscribe on a parent's inline closure identity.
  const onExpandedChangeRef = useRef(onExpandedChange);
  useEffect(() => {
    onExpandedChangeRef.current = onExpandedChange;
  }, [onExpandedChange]);
  const expanded = controlledExpanded ?? internalExpanded;
  const setExpanded = (next: boolean | ((prev: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(expanded) : next;
    if (controlledExpanded === undefined) {
      setInternalExpanded(value);
    }
    onExpandedChangeRef.current?.(value);
  };
  const toggleExpanded = () => setExpanded((prev) => !prev);
  return { expanded, toggleExpanded };
};

type TypographyWithMoreState = {
  containerRef: RefObject<HTMLDivElement | null>;
  hiddenTypographyRef: RefObject<HTMLElement | null>;
  expanded: boolean;
  toggleExpanded: () => void;
  typographySx: TypographyProps["sx"];
  hiddenTypographySx: TypographyProps["sx"];
  showInlineToggle: boolean;
  showBlockToggle: boolean;
};

/** Clamp state, overflow measurement and both `sx` payloads for the surface. */
const useTypographyWithMore = ({
  maxLines,
  initiallyExpanded,
  children,
  sx,
  clampPaddingRight,
  inlineToggleRight,
  togglePlacement,
  controlledExpanded,
  onExpandedChange,
  onOverflowChange,
}: {
  maxLines: number;
  initiallyExpanded: boolean;
  children: ReactNode;
  sx: TypographyProps["sx"];
  clampPaddingRight: number | string | undefined;
  inlineToggleRight: number | string | undefined;
  togglePlacement: "inline" | "block";
  controlledExpanded: boolean | undefined;
  onExpandedChange: ((expanded: boolean) => void) | undefined;
  onOverflowChange: ((overflowing: boolean) => void) | undefined;
}): TypographyWithMoreState => {
  const { expanded, toggleExpanded } = useControlledExpansion({
    controlledExpanded,
    initiallyExpanded,
    onExpandedChange,
  });
  const hiddenTypographyRef = useRef<HTMLElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const { isOverflowing, measureOverflow } = useOverflowMeasurement(
    maxLines,
    hiddenTypographyRef,
    containerRef,
  );

  const onOverflowChangeRef = useRef(onOverflowChange);
  useEffect(() => {
    onOverflowChangeRef.current = onOverflowChange;
  }, [onOverflowChange]);
  useEffect(() => {
    onOverflowChangeRef.current?.(isOverflowing);
  }, [isOverflowing]);

  const clampStyles = useMemo(() => defaultClampStyles(maxLines), [maxLines]);
  const shouldClamp = isOverflowing && !expanded;

  useEffect(() => {
    measureOverflow();
  }, [measureOverflow, children]);

  const typographySx = useMemo(
    () =>
      resolveTypographySx({
        clampStyles,
        shouldClamp,
        sx,
        clampPaddingRight,
        inlineToggleRight,
      }),
    [clampPaddingRight, clampStyles, inlineToggleRight, shouldClamp, sx],
  );
  const hiddenTypographySx = useMemo(
    () => resolveHiddenTypographySx(clampPaddingRight, inlineToggleRight, sx),
    [clampPaddingRight, inlineToggleRight, sx],
  );

  return {
    containerRef,
    hiddenTypographyRef,
    expanded,
    toggleExpanded,
    typographySx,
    hiddenTypographySx,
    showInlineToggle:
      togglePlacement === "inline" && isOverflowing && shouldClamp,
    showBlockToggle:
      isOverflowing && (togglePlacement === "block" || !shouldClamp),
  };
};

type ToggleRendererProps = {
  hidden: boolean;
  variant: "inline" | "block";
  show: boolean;
  options: ToggleStyleOptions;
  expanded: boolean;
  moreLabel: ReactNode;
  lessLabel: ReactNode;
  onToggle: () => void;
};

const ToggleRenderer = ({
  hidden,
  variant,
  show,
  options,
  expanded,
  moreLabel,
  lessLabel,
  onToggle,
}: ToggleRendererProps) => {
  if (hidden || !show) {
    return null;
  }
  return (
    <MoreToggleSlot
      {...options}
      inline={variant === "inline"}
      show={show}
      expanded={expanded}
      moreLabel={moreLabel}
      lessLabel={lessLabel}
      onToggle={onToggle}
    />
  );
};

export function TypographyWithMore({
  children,
  maxLines = 3,
  initiallyExpanded = false,
  moreLabel = <FormattedMessage defaultMessage="Show more" />,
  lessLabel = <FormattedMessage defaultMessage="Show less" />,
  sx,
  fontSize,
  lineHeight,
  clampPaddingRight,
  inlineToggleRight,
  overlaySurface,
  togglePlacement = "inline",
  expanded: controlledExpanded,
  onExpandedChange,
  onOverflowChange,
  hideToggle = false,
  ...typographyProps
}: TypographyWithMoreProps) {
  const state = useTypographyWithMore({
    maxLines,
    initiallyExpanded,
    children,
    sx,
    clampPaddingRight,
    inlineToggleRight,
    togglePlacement,
    controlledExpanded,
    onExpandedChange,
    onOverflowChange,
  });
  const toggleOptions: ToggleStyleOptions = {
    inline: false,
    fontSize,
    lineHeight,
    inlineToggleRight,
    variant: typographyProps.variant,
    overlaySurface,
  };

  return (
    <Box>
      <Box
        ref={state.containerRef}
        sx={{
          position: "relative",
          containerName: "typography-with-more",
          containerType: "inline-size",
        }}
      >
        <Typography {...typographyProps} sx={state.typographySx}>
          {children}
        </Typography>

        <ToggleRenderer
          hidden={hideToggle || togglePlacement !== "inline"}
          variant="inline"
          options={toggleOptions}
          show={state.showInlineToggle}
          expanded={state.expanded}
          moreLabel={moreLabel}
          lessLabel={lessLabel}
          onToggle={state.toggleExpanded}
        />

        <Box
          sx={{
            visibility: "hidden",
            position: "absolute",
            pointerEvents: "none",
            zIndex: -1,
            left: 0,
            right: 0,
            width: "100%",
            display: "block",
          }}
        >
          <Typography
            {...typographyProps}
            ref={state.hiddenTypographyRef}
            aria-hidden
            sx={state.hiddenTypographySx}
          >
            {children}
          </Typography>
        </Box>
      </Box>
      <ToggleRenderer
        hidden={hideToggle}
        variant="block"
        options={toggleOptions}
        show={state.showBlockToggle}
        expanded={state.expanded}
        moreLabel={moreLabel}
        lessLabel={lessLabel}
        onToggle={state.toggleExpanded}
      />
    </Box>
  );
}
