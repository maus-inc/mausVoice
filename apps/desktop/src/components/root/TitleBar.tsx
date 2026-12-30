import { Box, Stack, Tooltip } from "@mui/material";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { useIntl } from "react-intl";
import { showErrorSnackbar } from "../../actions/app.actions";
import { useIsDarkMode } from "../../hooks/color-scheme.hooks";
import {
  captionButtonActive,
  captionButtonGlyph,
  captionButtonGlyphHover,
  captionButtonHover,
  captionCloseActive,
  captionCloseGlyph,
  captionCloseHover,
  chromeWash,
} from "../../styles/palette";
import { tooltipOpenDelayMs } from "../../styles/motion";
import { hairline, titleBarShadow } from "../../styles/shadows";
import { LAYERS } from "../../styles/layers";
import { hasNativeWindow, isTauriRuntime } from "../../utils/env.utils";
import { getPlatform, type Platform } from "../../utils/platform.utils";
import { LogoWithText } from "../common/LogoWithText";
import { ThemeModeToggle } from "./ThemeModeToggle";
import { CaptionGlyph, type CaptionGlyphName } from "./CaptionGlyphs";
import {
  CAPTION_CELL_SIZE,
  isCompactWidth,
  isWordmarkHidden,
  MAC_TRAFFIC_LIGHT_INSET,
  MIN_DRAG_REGION_WIDTH,
  TITLE_BAR_HEIGHT,
  TITLE_BAR_INSET_VAR,
  titleBarChrome,
  type TitleBarChrome,
} from "./titleBarGeometry";
import {
  type CaptionCellState,
  useMaximizeHitRect,
  useNativeMaximizeButton,
} from "./useNativeCaptionButton";
import { type TitleBarDragHandlers, useWindowDrag } from "./useWindowDrag";
import { WindowResizeHandles } from "./WindowResizeHandles";

type WindowSize = { width: number; height: number };

const hasPositiveDimensions = (size: WindowSize | undefined): boolean => {
  if (size === undefined) return true;
  return size.width > 0 && size.height > 0;
};

const readWindowSize = (
  win: ReturnType<typeof getCurrentWindow>,
): Promise<WindowSize> =>
  typeof win.innerSize === "function" ? win.innerSize() : win.outerSize();

const readWindowMinimized = (
  win: ReturnType<typeof getCurrentWindow>,
): Promise<boolean> =>
  typeof win.isMinimized === "function"
    ? win.isMinimized()
    : Promise.resolve(false);

const isActiveTicket = (
  canceled: boolean,
  current: number,
  latest: number,
): boolean => !canceled && current === latest;

const shouldApplySize = (minimized: boolean, size: WindowSize): boolean =>
  !minimized && hasPositiveDimensions(size);

/**
 * Upper bound (ms) for suppressing contradictory `isMaximized()` reads emitted
 * by intermediate `onResized` frames during macOS AppKit `setFrame:animate:YES`
 * (~150-250ms) and GTK async `window-state-event` transitions, while expiring
 * quickly enough to reflect a subsequent window-manager unmaximize.
 */
const PENDING_MAXIMIZE_TTL_MS = 500;

interface PendingMaximized {
  value: boolean;
  expiresAt: number;
}

const createPendingMaximized = (value: boolean): PendingMaximized => ({
  value,
  expiresAt: Date.now() + PENDING_MAXIMIZE_TTL_MS,
});

const isActivePendingMaximized = (
  pending: PendingMaximized | null,
  now: number,
): pending is PendingMaximized => pending !== null && now < pending.expiresAt;

const shouldIgnoreMeasuredMaximized = (
  pendingRef: React.MutableRefObject<PendingMaximized | null>,
  measured: boolean,
): boolean => {
  const pending = pendingRef.current;
  if (!isActivePendingMaximized(pending, Date.now())) {
    pendingRef.current = null;
    return false;
  }
  if (pending.value === measured) {
    pendingRef.current = null;
    return false;
  }
  return true;
};

const toLogicalWidth = (physicalWidth: number, scale: number): number =>
  physicalWidth / (scale || 1);

/**
 * The plugin reports the platform from a compile-time constant that a browser
 * does not have, so the read is guarded rather than gated on the Tauri runtime
 * probe. The preview substitutes the plugin, which lets it render any
 * platform's chrome instead of falling back to the default one.
 */
