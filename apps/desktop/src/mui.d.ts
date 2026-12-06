import "@mui/material/styles";
import "@mui/material/Button";
import "@mui/material/Card";
import "@mui/material/Paper";
import "@mui/material/Typography";

declare module "@mui/material/styles" {
  interface CssThemeVariables {
    enabled: true;
  }

  interface Palette {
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
  }
  interface PaletteOptions {
    goldBg?: string;
    goldFg?: string;
    shadow?: string;
    chrome?: string;
    chromeRgb?: string;
    chromeHover?: string;
    chromeActive?: string;
    onChrome?: string;

    level0?: string;
    level1?: string;
    level2?: string;
    level3?: string;
  }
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
