import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  THEME_COLOR_SCHEME_SELECTOR,
  THEME_MODE_STORAGE_KEY,
  THEME_PROVIDER_CONFIG,
  guardedThemeStorageManager,
  theme,
} from "./theme";
import {
  activityHeatmapVariables,
  chromeWash,
  highlight,
  ink,
  surfaceAlpha,
  surfaces,
} from "./styles/palette";
import { schemePaintVariables } from "./styles/scheme-paint";
import { LAYERS } from "./styles/layers";
import {
  TITLE_BAR_INSET_VAR,
  titleBarInsetCss,
} from "./components/root/titleBarGeometry";
import { premiumSurface } from "./styles/shadows";
import {
  THEME_ANIMATE_ATTRIBUTE,
  THEME_CROSSFADE_ATTRIBUTE,
  THEME_CROSSFADE_DURATION_MS,
  THEME_CROSSFADE_EASING,
  THEME_CROSSFADE_PROPERTY_LIST,
  THEME_CROSSFADE_VARIABLES,
  THEME_SNAP_ATTRIBUTE,
} from "./utils/theme-transition.utils";

const indexHtml = readFileSync(
  new URL("../index.html", import.meta.url),
  "utf8",
);
const bootstrapScript = indexHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1];

const runBootstrap = ({
  storedMode,
  fallbackMode,
  systemDark,
}: {
  storedMode?: string;
  fallbackMode?: string;
  systemDark: boolean;
}) => {
  const storage = new Map<string, string>();
  const dataset: Record<string, string> = {};
  if (storedMode) storage.set(THEME_MODE_STORAGE_KEY, storedMode);
  if (fallbackMode) storage.set("mode", fallbackMode);

  runInNewContext(bootstrapScript ?? "", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    window: {
      matchMedia: () => ({ matches: systemDark }),
    },
    document: {
      documentElement: { dataset },
    },
  });

  return { appliedScheme: dataset.muiColorScheme, storage };
};