const resolveTitleBarPlatform = (): Platform => {
  try {
    return getPlatform();
  } catch {
    return "unknown";
  }
};

/**
 * Releases a Tauri event listener whether cleanup ran before or after the
 * async `listen` promise resolved.
 */
const bindAsyncUnlisten = (
  subscription: Promise<() => void>,
): { isCanceled: () => boolean; release: () => void } => {
  let canceled = false;
  let unlisten: (() => void) | undefined;
  subscription
    .then((fn) => {
      if (canceled) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch(() => undefined);
  return {
    isCanceled: () => canceled,
    release: () => {
      canceled = true;
      unlisten?.();
    },
  };
};

/**
 * One `onResized` subscription carrying the maximized flag, compact chrome
 * spacing, and wordmark visibility.
 *
 * These used to be two hooks each registering `win.onResized`, so every tick of
 * a resize drag issued three IPC calls for two pieces of state that change in
 * the same event. Sharing the listener also means sharing the sequence guard,
 * which is what keeps a slow earlier tick from overwriting a newer reading --
 * the responses to a burst of resize events are unordered, so "last write wins"
 * is not the same as "newest measurement wins".
 *
 * Returns the maximized flag, an optimistic setter, the synchronous maximized
 * ref, the pending unconfirmed maximize ref, whether control spacing/buttons
 * render compact, whether the wordmark must hide for lack of space, and a ref
 * for the bar's own container, which a second effect measures with a
 * `ResizeObserver` outside Tauri so a plain browser host still exercises
 * `compact`/`hideWordmark`.
 */
const useWindowMetrics = (platform: Platform) => {
  const [maximized, setMaximized] = useState(false);
  const [compact, setCompact] = useState(false);
  const [hideWordmark, setHideWordmark] = useState(false);
  // Separate monotonic tickets for width vs. maximized state so an optimistic
  // maximize toggle guards `setMaximized` against stale pre-click measurements
  // without discarding the latest width measurement for `setCompact`.
  const sizeTicketRef = useRef(0);
  const maxTicketRef = useRef(0);
  // `undefined` until the first measurement lands. A plain `false` initial
  // value is indistinguishable from a measured "not maximized", so a press that
  // arrives before that first read resolves would treat a maximized window as
  // restored and hand it straight to the OS move loop, which restores it at its
  // saved rectangle instead of under the pointer.
  const maximizedRef = useRef<boolean | undefined>(undefined);
  const pendingMaximizedRef = useRef<PendingMaximized | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const applyMaximized = useCallback((value: boolean) => {
    maxTicketRef.current += 1;
    pendingMaximizedRef.current = createPendingMaximized(value);
    maximizedRef.current = value;
    setMaximized(value);
  }, []);

  useEffect(() => {
    if (!hasNativeWindow()) return;
    let canceled = false;
    const win = getCurrentWindow();

    const applyMeasuredSize = (
      ticket: number,
      minimizedNow: boolean,
      size: WindowSize,
      scale: number,
    ) => {
      const active = isActiveTicket(canceled, ticket, sizeTicketRef.current);
      if (!active || !shouldApplySize(minimizedNow, size)) return;
      const logicalWidth = toLogicalWidth(size.width, scale);
      setCompact(isCompactWidth(logicalWidth, platform));
      setHideWordmark(isWordmarkHidden(logicalWidth, platform));
    };

    const applyMeasuredMaximized = (
      ticket: number,
      minimizedNow: boolean,
      maximizedNow: boolean,
    ) => {
      const active = isActiveTicket(canceled, ticket, maxTicketRef.current);
      if (
        !active ||
        minimizedNow ||
        shouldIgnoreMeasuredMaximized(pendingMaximizedRef, maximizedNow)
      ) {
        return;
      }
      maximizedRef.current = maximizedNow;
      setMaximized(maximizedNow);
    };

    const read = async (event?: { payload?: WindowSize }) => {
      // On Windows (`WM_SIZE` `SIZE_MINIMIZED`), `tao` emits `Resized(0, 0)`
      // and clears `WindowFlags::MAXIMIZED`, while `outerSize()` (`GetWindowRect`)
      // reports the 160x28 iconic taskbar slot. Ignoring zero-dimension resize
      // payloads and minimized windows keeps the bar from flipping to compact
      // or losing its maximized state while minimized.
      if (!hasPositiveDimensions(event?.payload)) return;
      const sizeTicket = ++sizeTicketRef.current;
      const maxTicket = ++maxTicketRef.current;
      try {
        // Prefer `innerSize()` over `outerSize()`: on an undecorated window the
        // webview fills the client area, whereas `outerSize()` on Linux (`tao`
        // 0.34.8) initializes from `root_origin()` and lags `configure-event`
        // via asynchronous `frame_extents()`, and on Windows includes the
        // invisible DWM shadow border and returns 160x28 when minimized.
        const [size, maximizedNow, minimizedNow, scale] = await Promise.all([
          readWindowSize(win),
          win.isMaximized(),
          readWindowMinimized(win),
          win.scaleFactor(),
        ]);
        applyMeasuredSize(sizeTicket, minimizedNow, size, scale);
        applyMeasuredMaximized(maxTicket, minimizedNow, maximizedNow);
      } catch {
        /* the window went away mid-measurement; the next tick re-reads */
      }
    };
    read().catch(() => undefined);

    const listener = bindAsyncUnlisten(win.onResized(read));
    return () => {
      canceled = true;
      listener.release();
    };
  }, [platform]);

  // A host without a window has nothing to subscribe to:
  // `getCurrentWindow().onResized` is unavailable, so the effect above exits
  // immediately and `compact`/`hideWordmark` would otherwise stay at their
  // roomy defaults forever. The preview is such a host, because it installs the
  // invoke seam over a fake internals object. Measuring the bar's own rendered
  // container instead keeps `apps/preview`'s demo states, and every other
  // render of this component without a window, exercising the same thresholds
  // a real window resize would.
  useEffect(() => {
    if (hasNativeWindow()) return;
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const applyWidth = (width: number) => {
      setCompact(isCompactWidth(width, platform));
      setHideWordmark(isWordmarkHidden(width, platform));
    };
    // A width of 0 means layout has not run yet, not that the bar is
    // genuinely zero-wide: applying it here would be indistinguishable from
    // a real measurement to `isCompactWidth`/`isWordmarkHidden`. Skipping it
    // keeps the roomy initial render (the state's own default) until
    // `ResizeObserver`'s mandatory first callback reports the laid-out size.
    const initialWidth = node.getBoundingClientRect().width;
    if (initialWidth > 0) applyWidth(initialWidth);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      // `contentRect` excludes padding, and `compact` narrows the bar's own
      // horizontal padding, so a content-box read flips the state back at the
      // width band equal to that difference. The border box is the same in both
      // states, and it matches the initial read above.
      const width =
        entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      if (width > 0) applyWidth(width);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [platform]);

  // Storing discrete booleans rather than raw width means a resize drag
  // re-renders the bar only when a threshold is crossed, not on every tick.
  // An unknown window size reads as roomy with the wordmark visible.
  //
  // The setter is handed back so a caption-button click can update the flag
  // optimistically, without the bar waiting for the next resize event to
  // confirm what the window just did.
  return [
    maximized,
    applyMaximized,
    maximizedRef,
    pendingMaximizedRef,
    compact,
    hideWordmark,
    containerRef,
  ] as const;
};

const useWindowFocused = () => {
  const [focused, setFocused] = useState(true);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    let receivedFocusEvent = false;
    const listener = bindAsyncUnlisten(
      win.onFocusChanged(({ payload }) => {
        receivedFocusEvent = true;
        if (!listener.isCanceled()) setFocused(payload);
      }),
    );
    win
      .isFocused()
      .then((value) => {
        // The initial snapshot can arrive after a newer native event.
        if (!listener.isCanceled() && !receivedFocusEvent) setFocused(value);
      })
      .catch(() => undefined);
    return listener.release;
  }, []);

  return focused;
};

type WindowControlHandler = () => void | Promise<void>;

const runWindowControl = async (
  operation: () => Promise<void>,
): Promise<void> => {
  try {
    await operation();
  } catch (error) {
    showErrorSnackbar(error);
  }
};

const useWindowControls = (
  applyMaximized: (value: boolean) => void,
  maximizedRef: React.MutableRefObject<boolean | undefined>,
  pendingMaximizedRef: React.MutableRefObject<PendingMaximized | null>,
) => {
  const togglePendingRef = useRef(false);

  const minimize = useCallback(
    () =>
      runWindowControl(async () => {
        if (!isTauriRuntime()) return;
        await getCurrentWindow().minimize();
      }),
    [],
  );

  const toggleMax = useCallback(() => {
    if (!isTauriRuntime() || togglePendingRef.current) return;
    const win = getCurrentWindow();
    const previous = maximizedRef.current;
    // An unmeasured window toggles as if it were not maximized; the read that
    // lands next corrects the flag either way.
    const next = !previous;
    togglePendingRef.current = true;
    maximizedRef.current = next;
    pendingMaximizedRef.current = createPendingMaximized(next);
    (next ? win.maximize() : win.unmaximize())
      .then(() => {
        applyMaximized(next);
      })
      .catch((error: unknown) => {
        pendingMaximizedRef.current = null;
        maximizedRef.current = previous;
        showErrorSnackbar(error);
      })
      .finally(() => {
        togglePendingRef.current = false;
      });
  }, [applyMaximized, maximizedRef, pendingMaximizedRef]);

  const close = useCallback(
    () =>
      runWindowControl(async () => {
        if (!isTauriRuntime()) return;
        await getCurrentWindow().close();
      }),
    [],
  );

  return { minimize, toggleMax, close };
};

/**
 * Fill for the minimize and maximize cells, hover and press.
 *
 * Both resolve through one factory, so a change to the neutral wash moves both
 * and the pair can never drift apart. Close is deliberately not part of it: it
 * carries the platform's own red. Painting all three the same neutral wash is
 * what made the cluster read as three identical, unlabelled targets.
 */
const neutralCaptionFill = (dark: boolean, pressed: boolean): string => {
  const fills = pressed ? captionButtonActive : captionButtonHover;
  return dark ? fills.dark : fills.light;
};

const closeCaptionFill = (dark: boolean, pressed: boolean): string => {
  const fills = pressed ? captionCloseActive : captionCloseHover;
  return dark ? fills.dark : fills.light;
};

/**
 * The three caption cells, sized off one geometry source and coloured off two
 * fill factories.
 *
 * `state` is the pointer state the cell is in, which normally arrives from CSS
 * but on Windows arrives from the native hit-test overlay for the maximize
 * cell. Both paths have to reach the same paint, so the inline values and the
 * pseudo-class rules read the same two colours: `state` only decides which of
 * them applies before any pointer arrives.
 */
const captionCellSx = (
  dark: boolean,
  kind: "neutral" | "close",
  state: CaptionCellState,
) => {
  const fill = kind === "close" ? closeCaptionFill : neutralCaptionFill;
  const pressed = state === "pressed";
  const glyphTone = dark ? "dark" : "light";
  const restColour = captionButtonGlyph[glyphTone];
  const hoverColour =
    kind === "close" ? captionCloseGlyph : captionButtonGlyphHover[glyphTone];
  return {
    width: CAPTION_CELL_SIZE,
    height: CAPTION_CELL_SIZE,
    // Flush, square and full height. The fill has to reach the window edge and
    // the bar's own material has to be visible only in the strip below, which
    // is what the native Windows caption looks like.
    borderRadius: 0,
    border: "none",
    padding: 0,
    margin: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: state === "rest" ? "transparent" : fill(dark, pressed),
    color: state === "rest" ? restColour : hoverColour,
    // The transition reads the shared duration token rather than a literal
    // because the token collapses to 1ms under prefers-reduced-motion. No
    // transform is animated: a scaled glyph is resampled, and resampling is
    // exactly what makes a 2px stroke look soft at the moment it moves.
    transition:
      "background-color var(--duration-fast) ease, color var(--duration-fast) ease",
    "&:hover": {
      backgroundColor: fill(dark, false),
      color: hoverColour,
    },
    "&:active": {
      backgroundColor: fill(dark, true),
      color: hoverColour,
    },
    "&:focus-visible": {
      outline: "2px solid",
      outlineColor: "primary.main",
      outlineOffset: -2,
    },
  } as const;
};

type CaptionCellProps = {
  label: string;
  glyph: CaptionGlyphName;
  kind: "neutral" | "close";
  dark: boolean;
  state: CaptionCellState;
  onClick: WindowControlHandler;
  cellRef?: React.Ref<HTMLButtonElement>;
  /**
   * Set when the native overlay owns the pointer over this cell, which is what
   * lets the tooltip open from a hover event instead of a CSS hover. Left
   * undefined on a cell the renderer still hit-tests, where the `title`
   * attribute already shows the platform's own tooltip.
   */
  tooltipOpen?: boolean;
};

const CaptionCell = ({
  label,
  glyph,
  kind,
  dark,
  state,
  onClick,
  cellRef,
  tooltipOpen,
}: CaptionCellProps) => {
  const cell = (
    <Box
      component="button"
      type="button"
      ref={cellRef}
      aria-label={label}
      title={label}
      onClick={onClick}
      sx={captionCellSx(dark, kind, state)}
    >
      <CaptionGlyph name={glyph} />
    </Box>
  );
  if (tooltipOpen === undefined) return cell;
  return (
    <Tooltip
      title={label}
      open={tooltipOpen}
      disableHoverListener
      disableFocusListener
      disableTouchListener
      placement="bottom"
      arrow
    >
      {cell}
    </Tooltip>
  );
};

/**
 * `value` once it has held for `delayMs`, and `false` the moment it drops.
 * A hover that crosses the cell should not leave a label behind it, and the
 * platform shows its own caption tooltips after a pause, so the overlay cell
 * waits the same way instead of flashing.
 */
const useHeldFlag = (value: boolean, delayMs: number): boolean => {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!value) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return held;
};

