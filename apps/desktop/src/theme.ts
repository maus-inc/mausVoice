import { createTheme, type Shadows, type Theme } from "@mui/material/styles";

declare module "@mui/material/styles" {
  interface ZIndex {
    tipToaster: number;
    dialogRaised: number;
    popover: number;
    windowChrome: number;
    celebration: number;
  }
}

import { stopComposingEscape } from "./components/common/ime-keyboard";
import { FOCUS_OUTLINE_WIDTH } from "./styles/a11y";
import { OVERLAY_RADIUS } from "./styles/overlay";
import type { StorageManager } from "@mui/system/cssVars";
import { withLocalDataWriteSync } from "./utils/local-data-write-gate";
import {
  accent,
  activityHeatmapVariables,
  chalkSolid,
  darkInk,
  gold,
  solidContrast,
  highlight,
  ink,
  inkSolid,
  inkVar,
  lightSecondary,
  surfaceAlpha,
  surfaces,
  text,
} from "./styles/palette";
import {
  accentSurface,
  hairline,
  premiumSurface,
  switchThumb,
  switchTrack,
  shadowColorVariables,
  tooltipSurface,
} from "./styles/shadows";
import { schemePaintVariables } from "./styles/scheme-paint";
import { dialogPaperSx } from "./styles/dialog-paper";
import { appContentContainer, LAYERS } from "./styles/layers";
import { titleBarInsetCss } from "./components/root/titleBarGeometry";
import {
  cssEase,
  easeInOutCubic,
  easeOutCubic,
  easeOutQuint,
} from "./styles/motion";
import { THEME_MODE_STORAGE_KEY } from "./utils/local-storage.utils";
import {
  THEME_ANIMATE_ATTRIBUTE,
  THEME_CROSSFADE_ATTRIBUTE,
  THEME_CROSSFADE_DURATION_MS,
  THEME_CROSSFADE_EASING,
  THEME_CROSSFADE_LITERAL_PROPERTIES,
  THEME_CROSSFADE_PROPERTY_LIST,
  THEME_SNAP_ATTRIBUTE,
} from "./utils/theme-transition.utils";

const easeOut = cssEase(easeOutQuint);

type ElevatedButtonTone = {
  color: string;
  base: string;
  hover: string;
  active: string;
};

/**
 * One tone, not a light/dark pair. Every paint reads a registered variable or
 * a palette variable, so the scheme lives in the value rather than in a
 * restated block, and a flip fades the fill and the label with the rest of the
 * window.
 *
 * The one scheme difference left is the pressed inset blur, which dark deepens
 * by design. It rides in its own block because it is geometry, not paint, and
 * it is only visible while the button is held.
 */
const elevatedButtonStyle = (theme: Theme, tone: ElevatedButtonTone) => ({
  color: tone.color,
  backgroundColor: tone.base,
  boxShadow: premiumSurface.light.rest,
  "&:hover": {
    backgroundColor: tone.hover,
    boxShadow: premiumSurface.light.hover,
    transform: "translateY(-1px)",
  },
  "&:active": {
    backgroundColor: tone.active,
    boxShadow: premiumSurface.light.active,
    transform: "scale(0.98) translateY(0)",
  },
  ...theme.applyStyles("dark", {
    "&:active": {
      boxShadow: premiumSurface.dark.active,
    },
  }),
});

/**
 * The shadow recipes, spread into the same blocks as the palette so a scheme
 * flip changes one inherited value per shadow instead of swapping a literal.
 */
const shadowColorValues = (scheme: "light" | "dark") =>
  Object.fromEntries(shadowColorVariables.map((v) => [v.name, v[scheme]]));

const schemePaintValues = (scheme: "light" | "dark") =>
  Object.fromEntries(schemePaintVariables.map((v) => [v.name, v[scheme]]));

const uiFont = '"Satoshi", system-ui, -apple-system, sans-serif';
/** TAN-PARADISO only via CSS var(--font-display) on logo + welcome/name. */

// Re-exported from the one module that names every key this app stores, so the
// appearance preference cannot drift from the key a local-data wipe removes.
export { THEME_MODE_STORAGE_KEY };
export const THEME_COLOR_SCHEME_SELECTOR = "data-mui-color-scheme";

const legacyModeStorageKey = "mode";

