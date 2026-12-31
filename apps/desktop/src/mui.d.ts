import "@mui/material/styles";
import "@mui/material/Button";
import "@mui/material/Card";
import "@mui/material/Paper";
import "@mui/material/Typography";

declare module "@mui/material/styles" {
  interface CssThemeVariables {
    enabled: true;
  }

  interface Palette extends ProductPalette {}
  interface PaletteOptions extends Partial<ProductPalette> {}
}

declare module "@mui/material/Button" {
  interface ButtonPropsVariantOverrides {
    flat: true;
    chrome: true;
  }
}
declare module "@mui/material/Card" {
  interface CardPropsVariantOverrides {
    flat: true;
  }
}
declare module "@mui/material/Paper" {
  interface PaperPropsVariantOverrides {
    flat: true;
  }
}

declare module "@mui/material/styles" {
  interface TypographyVariants {
    displayLarge: React.CSSProperties;
    displayMedium: React.CSSProperties;
    displaySmall: React.CSSProperties;

    headlineLarge: React.CSSProperties;
    headlineMedium: React.CSSProperties;
    headlineSmall: React.CSSProperties;

    titleLarge: React.CSSProperties;
    titleMedium: React.CSSProperties;
    titleSmall: React.CSSProperties;

    bodyLarge: React.CSSProperties;
    bodyMedium: React.CSSProperties;
    bodySmall: React.CSSProperties;

    labelLarge: React.CSSProperties;
    labelMedium: React.CSSProperties;
    labelSmall: React.CSSProperties;
  }

  /* eslint-disable @typescript-eslint/no-empty-object-type */
  interface TypographyVariantsOptions extends TypographyVariants {}

  /**
   * The product palette's own entries, declared once.
   *
   * `Palette` requires them; `PaletteOptions` makes the same set optional, so a
   * partial palette (a preview demo, a test that stubs one colour) still type
   * checks. Deriving both from one shape means a new entry cannot be added to
   * one interface and forgotten in the other, which is how `chromeRgb` would
   * have been missed, and it keeps the two lists from drifting into a
   * duplication finding.
   */
  interface ProductPalette {
    goldBg: string;
    goldFg: string;
    shadow: string;
    chrome: string;
    /**
     * The chrome accent's own `r, g, b` channel triple, for the places that
     * need an alpha wash the engine can parse (`rgba()`); WebKitGTK drops
     * `color-mix()` inside `box-shadow`, so a slider halo built that way was
     * invisible on Linux.
     */
    chromeRgb: string;
    chromeHover: string;
    chromeActive: string;
    onChrome: string;

    level0: string;
    level1: string;
    level2: string;
    level3: string;

    /**
     * The paint every floating hint wears: tooltips, coach marks and the
     * slider's value bubble. It is a token rather than a computed pair because
     * the two schemes need opposite answers. A light card is the lightest
     * surface the ladder has, so a hint there can only read as above by
     * inverting to ink. In the dark scheme an inverted chip becomes the
     * brightest object on screen, so the hint climbs to `level3` instead.
     */
    tooltipBg: string;
    tooltipFg: string;
  }
}

declare module "@mui/material/Typography" {
  interface TypographyPropsVariantOverrides {
    displayLarge: true;
    displayMedium: true;
    displaySmall: true;

    headlineLarge: true;
    headlineMedium: true;
    headlineSmall: true;

    titleLarge: true;
    titleMedium: true;
    titleSmall: true;

    bodyLarge: true;
    bodyMedium: true;
    bodySmall: true;

    labelLarge: true;
    labelMedium: true;
    labelSmall: true;
  }
}