/**
 * The tooltip state for the maximize cell, and `undefined` for a cell the
 * renderer still hit-tests. Only the overlay cell needs one: it sits under a
 * native child that takes the pointer the `title` attribute would need, so the
 * label has to follow the overlay's hover event instead.
 */
const useOverlayTooltip = (
  nativeCells: boolean,
  state: CaptionCellState,
): boolean | undefined => {
  const held = useHeldFlag(
    nativeCells && state === "hover",
    tooltipOpenDelayMs,
  );
  return nativeCells ? held : undefined;
};

type CaptionClusterProps = {
  dark: boolean;
  focused: boolean;
  minimizeLabel: string;
  maximizeLabel: string;
  closeLabel: string;
  maximizeState: CaptionCellState;
  maximizeCellRef: React.Ref<HTMLButtonElement>;
  /** Set while a native overlay owns the pointer over the maximize cell. */
  nativeCaptionCells: boolean;
  onMinimize: WindowControlHandler;
  onToggleMax: WindowControlHandler;
  onClose: WindowControlHandler;
};

/**
 * The right-hand window controls.
 *
 * Cells sit flush against each other and against the window edge, so the
 * cluster is 120px of full-height chrome rather than three floating targets.
 * The maximize cell is the one the native hit-test overlay sits over, which is
 * why it alone accepts a pointer state from outside CSS.
 */