describe("theme mode configuration", () => {
  it("uses a DOM selector so manual mode changes can override the OS scheme", () => {
    expect(theme.colorSchemeSelector).toBe(THEME_COLOR_SCHEME_SELECTOR);
    expect(theme.colorSchemeSelector).not.toBe("media");
    expect(theme.getColorSchemeSelector("light")).toBe(
      `[${THEME_COLOR_SCHEME_SELECTOR}="light"] &`,
    );
    expect(theme.getColorSchemeSelector("dark")).toBe(
      `[${THEME_COLOR_SCHEME_SELECTOR}="dark"] &`,
    );
  });

  it("persists the selected mode under the key read during bootstrap", () => {
    expect(THEME_PROVIDER_CONFIG).toEqual({
      defaultMode: "system",
      modeStorageKey: THEME_MODE_STORAGE_KEY,
      storageManager: guardedThemeStorageManager,
      disableTransitionOnChange: false,
    });
    expect(indexHtml).toContain(
      `localStorage.getItem("${THEME_MODE_STORAGE_KEY}")`,
    );
  });

  it("applies the resolved scheme before the app mounts", () => {
    expect(indexHtml).toContain(
      "document.documentElement.dataset.muiColorScheme = resolved",
    );
    expect(indexHtml).toContain(
      `html[${THEME_COLOR_SCHEME_SELECTOR}="light"] body`,
    );
    expect(indexHtml).toContain(
      `html[${THEME_COLOR_SCHEME_SELECTOR}="dark"] body`,
    );

    expect(
      runBootstrap({ storedMode: "light", systemDark: true }).appliedScheme,
    ).toBe("light");
    expect(
      runBootstrap({ storedMode: "dark", systemDark: false }).appliedScheme,
    ).toBe("dark");
    expect(
      runBootstrap({ storedMode: "system", systemDark: false }).appliedScheme,
    ).toBe("light");
  });

  it("reads the legacy fallback without writing it back at startup", () => {
    const { appliedScheme, storage } = runBootstrap({
      fallbackMode: "light",
      systemDark: true,
    });

    expect(appliedScheme).toBe("light");
    expect(storage.has(THEME_MODE_STORAGE_KEY)).toBe(false);
    expect(storage.get("mode")).toBe("light");
  });

  it("reads an existing legacy value through MUI without migrating it", () => {
    const values = new Map([["mode", "light"]]);
    const storageWindow = {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as Window;

    const manager = guardedThemeStorageManager({
      key: THEME_MODE_STORAGE_KEY,
      storageWindow,
    });

    expect(manager.get("system")).toBe("light");
    expect(values.has(THEME_MODE_STORAGE_KEY)).toBe(false);
  });

  it.each([
    ["invalid", "dark", "dark"],
    ["invalid", "invalid", "system"],
    ["light", "dark", "light"],
  ])(
    "keeps bootstrap and MUI aligned for current %s and legacy %s",
    (current, legacy, expected) => {
      const values = new Map([
        [THEME_MODE_STORAGE_KEY, current],
        ["mode", legacy],
      ]);
      const storageWindow = {
        localStorage: { getItem: (key: string) => values.get(key) ?? null },
      } as unknown as Window;
      const manager = guardedThemeStorageManager({
        key: THEME_MODE_STORAGE_KEY,
        storageWindow,
      });
      const hydrated = manager.get("system");
      const { appliedScheme } = runBootstrap({
        storedMode: current,
        fallbackMode: legacy,
        systemDark: false,
      });
      expect(hydrated).toBe(expected);
      expect(appliedScheme).toBe(expected === "system" ? "light" : expected);
      expect(values.get(THEME_MODE_STORAGE_KEY)).toBe(current);
    },
  );

  it("preserves non-mode MUI storage values", () => {
    const storageWindow = {
      localStorage: { getItem: () => "custom-scheme" },
    } as unknown as Window;
    const manager = guardedThemeStorageManager({
      key: "mui-color-scheme",
      storageWindow,
    });
    expect(manager.get("default")).toBe("custom-scheme");
  });

  it("keeps the current MUI mode when both storage keys exist", () => {
    const { appliedScheme, storage } = runBootstrap({
      storedMode: "dark",
      fallbackMode: "light",
      systemDark: false,
    });

    expect(appliedScheme).toBe("dark");
    expect(storage.get(THEME_MODE_STORAGE_KEY)).toBe("dark");
  });

  it("keeps the in-memory theme usable when storage writes fail", () => {
    let attempted = false;
    const storageWindow = {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          attempted = true;
          throw new Error("storage quota exceeded");
        },
      },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    } as unknown as Window;
    const manager = guardedThemeStorageManager({
      key: THEME_MODE_STORAGE_KEY,
      storageWindow,
    });

    expect(() => manager.set("dark")).not.toThrow();
    expect(attempted).toBe(true);
  });

  it("lets selected lucide icons inherit list item color in both schemes", () => {
    const themeSource = readFileSync(
      new URL("./theme.ts", import.meta.url),
      "utf8",
    );
    const listItemButtonBlock = themeSource.slice(
      themeSource.indexOf("MuiListItemButton:"),
      themeSource.indexOf("MuiListItemIcon:"),
    );
    const darkStyleStart = listItemButtonBlock.indexOf('applyStyles("dark"');
    const lightStyleBlock = listItemButtonBlock.slice(0, darkStyleStart);
    const darkStyleBlock = listItemButtonBlock.slice(darkStyleStart);
    const lucideInheritanceRule = /"& svg\.lucide": \{\s*color: "inherit"/g;

    // One declaration, not one per scheme. The inherited colour resolves
    // through the registered variable, so the icon follows the scheme without
    // a second block that would have to stay in sync.
    expect(lightStyleBlock.match(lucideInheritanceRule) ?? []).toHaveLength(1);
    expect(darkStyleBlock).not.toContain("svg.lucide");
    expect(lightStyleBlock).toContain('color: "var(--app-selected-row-fg)"');
  });

  it("shares elevated shadow and press geometry across contained, destructive contained, and flat buttons", () => {
    const buttonConfig = theme.components?.MuiButton;
    const containedOverride = buttonConfig?.styleOverrides?.contained;
    const errorVariant = buttonConfig?.variants?.find(
      (v) =>
        typeof v.props === "object" &&
        v.props !== null &&
        "variant" in v.props &&
        v.props.variant === "contained" &&
        "color" in v.props &&
        v.props.color === "error",
    );
    const flatVariant = buttonConfig?.variants?.find(
      (v) =>
        typeof v.props === "object" &&
        v.props !== null &&
        "variant" in v.props &&
        v.props.variant === "flat",
    );

    expect(typeof containedOverride).toBe("function");
    expect(typeof errorVariant?.style).toBe("function");
    expect(typeof flatVariant?.style).toBe("function");

    const requireStyleFunction = (
      value: unknown,
      name: string,
    ): ((arg: { theme: typeof theme }) => Record<string, any>) => {
      if (typeof value !== "function") {
        throw new Error(`${name} must resolve to a style function`);
      }
      return value as (arg: { theme: typeof theme }) => Record<string, any>;
    };

    const [darkKey] = Object.keys(theme.applyStyles("dark", { color: "red" }));
    const containedStyles = requireStyleFunction(
      containedOverride,
      "MuiButton.contained",
    )({ theme });
    const errorStyles = requireStyleFunction(
      errorVariant?.style,
      "error contained variant",
    )({ theme });
    const flatStyles = requireStyleFunction(
      flatVariant?.style,
      "flat variant",
    )({ theme });

    for (const styles of [containedStyles, errorStyles, flatStyles]) {
      expect(styles.boxShadow).toBe(premiumSurface.light.rest);
      expect(styles["&:hover"]).toMatchObject({
        boxShadow: premiumSurface.light.hover,
        transform: "translateY(-1px)",
      });
      expect(styles["&:active"]).toMatchObject({
        boxShadow: premiumSurface.light.active,
        transform: "scale(0.98) translateY(0)",
      });
      // One tone covers both schemes, so no fill or label is restated for dark.
      // The only scheme difference left is the pressed inset blur, which dark
      // deepens by design, so the dark block carries shadow geometry and
      // nothing else.
      const darkBlock = styles[darkKey] as Record<string, any> | undefined;
      expect(Object.keys(darkBlock ?? {})).toEqual(["&:active"]);
      expect(Object.keys(darkBlock?.["&:active"] ?? {})).toEqual(["boxShadow"]);
      expect(String(styles.color)).toMatch(/^var\(/);
      expect(String(styles.backgroundColor)).toMatch(/^var\(/);
      expect(String(styles["&:hover"].backgroundColor)).toMatch(/^var\(/);
      expect(String(styles["&:active"].backgroundColor)).toMatch(/^var\(/);
    }

    expect(errorStyles.backgroundColor).toBe(theme.vars.palette.error.main);
  });

  it("leaves the caution confirmation on the ordinary contained face", () => {
    const warningVariant = theme.components?.MuiButton?.variants?.find(
      (v) =>
        typeof v.props === "object" &&
        v.props !== null &&
        "variant" in v.props &&
        v.props.variant === "contained" &&
        "color" in v.props &&
        v.props.color === "warning",
    );
    expect(warningVariant).toBeUndefined();
  });

  it("draws a caution as a broken outline over no fill", () => {
    const warningAlert = theme.components?.MuiAlert?.variants?.find(
      (v) =>
        typeof v.props === "object" &&
        v.props !== null &&
        "severity" in v.props &&
        v.props.severity === "warning",
    );
    if (typeof warningAlert?.style !== "function") {
      throw new Error("warning alert variant must resolve to a style");
    }

    const styles = warningAlert.style({ theme }) as Record<string, unknown>;
    expect(styles["&.MuiAlert-root"]).toMatchObject({
      border: `1px dashed ${theme.vars.palette.warning.main}`,
      backgroundColor: "transparent",
      boxShadow: "none",
      color: theme.vars.palette.text.primary,
    });
    expect(styles["& .MuiAlert-icon"]).toMatchObject({
      color: theme.vars.palette.warning.main,
    });
  });
});

describe("document scroll ownership", () => {
  it("clips the document so the app viewport is the only window box", () => {
    const overrides = theme.components?.MuiCssBaseline?.styleOverrides;
    if (typeof overrides !== "function") {
      throw new Error("Expected the baseline overrides to be a function");
    }
    const styles = overrides(theme);
    const clipping = {
      height: "100%",
      overflow: "hidden",
      overscrollBehavior: "none",
    };

    expect(styles).toMatchObject({
      html: clipping,
      body: clipping,
      "#root": { height: "100%" },
    });
  });
});

describe("theme crossfade", () => {
  const baselineStyles = () => {
    const overrides = theme.components?.MuiCssBaseline?.styleOverrides;
    if (typeof overrides !== "function") {
      throw new Error("Expected the baseline overrides to be a function");
    }
    return overrides(theme) as Record<string, unknown>;
  };

  it("animates the palette variables as one inherited value on the root", () => {
    const styles = baselineStyles();

    expect(styles[`html[${THEME_ANIMATE_ATTRIBUTE}]`]).toMatchObject({
      transitionProperty: THEME_CROSSFADE_PROPERTY_LIST,
      transitionDuration: `${THEME_CROSSFADE_DURATION_MS}ms`,
      transitionTimingFunction: THEME_CROSSFADE_EASING,
    });
    expect(THEME_CROSSFADE_PROPERTY_LIST).toContain("--app-palette-level0");
    expect(THEME_CROSSFADE_PROPERTY_LIST).toContain(
      "--app-palette-text-primary",
    );
  });

  it("defines the activity ramp per scheme as registered variables", () => {
    const styles = baselineStyles();

    expect(styles[":root"]).toMatchObject(
      Object.fromEntries(
        activityHeatmapVariables.map(({ name, light }) => [name, light]),
      ),
    );
    expect(styles[`html[${THEME_COLOR_SCHEME_SELECTOR}="dark"]`]).toMatchObject(
      Object.fromEntries(
        activityHeatmapVariables.map(({ name, dark }) => [name, dark]),
      ),
    );
    for (const { name } of activityHeatmapVariables) {
      expect(THEME_CROSSFADE_PROPERTY_LIST).toContain(name);
    }
  });

  it("transitions only the literal paint the variables cannot cover", () => {
    const styles = baselineStyles();

    expect(
      styles[
        `html[${THEME_CROSSFADE_ATTRIBUTE}] *, html[${THEME_CROSSFADE_ATTRIBUTE}] *::before, html[${THEME_CROSSFADE_ATTRIBUTE}] *::after`
      ],
    ).toMatchObject({
      transitionProperty:
        "border-top-color, border-right-color, border-bottom-color, border-left-color, box-shadow",
      transitionDuration: `${THEME_CROSSFADE_DURATION_MS}ms`,
      transitionTimingFunction: THEME_CROSSFADE_EASING,
    });
  });

  it("snaps the root and every descendant when the snap attribute is set", () => {
    const styles = baselineStyles();

    expect(styles[`html[${THEME_SNAP_ATTRIBUTE}]`]).toMatchObject({
      transition: "none !important",
    });
    expect(
      styles[
        `html[${THEME_SNAP_ATTRIBUTE}] *, html[${THEME_SNAP_ATTRIBUTE}] *::before, html[${THEME_SNAP_ATTRIBUTE}] *::after`
      ],
    ).toMatchObject({ transition: "none !important" });
  });

  it("registers each animatable palette variable with the light scheme's value", () => {
    const sheets = theme.generateStyleSheets() as Array<
      Record<string, Record<string, unknown>>
    >;
    const lightRoot =
      sheets.find((sheet) =>
        Object.keys(sheet).some((selector) =>
          selector.includes(THEME_COLOR_SCHEME_SELECTOR),
        ),
      )?.[`:root, [${THEME_COLOR_SCHEME_SELECTOR}="light"]`] ?? {};

    for (const { name, initial } of THEME_CROSSFADE_VARIABLES) {
      if (!name.startsWith("--app-palette-")) {
        continue;
      }
      expect(lightRoot[name], name).toBe(initial);
    }
  });

  it("keeps the chrome wash stops scheme-driven", () => {
    const styles = baselineStyles();

    expect(styles[":root"]).toMatchObject({
      "--app-chrome-wash-top": surfaceAlpha(surfaces.light.level1, 0.7),
      "--app-chrome-wash-bottom": surfaceAlpha(surfaces.light.level0, 0.35),
    });
    expect(styles[`html[${THEME_COLOR_SCHEME_SELECTOR}="dark"]`]).toMatchObject(
      {
        "--app-chrome-wash-top": surfaceAlpha(surfaces.dark.level2, 0.55),
        "--app-chrome-wash-bottom": surfaceAlpha(surfaces.dark.level0, 0.2),
      },
    );
    expect(chromeWash).toBe(
      "linear-gradient(180deg, var(--app-chrome-wash-top) 0%, var(--app-chrome-wash-bottom) 100%)",
    );
  });
});

describe("scrollbar", () => {
  it("paints the resting thumb from a scheme paint, not a light literal", () => {
    const overrides = theme.components?.MuiCssBaseline?.styleOverrides;
    if (typeof overrides !== "function") {
      throw new Error("Expected the baseline overrides to be a function");
    }
    const styles = overrides(theme) as Record<string, unknown>;
    const thumb = styles["*::-webkit-scrollbar-thumb"] as Record<
      string,
      unknown
    >;

    expect(thumb.backgroundColor).toBe("var(--app-scrollbar-thumb)");
    // A light literal leaves the resting thumb near-black on a dark page, so
    // the two schemes must draw from different palette roles.
    const paint = schemePaintVariables.find(
      (entry) => entry.name === "--app-scrollbar-thumb",
    );
    expect(paint?.light).toBe(ink(0.16));
    expect(paint?.dark).toBe(highlight(0.16));
  });
});

describe("reduced motion", () => {
  it("cancels the root palette transition and the literal window", () => {
    const overrides = theme.components?.MuiCssBaseline?.styleOverrides;
    if (typeof overrides !== "function") {
      throw new Error("Expected the baseline overrides to be a function");
    }
    const styles = overrides(theme) as Record<string, unknown>;
    const media = styles["@media (prefers-reduced-motion: reduce)"] as
      Record<string, Record<string, unknown>> | undefined;
    const crossfadeRule = Object.entries(media ?? {}).find(([selector]) =>
      selector.includes(`html[${THEME_CROSSFADE_ATTRIBUTE}] *`),
    );

    expect(
      media?.html,
      "root palette transition inside the media query",
    ).toMatchObject({
      transition: "none !important",
    });
    expect(
      crossfadeRule,
      "literal window inside the media query",
    ).toBeDefined();
    expect(crossfadeRule?.[1]).toMatchObject({
      transitionProperty: "none !important",
    });
  });
});

describe("palette variable consumers", () => {
  it.each([
    "./components/common/CopyableCommand.tsx",
    "./components/home/GettingStartedList.tsx",
    "./styles/dotmatrix.css",
  ])("references variables emitted by the theme in %s", (path) => {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const styles = JSON.stringify(theme.generateStyleSheets());
    for (const [, variable] of source.matchAll(
      /var\((--(?:app|mui)-palette-[\w-]+)/g,
    )) {
      expect(styles, variable).toContain(`"${variable}":`);
    }
  });
});

describe("overlay layering", () => {
  const ladder = [
    LAYERS.tipToaster,
    LAYERS.modal,
    LAYERS.dialogRaised,
    LAYERS.popover,
    LAYERS.windowChrome,
  ];

  it("orders the ladder so a raised dialog sits under every transient surface", () => {
    expect(ladder).toEqual([...ladder].sort((a, b) => a - b));
    expect(new Set(ladder).size).toBe(ladder.length);
    // The bar is not on the ladder. It keeps its own low layer and the dialog
    // surface is inset below it, so a menu opened from the bar paints over the
    // bar the way it always has.
    expect(theme.zIndex.snackbar).toBeGreaterThan(LAYERS.popover);
    expect(theme.zIndex.tooltip).toBeGreaterThan(LAYERS.popover);
    expect(theme.zIndex.modal).toBe(LAYERS.modal);
  });

  it("carries every rung into the theme", () => {
    for (const [name, value] of Object.entries(LAYERS)) {
      expect(theme.zIndex[name as keyof typeof LAYERS], name).toBe(value);
    }
  });

  it("starts the dialog backdrop under the title bar and keeps its clicks", () => {
    expect(titleBarInsetCss).toBe(`var(${TITLE_BAR_INSET_VAR}, 0px)`);
    expect(theme.components?.MuiDialog?.styleOverrides?.backdrop).toEqual({
      top: titleBarInsetCss,
      pointerEvents: "auto",
    });
  });

  it("stops the modal surface taking the bar's clicks", () => {
    const overrides = theme.components?.MuiDialog?.styleOverrides;
    expect(overrides?.root).toEqual({ pointerEvents: "none" });
    const container = overrides?.container as { pointerEvents?: string };
    expect(container.pointerEvents).toBe("none");
    const paper = overrides?.paper as (args: {
      theme: typeof theme;
    }) => Record<string, unknown>;
    expect(paper({ theme }).pointerEvents).toBe("auto");
  });

  it("keeps a fullScreen dialog out of the chrome band", () => {
    const container = theme.components?.MuiDialog?.styleOverrides
      ?.container as {
      variants?: {
        props?: { fullScreen?: boolean };
        style?: Record<string, unknown>;
      }[];
    };
    expect(container.variants).toEqual([
      { props: { fullScreen: true }, style: { paddingTop: titleBarInsetCss } },
    ]);
  });

  it("caps a centred paper under the bar and lets a fullScreen one fill the container", () => {
    const paper = theme.components?.MuiDialog?.styleOverrides?.paper as (args: {
      theme: typeof theme;
    }) => Record<string, unknown>;
    const style = paper({ theme });
    expect(style.maxHeight).toBe(`calc(100% - 64px - ${titleBarInsetCss})`);
    expect(style["&.MuiDialog-paperFullScreen"]).toEqual({ maxHeight: "none" });
  });

  it("lifts popovers above the bar so a menu opened from it is never clipped", () => {
    expect(theme.components?.MuiPopover?.styleOverrides?.root).toEqual({
      zIndex: LAYERS.popover,
    });
  });

  it("lifts an autocomplete popper above the bar, where MUI pins it to the modal rung", () => {
    expect(theme.components?.MuiAutocomplete?.styleOverrides?.popper).toEqual({
      zIndex: LAYERS.popover,
    });
  });
});