export const guardedThemeStorageManager: StorageManager = ({
  key,
  storageWindow,
}) => {
  const targetWindow =
    storageWindow ?? (typeof window === "undefined" ? null : window);
  const getStorage = (): Storage | null => {
    if (!targetWindow) return null;
    try {
      return targetWindow.localStorage;
    } catch {
      return null;
    }
  };

  return {
    get(defaultValue) {
      const storage = getStorage();
      if (!storage) return defaultValue;
      try {
        const value = storage.getItem(key);
        if (key !== THEME_MODE_STORAGE_KEY) return value ?? defaultValue;
        const isMode = (mode: string | null): boolean =>
          mode === "light" || mode === "dark" || mode === "system";
        if (isMode(value)) return value;
        const legacy = storage.getItem(legacyModeStorageKey);
        return isMode(legacy) ? legacy : defaultValue;
      } catch {
        return defaultValue;
      }
    },
    set(value) {
      const storage = getStorage();
      if (!storage) return;
      withLocalDataWriteSync(() => {
        try {
          storage.setItem(key, String(value));
        } catch {
          // Quota or private mode: keep the in-memory mode only.
        }
      });
    },
    subscribe(handler) {
      if (!targetWindow) return () => {};
      const listener = (event: StorageEvent): void => {
        if (event.key === key) handler(event.newValue);
      };
      targetWindow.addEventListener("storage", listener);
      return () => targetWindow.removeEventListener("storage", listener);
    },
  };
};

export const THEME_PROVIDER_CONFIG = {
  defaultMode: "system",
  modeStorageKey: THEME_MODE_STORAGE_KEY,
  storageManager: guardedThemeStorageManager,
  // MUI's guard suppressed every transition on every scheme change, which also
  // blocked the explicit crossfade. Scheme changes are now scoped: explicit
  // choices animate the palette variables and the literal border/shadow window,
  // and every other change snaps through installThemeSchemeGuard (see
  // theme-transition.utils.ts).
  disableTransitionOnChange: false,
} as const;

// The element tree under an attribute on <html>. The scoped crossfade, snap,
// and reduced-motion windows all name the same tree through this helper.
const underHtmlAttribute = (attribute: string): string =>
  `html[${attribute}] *, html[${attribute}] *::before, html[${attribute}] *::after`;

/** The activity ramp for one scheme, keyed by its registered variable name. */
const heatmapVariables = (scheme: "light" | "dark") =>
  Object.fromEntries(
    activityHeatmapVariables.map((variable) => [
      variable.name,
      variable[scheme],
    ]),
  );