const CaptionCluster = ({
  dark,
  focused,
  minimizeLabel,
  maximizeLabel,
  closeLabel,
  maximizeState,
  maximizeCellRef,
  nativeCaptionCells,
  onMinimize,
  onToggleMax,
  onClose,
}: CaptionClusterProps) => {
  const maximizeTooltipOpen = useOverlayTooltip(
    nativeCaptionCells,
    maximizeState,
  );
  return (
    <Stack
      direction="row"
      sx={{
        alignItems: "stretch",
        alignSelf: "stretch",
        flexShrink: 0,
        position: "relative",
        zIndex: 1,
        // Focus dimming rides the wrapper so the three dim as one group. There is
        // no second, per-button opacity: two multiplications made an unfocused
        // cluster dim to the point the glyphs stopped reading.
        opacity: focused ? 1 : 0.7,
      }}
    >
      <CaptionCell
        label={minimizeLabel}
        glyph="minimize"
        kind="neutral"
        dark={dark}
        state="rest"
        onClick={onMinimize}
      />
      <CaptionCell
        label={maximizeLabel}
        glyph="maximize"
        kind="neutral"
        dark={dark}
        state={maximizeState}
        onClick={onToggleMax}
        cellRef={maximizeCellRef}
        tooltipOpen={maximizeTooltipOpen}
      />
      <CaptionCell
        label={closeLabel}
        glyph="close"
        kind="close"
        dark={dark}
        state="rest"
        onClick={onClose}
      />
    </Stack>
  );
};

/**
 * Horizontal bar padding on each side.
 *
 * Caption cells sit flush against the right window edge (like native Windows
 * chrome, where the NorthEast resize grip overlaps the close cell's outer
 * corner), so only the left edge gets padding. macOS reserves the native
 * traffic lights' inset in the leading cluster instead of here, and Linux has
 * no bar chrome at all, so both edges keep the same padding.
 */
const titleBarInlinePadding = (
  chrome: TitleBarChrome,
  compact: boolean,
): { pl: number; pr: number } => {
  if (chrome.captionCells) {
    return { pl: compact ? 0.75 : 1, pr: 0 };
  }
  const inset = compact ? 1.25 : 1.5;
  if (chrome.reserveTrafficLights) {
    return { pl: 0, pr: inset };
  }
  return { pl: inset, pr: inset };
};

const titleBarSx = (
  dark: boolean,
  chrome: TitleBarChrome,
  compact: boolean,
) => {
  const { pl, pr } = titleBarInlinePadding(chrome, compact);
  return {
    height: TITLE_BAR_HEIGHT,
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    pl,
    pr,
    position: "relative",
    // Window chrome, so it paints above the dialog layer and below every
    // transient surface (menus, toasts, tooltips). See `styles/layers.ts`.
    zIndex: LAYERS.titleBar,
    // Same wash as the navigation rail, so the bar and the rail read as one
    // material. They share that paint but are not contiguous: the page header
    // sits between them, and the content area carries none of it.
    background: chromeWash,
    backdropFilter: "blur(18px) saturate(1.2)",
    WebkitBackdropFilter: "blur(18px) saturate(1.2)",
    borderBottom: dark ? hairline.dark(0.05) : hairline.light(0.06),
    boxShadow: dark ? titleBarShadow.dark : titleBarShadow.light,
  } as const;
};