export const theme = createTheme({
  cssVariables: {
    cssVarPrefix: "app",
    colorSchemeSelector: THEME_COLOR_SCHEME_SELECTOR,
  },

  zIndex: {
    ...LAYERS,
  },

  colorSchemes: {
    light: {
      palette: {
        primary: { main: inkSolid.base, contrastText: solidContrast.light },
        secondary: { main: lightSecondary, contrastText: solidContrast.light },
        text: text.light,
        divider: ink(0.08),

        // Route MUI's built-in background tokens through the surface ladder so
        // components that read `background.default` / `background.paper` (or
        // fall back to MUI defaults internally) never show the stock
        // `#fff` / `#121212` fills — those are what made panels read as the
        // wrong colour against the app canvas in both schemes.
        background: {
          default: surfaces.light.level0,
          paper: surfaces.light.level1,
        },

        goldFg: gold.light.fg,
        goldBg: gold.light.bg,
        shadow: ink(0.12),
        chrome: accent.light.main,
        // The accent's own `r, g, b` channels. A scalar, so MUI's CSS-variable
        // mode publishes it as `--app-palette-chromeRgb` and a caller can build
        // `rgba(var(--app-palette-chromeRgb), a)`. That matters because
        // WebKitGTK rejects `color-mix()` inside `box-shadow`, which silently
        // dropped the slider's halo on Linux.
        chromeRgb: accent.light.rgb,
        chromeHover: inkSolid.raised,
        chromeActive: inkSolid.pressed,
        onChrome: surfaces.light.level1,

        // Text on ink is the same pair the primary button already uses, so a
        // hint and a filled control agree about what sits on that surface.
        tooltipBg: inkSolid.base,
        tooltipFg: solidContrast.light,

        ...surfaces.light,
      },
    },
    dark: {
      palette: {
        primary: {
          main: chalkSolid.base,
          light: "#E8E7E4",
          contrastText: solidContrast.dark,
        },
        secondary: { main: "#B0AEAA", contrastText: solidContrast.dark },
        text: text.dark,
        divider: highlight(0.08),

        background: {
          default: surfaces.dark.level0,
          paper: surfaces.dark.level1,
        },

        goldFg: gold.dark.fg,
        goldBg: gold.dark.bg,
        shadow: darkInk(0.5),
        chrome: accent.dark.main,
        chromeRgb: accent.dark.rgb,
        chromeHover: chalkSolid.raised,
        chromeActive: chalkSolid.pressed,
        onChrome: surfaces.dark.level0,

        tooltipBg: surfaces.dark.level3,
        tooltipFg: text.dark.primary,

        ...surfaces.dark,
      },
    },
  },

  shape: { borderRadius: 14 },

  shadows: Array(25).fill("none") as unknown[] as Shadows,

  typography: {
    fontFamily: uiFont,
    pxToRem: (px: number) => `${px / 16}rem`,

    displayLarge: {
      fontSize: 57,
      lineHeight: 1.05,
      fontWeight: 500,
      letterSpacing: "-0.02em",
    },
    displayMedium: {
      fontSize: 45,
      lineHeight: 1.08,
      fontWeight: 500,
      letterSpacing: "-0.02em",
    },
    displaySmall: {
      fontSize: 36,
      lineHeight: 1.1,
      fontWeight: 500,
      letterSpacing: "-0.015em",
    },

    headlineLarge: { fontSize: 32, lineHeight: 1.15, fontWeight: 600 },
    headlineMedium: { fontSize: 28, lineHeight: 1.2, fontWeight: 600 },
    headlineSmall: { fontSize: 24, lineHeight: 1.25, fontWeight: 600 },

    titleLarge: { fontSize: 22, lineHeight: 1.3, fontWeight: 600 },
    titleMedium: { fontSize: 17, lineHeight: 1.35, fontWeight: 600 },
    titleSmall: { fontSize: 15, lineHeight: 1.35, fontWeight: 600 },

    bodyLarge: { fontSize: 17, lineHeight: 1.5, fontWeight: 400 },
    bodyMedium: { fontSize: 15, lineHeight: 1.5, fontWeight: 400 },
    bodySmall: { fontSize: 13, lineHeight: 1.45, fontWeight: 400 },

    labelLarge: { fontSize: 15, lineHeight: 1.3, fontWeight: 600 },
    labelMedium: { fontSize: 13, lineHeight: 1.3, fontWeight: 600 },
    labelSmall: { fontSize: 12, lineHeight: 1.3, fontWeight: 600 },

    h5: {
      fontWeight: 600,
      letterSpacing: "-0.02em",
    },
    body1: { fontSize: 15, lineHeight: 1.55, fontWeight: 400 },
    body2: { fontSize: 13.5, lineHeight: 1.5, fontWeight: 400 },
    button: { fontWeight: 600, letterSpacing: "0.01em" },
  },

  transitions: {
    easing: {
      easeOut,
      easeInOut: cssEase(easeInOutCubic),
      sharp: cssEase(easeOutCubic),
    },
    duration: {
      shortest: 100,
      shorter: 150,
      short: 180,
      standard: 220,
      complex: 280,
      enteringScreen: 250,
      leavingScreen: 180,
    },
  },

  components: {
    // The Material 3 scale names above are not in MUI's default mapping, and an
    // unmapped variant renders a span, which is inline. Map them so a heading is
    // a heading and body text is a paragraph.
    MuiTypography: {
      defaultProps: {
        variantMapping: {
          displayLarge: "h1",
          displayMedium: "h1",
          displaySmall: "h2",
          headlineLarge: "h2",
          headlineMedium: "h3",
          headlineSmall: "h4",
          titleLarge: "h5",
          titleMedium: "h6",
          titleSmall: "h6",
          bodyLarge: "p",
          bodyMedium: "p",
          bodySmall: "p",
          labelLarge: "span",
          labelMedium: "span",
          labelSmall: "span",
        },
      },
    },
    MuiCssBaseline: {
      styleOverrides: (themeParam) => ({
        "*, *::before, *::after": {
          boxSizing: "border-box",
        },
        // The document is a passive canvas. `AppViewport` is the one
        // viewport-sized box and each route opens the panes that scroll, so the
        // root must never become a scroll container: one stray pixel from a
        // portal makes the whole window scroll, and a scrollable window grows a
        // second scrollbar beside the pane's own.
        html: {
          height: "100%",
          overflow: "hidden",
          overscrollBehavior: "none",
        },
        body: {
          height: "100%",
          margin: 0,
          overflow: "hidden",
          overscrollBehavior: "none",
          backgroundColor: themeParam.vars.palette.level0,
          color: themeParam.vars.palette.text?.primary,
          fontFamily: uiFont,
          WebkitFontSmoothing: "antialiased",
          MozOsxFontSmoothing: "grayscale",
          textRendering: "optimizeLegibility",
          // No transition here. A pointer-chosen Light, Dark, or System change
          // crossfades the palette variables on <html> (below). Every other
          // scheme change snaps through `data-theme-snap`. See
          // docs/decisions/theme-change-crossfades-only-on-pointer-choice.md.
        },
        // A native button without an explicit colour takes the OS `buttontext`
        // system colour, which flips in one frame and cannot transition. The
        // palette ink is the themed equivalent and crossfades with the rest.
        button: {
          color: "inherit",
        },
        // Browser-owned surfaces. Theme them from the palette so every drawing
        // plane shares the design instead of shipping platform defaults.
        "*": {
          caretColor: themeParam.vars.palette.text?.primary,
          fontVariantNumeric: "tabular-nums",
        },
        // The title bar and rail wash. Two stops rather than one gradient
        // literal, so the gradient interpolates with the palette instead of
        // snapping when the scheme flips. `chromeWash` in `styles/palette.ts`
        // reads these.
        ":root": {
          "--app-chrome-wash-top": surfaceAlpha(surfaces.light.level1, 0.7),
          "--app-chrome-wash-bottom": surfaceAlpha(surfaces.light.level0, 0.35),
          "--app-logo-halo": highlight(0),
          "--app-logo-lift": darkInk(0),
          ...shadowColorValues("light"),
          ...schemePaintValues("light"),
          ...heatmapVariables("light"),
        },
        [`html[${THEME_COLOR_SCHEME_SELECTOR}="dark"]`]: {
          "--app-chrome-wash-top": surfaceAlpha(surfaces.dark.level2, 0.55),
          "--app-chrome-wash-bottom": surfaceAlpha(surfaces.dark.level0, 0.2),
          "--app-logo-halo": highlight(0.22),
          "--app-logo-lift": darkInk(0.55),
          ...shadowColorValues("dark"),
          ...schemePaintValues("dark"),
          ...heatmapVariables("dark"),
        },
        // The scheme-driven palette variables, registered as animatable
        // <color> properties, crossfade as one inherited value. Gated on the
        // first explicit choice so a reload never fades from the @property
        // fallback to the persisted scheme.
        [`html[${THEME_ANIMATE_ATTRIBUTE}]`]: {
          transitionProperty: THEME_CROSSFADE_PROPERTY_LIST,
          transitionDuration: `${THEME_CROSSFADE_DURATION_MS}ms`,
          transitionTimingFunction: THEME_CROSSFADE_EASING,
        },
        // Pointer-chosen changes only. The window is set by changeThemeScheme
        // and lists the literal paint the palette variables do not cover, never
        // `all`, so layout, transforms and the animated palette are untouched.
        [underHtmlAttribute(THEME_CROSSFADE_ATTRIBUTE)]: {
          transitionProperty: THEME_CROSSFADE_LITERAL_PROPERTIES.join(", "),
          transitionDuration: `${THEME_CROSSFADE_DURATION_MS}ms`,
          transitionTimingFunction: THEME_CROSSFADE_EASING,
          transitionDelay: "0ms",
        },
        // Every other scheme change lands without a transition. The guard
        // forces a style flush while this applies, then removes it. Both rules
        // are needed: the first cancels the root palette transition, the second
        // cancels any transition an element declares for itself.
        [`html[${THEME_SNAP_ATTRIBUTE}]`]: {
          transition: "none !important",
        },
        [underHtmlAttribute(THEME_SNAP_ATTRIBUTE)]: {
          transition: "none !important",
        },
        "::selection": {
          backgroundColor: "var(--app-selection-bg)",
          color: "inherit",
        },
        "*::-webkit-scrollbar": {
          width: 10,
          height: 10,
        },
        "*::-webkit-scrollbar-track": {
          background: "transparent",
        },
        "*::-webkit-scrollbar-thumb": {
          backgroundColor: "var(--app-scrollbar-thumb)",
          borderRadius: 6,
          border: "2px solid transparent",
          backgroundClip: "padding-box",
          "&:hover": {
            backgroundColor: "var(--app-scrollbar-thumb-hover)",
          },
        },
        ":focus-visible": {
          outline: "2px solid var(--app-focus-ring)",
          outlineOffset: 2,
        },
        "#root": {
          height: "100%",
        },
        "h1, h2, h3, h4, h5, h6": {
          textWrap: "balance",
        },
        p: {
          textWrap: "pretty",
        },
        "@media (prefers-reduced-motion: reduce)": {
          "*, *::before, *::after": {
            animationDuration: "0.01ms !important",
            animationIterationCount: "1 !important",
            transitionDuration: "0.01ms !important",
            scrollBehavior: "auto !important",
          },
          // The root palette transition is cancelled outright. Changing only
          // transition-duration leaves a running transition on its original
          // clock, and `*` cannot out-specify the `html[data-theme-animate]`
          // rule's property list.
          html: {
            transition: "none !important",
          },
          // The literal border and shadow window is cancelled the same way.
          [underHtmlAttribute(THEME_CROSSFADE_ATTRIBUTE)]: {
            transitionProperty: "none !important",
          },
        },
      }),
    },

    MuiDialog: {
      // Portalled into the content region rather than the body, so the dialog
      // hides the page from assistive technology without hiding the title bar,
      // which MUI would mark along with the rest of the app root.
      defaultProps: { container: appContentContainer },
      styleOverrides: {
        // The dialog is modal to the content below the title bar, not to the
        // window. The backdrop starts under the bar so the chrome is never
        // dimmed, and the modal surface stops taking pointers so a click in
        // the bar band reaches the bar; the backdrop and the paper opt back in.
        // The custom property is unset on a window without a bar, which keeps
        // the welcome and composer overlays covering the whole window.
        root: { pointerEvents: "none" },
        backdrop: { top: titleBarInsetCss, pointerEvents: "auto" },
        container: {
          pointerEvents: "none",
          // A fullScreen dialog fills the content area rather than the window,
          // so its title row never disappears behind the bar.
          variants: [
            {
              props: { fullScreen: true },
              style: { paddingTop: titleBarInsetCss },
            },
          ],
        },
        paper: ({ theme }) => ({
          ...dialogPaperSx(theme),
          // The container no longer takes pointers, so the paper has to take
          // them back or the dialog itself would be inert.
          pointerEvents: "auto",
          // A centred paper is capped at `100% - 64px`, which leaves its top
          // edge 8px above a 40px bar. Shrinking the cap by the inset keeps
          // the tallest dialogs inside the content area without moving the
          // short ones, which stay centred in the window as they were.
          maxHeight: `calc(100% - 64px - ${titleBarInsetCss})`,
          // A fullScreen paper fills the container instead, and MUI cancels
          // the cap for it. Restore that cancellation, because a style
          // override is emitted after the variant that sets it.
          "&.MuiDialog-paperFullScreen": { maxHeight: "none" },
        }),
      },
    },

    // A composing Escape belongs to the input method, not the enclosing modal.
    // MUI's modal only checks the legacy 229 key code, so guard dialog content
    // without cancelling the key's default input-method behavior.
    MuiDialogContent: {
      defaultProps: { onKeyDown: stopComposingEscape },
      styleOverrides: { root: { overflowWrap: "anywhere" } },
    },

    MuiDialogActions: {
      styleOverrides: {
        root: ({ theme }) => ({
          padding: theme.spacing(3),
          paddingTop: theme.spacing(2),
          paddingBottom: theme.spacing(2),
        }),
      },
    },

    MuiTooltip: {
      styleOverrides: {
        // MUI's stock tooltip is `rgba(97, 97, 97, 0.92)` with white text in
        // *both* schemes, so every tooltip in the app was a grey chip of
        // Material chrome sitting on cream paper or on onyx.
        //
        // The paint is the `tooltipBg` / `tooltipFg` pair, which carries the one
        // answer that works in both schemes: ink over a white card, and the top
        // rung of the ladder over a dark one. See the token's comment in
        // `mui.d.ts` for why one scheme inverts and the other climbs.
        tooltip: ({ theme }) => ({
          backgroundColor: theme.vars.palette.tooltipBg,
          color: theme.vars.palette.tooltipFg,
          fontSize: theme.typography.pxToRem(13),
          fontWeight: 550,
          borderRadius: OVERLAY_RADIUS.tooltip,
          padding: "8px 12px",
          // The token's layers differ only by registered colour, so both
          // schemes share one string and a dark override would be dead code.
          // `shadows.test.ts` asserts the two schemes stay identical.
          boxShadow: tooltipSurface.light,
        }),
        arrow: ({ theme }) => ({
          color: theme.vars.palette.tooltipBg,
        }),
      },
    },

    MuiSwitch: {
      styleOverrides: {
        root: ({ theme }) => ({
          // Squircle: same corner language on thumb and track (not a pill
          // track with a square head). Press is 0.96 / 120ms ease-out.
          padding: 7,
          "&:active .MuiSwitch-thumb": {
            transform: "scale(0.96)",
          },
          "& .MuiSwitch-switchBase": {
            transition: `transform 160ms ${theme.transitions.easing.easeOut}`,
          },
          // The input's focus outline is clipped inside the moving thumb. Put
          // the keyboard indicator around the stationary track instead.
          "& .MuiSwitch-switchBase.Mui-focusVisible + .MuiSwitch-track": {
            outline: `${FOCUS_OUTLINE_WIDTH} solid ${theme.vars.palette.text.primary}`,
            outlineOffset: 2,
          },
          "& .MuiSwitch-switchBase.Mui-focusVisible .MuiSwitch-input": {
            outline: "none",
          },
          // A switch can be inert without being `disabled`. The settings use
          // `aria-disabled` where the control has to stay reachable -- a native
          // `disabled` leaves the tab order and takes the explanation of *why*
          // it is unavailable with it -- so the dimming that `disabled` used to
          // supply has to be restored here or the control reads as operable.
          //
          // Plain descendant and adjacent-sibling selectors on purpose:
          // `:has()` is not available in the WebKitGTK the Ubuntu build links
          // against, and a style that silently does nothing on one platform is
          // worse than a slightly longer selector.
          "& .MuiSwitch-switchBase[aria-disabled='true']": {
            cursor: "not-allowed",
            opacity: 0.5,
          },
          // The track is a sibling, so it is dimmed by the same rule rather
          // than by reaching down from the input. The thumb sits inside the
          // dimmed `switchBase`, which is why it fades with it.
          "& .MuiSwitch-switchBase[aria-disabled='true'] + .MuiSwitch-track": {
            opacity: 0.5,
          },
        }),
        thumb: ({ theme }) => ({
          borderRadius: 4,
          boxShadow: switchThumb.light,
          transition: `transform 120ms ${theme.transitions.easing.easeOut}, box-shadow 160ms ${theme.transitions.easing.easeOut}`,
          ...theme.applyStyles("dark", {
            boxShadow: switchThumb.dark,
          }),
        }),
        track: ({ theme }) => ({
          borderRadius: 5,
          opacity: 1,
          backgroundColor: theme.vars.palette.level3,
          border: hairline.light(0.08),
          boxShadow: switchTrack.light,
          transition: `background-color 160ms ${theme.transitions.easing.easeOut}, box-shadow 160ms ${theme.transitions.easing.easeOut}`,
          ".Mui-checked:not(.Mui-disabled) + &": {
            backgroundColor: "var(--app-solid-fill)",
            opacity: 1,
            boxShadow: switchTrack.lightChecked,
          },
          ...theme.applyStyles("dark", {
            border: hairline.dark(0.1),
            boxShadow: switchTrack.dark,
            ".Mui-checked:not(.Mui-disabled) + &": {
              boxShadow: switchTrack.darkChecked,
            },
          }),
        }),
        switchBase: () => ({
          // DESIGN.md: grey track with a black thumb in light and a chalk thumb
          // in dark. MUI's default unchecked thumb is white, which reads as a
          // blank control on the pale track.
          color: "var(--app-solid-fill)",
          "&.Mui-checked:not(.Mui-disabled)": {
            // The thumb must contrast with the checked track so the on state
            // retains a visible position indicator in both color schemes.
            color: "var(--app-switch-thumb-checked)",
            "& + .MuiSwitch-track": {
              backgroundColor: "var(--app-solid-fill)",
              opacity: 1,
            },
          },
        }),
      },
    },

    MuiFab: {
      styleOverrides: {
        root: ({ theme }) => ({
          textTransform: "none",
          fontSize: theme.typography.pxToRem(18),
          borderRadius: 99,
          padding: theme.spacing(2, 3),
          boxShadow: premiumSurface.light.rest,
          transition: `transform 150ms ${easeOut}, box-shadow 200ms ${easeOut}`,
          "&:hover": {
            transform: "translateY(-1px)",
            boxShadow: premiumSurface.light.hover,
          },
          "&:active": {
            transform: "scale(0.98)",
            boxShadow: premiumSurface.light.active,
          },
          ...theme.applyStyles("dark", {
            boxShadow: premiumSurface.dark.rest,
            "&:hover": {
              transform: "translateY(-1px)",
              boxShadow: premiumSurface.dark.hover,
            },
            "&:active": {
              transform: "scale(0.98)",
              boxShadow: premiumSurface.dark.active,
            },
          }),
          "& .MuiSvgIcon-root": {
            fontSize: 26,
          },
          "&.MuiFab-info": {
            backgroundColor: theme.vars.palette.level2,
            color: theme.vars.palette.text.primary,
            "&:hover": {
              backgroundColor: theme.vars.palette.level3,
            },
          },
        }),
      },
    },

    MuiAccordion: {
      styleOverrides: {
        root: ({ theme }) => ({
          backgroundColor: theme.vars.palette.level1,
          borderRadius: theme.shape.borderRadius,
          boxShadow: premiumSurface.light.rest,
          ...theme.applyStyles("dark", {
            boxShadow: premiumSurface.dark.rest,
          }),
          "&:before": {
            display: "none",
          },
          "&.Mui-expanded": {
            margin: "auto",
          },
        }),
        rounded: ({ theme }) => ({
          borderRadius: theme.shape.borderRadius,
        }),
      },
    },

    MuiPopover: {
      // The same portal scope as a dialog, so opening a menu from the bar
      // hides the content instead of marking the whole app root, the bar
      // included, and taking the bar's own anchor out of the accessibility
      // tree.
      defaultProps: { container: appContentContainer },
      styleOverrides: {
        // A menu or select opens over a dialog and over the bar, so it names
        // the popover rung instead of MUI's modal rung.
        root: { zIndex: LAYERS.popover },
        paper: ({ theme }) => ({
          backgroundColor: theme.vars.palette.level1,
          backgroundImage: "none",
          // styleOverrides applies this numeric shape token verbatim (14px).
          // The former 21px menu corner came from `borderRadius: 1.5` in sx,
          // where MUI multiplies by the shape scale. Chrome menus apply their
          // tighter 12px radius through `chromeMenuPaperSx`.
          borderRadius: theme.shape.borderRadius,
          border: hairline.light(),
          boxShadow: premiumSurface.light.hover,
          ...theme.applyStyles("dark", {
            border: hairline.dark(),
            boxShadow: premiumSurface.dark.hover,
          }),
        }),
      },
    },

    MuiAutocomplete: {
      styleOverrides: {
        // Autocomplete builds its own Popper rather than a Popover, and MUI
        // pins that popper to `zIndex.modal`. It takes the same rung as every
        // other transient surface, so a dropdown flipped upward in a short
        // window clears the bar instead of sliding under it.
        popper: { zIndex: LAYERS.popover },
      },
    },

    MuiAccordionSummary: {
      styleOverrides: {
        root: ({ theme }) => ({
          fontSize: theme.typography.pxToRem(15),
          fontWeight: 600,
          color: theme.vars.palette.text.primary,
        }),
      },
    },

    MuiAccordionDetails: {
      styleOverrides: {
        root: ({ theme }) => ({
          fontSize: theme.typography.pxToRem(14),
          color: theme.vars.palette.text.secondary,
        }),
      },
    },

    MuiButton: {
      defaultProps: { disableElevation: true, disableRipple: true },
      styleOverrides: {
        root: ({ theme }) => ({
          textTransform: "none",
          fontWeight: 600,
          borderRadius: 12,
          fontSize: theme.typography.pxToRem(15),
          padding: theme.spacing(1, 2),
          transition: `transform 120ms ${easeOut}, background-color 180ms ${easeOut}, box-shadow 200ms ${easeOut}, color 180ms ${easeOut}`,
          "&.Mui-focusVisible": {
            outline: `2px solid ${theme.vars.palette.text.primary}`,
            outlineOffset: 2,
          },
          "& .MuiSvgIcon-root": {
            fontSize: 22,
          },
          "&:active": {
            transform: "scale(0.97)",
          },
        }),
        text: ({ theme }) => ({
          color: theme.vars.palette.primary.main,
          "&:hover": {
            backgroundColor: theme.vars.palette.level2,
          },
          "&:active": {
            backgroundColor: theme.vars.palette.level3,
          },
        }),
        contained: ({ theme }) =>
          elevatedButtonStyle(theme, {
            color: "var(--app-solid-fg)",
            base: "var(--app-solid-fill)",
            hover: "var(--app-solid-fill-hover)",
            active: "var(--app-solid-fill-active)",
          }),
      },
      variants: [
        // A destructive confirmation must not wear the primary CTA's fill. The
        // `contained` style override paints every contained button ink (light)
        // or chalk (dark) and was winning over MUI's own error colour, so
        // "Clear local data" and "Delete account" rendered as the ordinary
        // primary action at the moment they destroy something. Variants are
        // emitted after style overrides, so this is what it takes to have the
        // error fill stick. Same geometry and press as the primary CTA, so the
        // two differ only in meaning.
        {
          props: { variant: "contained", color: "error" },
          // Dark scheme rules in `contained` use `[data-mui-color-scheme]`,
          // which outranks a base rule regardless of source order, so the
          // helper emits matching light and dark scheme blocks for the error
          // palette while keeping shadows and press transforms in one place.
          style: ({ theme }) =>
            elevatedButtonStyle(theme, {
              color: "var(--app-cta-error-fg)",
              base: theme.vars.palette.error.main,
              hover: theme.vars.palette.error.dark,
              active: theme.vars.palette.error.dark,
            }),
        },
        {
          props: { variant: "flat" },
          style: ({ theme }) => ({
            ...elevatedButtonStyle(theme, {
              color: theme.vars.palette.primary.main,
              base: theme.vars.palette.level1,
              hover: theme.vars.palette.level2,
              active: theme.vars.palette.level3,
            }),
            fontSize: theme.typography.pxToRem(15),
            "& .MuiButton-startIcon > .MuiSvgIcon-root, \
    & .MuiButton-endIcon  > .MuiSvgIcon-root": {
              fontSize: 22,
            },
          }),
        },
        {
          props: { variant: "chrome" },
          style: ({ theme }) => ({
            backgroundColor: theme.vars.palette.chrome,
            color: theme.vars.palette.onChrome,
            boxShadow: accentSurface.light,
            ...theme.applyStyles("dark", {
              boxShadow: accentSurface.dark,
            }),
            "&:hover": {
              backgroundColor: theme.vars.palette.chromeHover,
              transform: "translateY(-1px)",
            },
            "&:active": {
              backgroundColor: theme.vars.palette.chromeActive,
              transform: "scale(0.98) translateY(0)",
            },
          }),
        },
      ],
    },

    MuiPaper: {
      defaultProps: { elevation: 0, variant: "flat" },
      styleOverrides: {
        outlined: ({ theme }) => ({
          backgroundColor: theme.vars.palette.level1,
          border: hairline.light(0.08),
          ...theme.applyStyles("dark", {
            border: hairline.dark(0.08),
          }),
        }),
      },
      variants: [
        {
          props: { variant: "flat" },
          style: ({ theme }) => ({
            backgroundColor: theme.vars.palette.level1,
            boxShadow: premiumSurface.light.rest,
            border: hairline.light(0.04),
            transition: `transform 180ms ${easeOut}, box-shadow 200ms ${easeOut}`,
            ...theme.applyStyles("dark", {
              boxShadow: premiumSurface.dark.rest,
              border: hairline.dark(0.04),
            }),
          }),
        },
      ],
    },

    MuiAlert: {
      // An alert is an in-flow note inside a card, not a floating layer. The
      // Paper `flat` variant would give it the machined lift and a hairline on
      // every side, which reads as a pop-up sitting on the card. A caution is
      // drawn instead as a broken amber outline over no fill, so the card shows
      // through and the note reads as annotation rather than as a panel.
      variants: [
        {
          props: { severity: "warning", variant: "standard" },
          // The `MuiAlert-root` qualifier is load-bearing: the Paper `flat`
          // variant paints its dark shadow and hairline inside an
          // `applyStyles("dark")` block, which is emitted after this variant and
          // wins on equal specificity. One extra class keeps the alert flat in
          // both schemes.
          style: ({ theme }) => ({
            "&.MuiAlert-root": {
              backgroundColor: "transparent",
              border: `1px dashed ${theme.vars.palette.warning.main}`,
              borderRadius: theme.shape.borderRadius,
              boxShadow: "none",
              color: theme.vars.palette.text.primary,
            },
            "& .MuiAlert-icon": { color: theme.vars.palette.warning.main },
            "& .MuiAlert-action .MuiButton-root": {
              color: theme.vars.palette.warning.main,
            },
          }),
        },
      ],
    },

    MuiStepLabel: {
      styleOverrides: {
        root: ({ theme }) => ({
          backgroundColor: "transparent",
          fontSize: theme.typography.pxToRem(15),
        }),
        vertical: ({ theme }) => ({
          backgroundColor: "transparent",
          fontSize: theme.typography.pxToRem(15),
        }),
      },
    },

    MuiIconButton: {
      defaultProps: { disableRipple: true },
      styleOverrides: {
        root: ({ theme }) => ({
          color: theme.vars.palette.text.primary,
          borderRadius: 12,
          transition: `transform 120ms ${easeOut}, background-color 180ms ${easeOut}`,
          "&.Mui-focusVisible": {
            outline: `2px solid ${theme.vars.palette.text.primary}`,
            outlineOffset: 2,
          },
          "&:hover": {
            backgroundColor: theme.vars.palette.level2,
          },
          "&:active": {
            transform: "scale(0.96)",
          },
          "& svg.lucide": {
            width: 16,
            height: 16,
            strokeWidth: 1.9,
          },
        }),
      },
    },

    MuiCard: {
      defaultProps: { variant: "flat", elevation: 0 },
      styleOverrides: {
        root: ({ theme }) => ({
          backgroundColor: theme.vars.palette.level1,
          borderRadius: 16,
          border: hairline.light(0.05),
          boxShadow: premiumSurface.light.rest,
          transition: `transform 180ms ${easeOut}, box-shadow 200ms ${easeOut}`,
          "&:hover": {
            transform: "translateY(-1px)",
            boxShadow: premiumSurface.light.hover,
          },
          ...theme.applyStyles("dark", {
            border: hairline.dark(0.05),
            boxShadow: premiumSurface.dark.rest,
            "&:hover": {
              transform: "translateY(-1px)",
              boxShadow: premiumSurface.dark.hover,
            },
          }),
        }),
      },
      variants: [
        {
          props: { variant: "flat" },
          style: ({ theme }) => ({
            backgroundColor: theme.vars.palette.level1,
          }),
        },
      ],
    },

    MuiListItemButton: {
      defaultProps: { disableRipple: true },
      styleOverrides: {
        root: () => ({
          borderRadius: 14,
          marginBottom: 4,
          minHeight: 44,
          paddingTop: 10,
          paddingBottom: 10,
          transition: `transform 120ms ${easeOut}, background-color 180ms ${easeOut}, box-shadow 200ms ${easeOut}, color 180ms ${easeOut}`,
          "&:hover": {
            backgroundColor: inkVar(0.04),
          },
          "&:active": {
            transform: "scale(0.985)",
          },
          "&.Mui-selected": {
            backgroundColor: "var(--app-selected-row-bg)",
            color: "var(--app-selected-row-fg)",
            boxShadow: premiumSurface.light.selected,
            "&:hover": {
              backgroundColor: "var(--app-selected-row-bg-hover)",
            },
            "& .MuiListItemText-primary": {
              color: "var(--app-selected-row-fg)",
              fontWeight: 650,
            },
            "& .MuiListItemText-secondary": {
              color: "var(--app-selected-row-secondary)",
            },
            "& .MuiSvgIcon-root": {
              color: "var(--app-selected-row-fg)",
            },
            "& svg.lucide": {
              color: "inherit",
            },
          },
        }),
      },
    },

    MuiListItemIcon: {
      styleOverrides: {
        root: {
          minWidth: 32,
          "& svg.lucide": {
            width: 16,
            height: 16,
            strokeWidth: 1.9,
          },
        },
      },
    },

    MuiListItemText: {
      styleOverrides: {
        primary: {
          fontWeight: 550,
          fontSize: "0.9375rem",
          letterSpacing: "-0.01em",
        },
      },
    },

    MuiToggleButton: {
      styleOverrides: {
        root: () => ({
          textTransform: "none",
          borderRadius: 12,
          fontWeight: 600,
        }),
      },
    },
  },
});