/**
 * Left-cluster inset, mirroring the bar's own left padding one notch lighter
 * so the theme toggle sits closer to the window edge than the bar padding
 * alone would place it.
 */
const titleBarClusterInlinePadding = (
  chrome: TitleBarChrome,
  compact: boolean,
): number => {
  if (chrome.captionCells) return compact ? 0.25 : 0.5;
  return compact ? 0.75 : 1;
};

const leftClusterSx = (
  chrome: TitleBarChrome,
  focused: boolean,
  compact: boolean,
) =>
  ({
    alignItems: "center",
    minWidth: 0,
    // No `overflow: "hidden"` here: the wordmark's own `Typography` in
    // `LogoWithText` already clips and ellipsizes itself, and clipping at
    // this ancestor level instead cut off the theme toggle's focus-visible
    // ring, which extends past its border via the global `outline`/
    // `outlineOffset` in `theme.ts`.
    position: "relative",
    zIndex: 1,
    pl: titleBarClusterInlinePadding(chrome, compact),
    color: "text.primary",
    opacity: focused ? 1 : 0.6,
    pointerEvents: "none",
  }) as const;

/**
 * Publishes the bar's height to overlays that live in a portal under
 * `document.body`, where the React tree cannot reach them.
 *
 * The dialog backdrop reads the property through `titleBarInsetCss`, so it
 * starts under the bar instead of dimming it. Cleanup runs on unmount so a
 * route without a bar leaves the overlay covering the whole window.
 */
const usePublishTitleBarInset = () => {
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(TITLE_BAR_INSET_VAR, `${TITLE_BAR_HEIGHT}px`);
    return () => {
      root.style.removeProperty(TITLE_BAR_INSET_VAR);
    };
  }, []);
};

/**
 * The two layers the OS draws into the bar: the full-bleed drag region and the
 * space reserved for the macOS traffic lights. Both must paint under the
 * clusters so the controls stay clickable, which is why they share a component
 * rather than sitting inline in the bar.
 */
const NativeChromeLayers = ({
  chrome,
  drag,
}: {
  chrome: TitleBarChrome;
  drag: TitleBarDragHandlers;
}) => (
  <>
    {chrome.dragRegion ? (
      /*
        Full-bleed drag region. Mouse events are stopped from bubbling to
        Tauri's document-level `drag.js` listener so stationary clicks do not
        unmaximize the window and double-clicks do not fire both
        `internal_toggle_maximize` and `toggleMax`.
      */
      <Box
        data-tauri-drag-region
        onMouseDown={drag.onMouseDown}
        onMouseUp={drag.onMouseUp}
        onDoubleClick={drag.onDoubleClick}
        sx={{
          position: "absolute",
          inset: 0,
          zIndex: 0,
        }}
      />
    ) : null}

    {chrome.reserveTrafficLights ? (
      /*
        The traffic lights are the OS's own: macOS draws them over this band of
        the bar, so the renderer reserves the space and starts its own controls
        after it. A spacer rather than bar padding keeps the inset in one place,
        next to the `trafficLightPosition` it mirrors.
      */
      <Box
        aria-hidden="true"
        sx={{
          width: `${MAC_TRAFFIC_LIGHT_INSET}px`,
          flexShrink: 0,
          position: "relative",
          zIndex: 1,
        }}
      />
    ) : null}
  </>
);

export const TitleBar = () => {
  const dark = useIsDarkMode();
  const intl = useIntl();
  usePublishTitleBarInset();
  const platform = resolveTitleBarPlatform();
  // One answer for every piece of window chrome, so the bar, the resize grips
  // and the density thresholds can never disagree about who owns the frame.
  const chrome = titleBarChrome(platform);
  // Maximized flag and bar density come from one subscription: they change in
  // the same event, so reading them separately issued duplicated IPC on every
  // tick of a resize drag.
  const [
    maximized,
    setMaximized,
    maximizedRef,
    pendingMaximizedRef,
    compact,
    hideWordmark,
    containerRef,
  ] = useWindowMetrics(platform);
  const focused = useWindowFocused();
  const { minimize, toggleMax, close } = useWindowControls(
    setMaximized,
    maximizedRef,
    pendingMaximizedRef,
  );
  const maximizeCellRef = useRef<HTMLButtonElement | null>(null);
  // Windows only: the maximize cell's hit test belongs to a native child window
  // so the system Snap Layouts flyout can appear on hover. That window owns the
  // pointer there, which is why the cell's hover and press state arrives as
  // events instead of CSS.
  const nativeCaptionCells = chrome.captionCells && platform === "windows";
  const maximizeState = useNativeMaximizeButton({
    enabled: nativeCaptionCells,
    onActivate: toggleMax,
  });
  useMaximizeHitRect({
    enabled: nativeCaptionCells,
    barRef: containerRef,
    cellRef: maximizeCellRef,
  });
  const {
    onMouseDown: onDragRegionMouseDown,
    onMouseUp: onDragRegionMouseUp,
    onDoubleClick: onDragRegionDoubleClick,
  } = useWindowDrag(maximizedRef, toggleMax, setMaximized);

  const minimizeLabel = intl.formatMessage({ defaultMessage: "Minimize" });
  const maximizeLabel = maximized
    ? intl.formatMessage({ defaultMessage: "Restore" })
    : intl.formatMessage({ defaultMessage: "Maximize" });
  const closeLabel = intl.formatMessage({ defaultMessage: "Close" });

  return (
    <>
      <WindowResizeHandles disabled={maximized} />
      <Box
        data-focused={focused}
        ref={containerRef}
        sx={titleBarSx(dark, chrome, compact)}
      >
        <NativeChromeLayers
          chrome={chrome}
          drag={{
            onMouseDown: onDragRegionMouseDown,
            onMouseUp: onDragRegionMouseUp,
            onDoubleClick: onDragRegionDoubleClick,
          }}
        />

        <Stack
          direction="row"
          spacing={compact ? 0.75 : 1}
          sx={leftClusterSx(chrome, focused, compact)}
        >
          <Box
            sx={{
              display: "inline-flex",
              flexShrink: 0,
              pointerEvents: "auto",
            }}
          >
            <ThemeModeToggle />
          </Box>
          <LogoWithText compact={compact} hideWordmark={hideWordmark} />
        </Stack>

        <Box
          sx={{
            flex: 1,
            minWidth: `${MIN_DRAG_REGION_WIDTH}px`,
            pointerEvents: "none",
          }}
        />

        {chrome.captionCells ? (
          <CaptionCluster
            dark={dark}
            focused={focused}
            minimizeLabel={minimizeLabel}
            maximizeLabel={maximizeLabel}
            closeLabel={closeLabel}
            maximizeState={maximizeState}
            maximizeCellRef={maximizeCellRef}
            nativeCaptionCells={nativeCaptionCells}
            onMinimize={minimize}
            onToggleMax={toggleMax}
            onClose={close}
          />
        ) : null}
      </Box>
    </>
  );
};
