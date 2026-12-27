/** Preview entry — mirrors the desktop provider stack (Intl + real theme)
 *  then adds the spec-override layers (derived theme + CSS vars). */
import "./preview.css";
import { CssBaseline } from "@mui/material";
import { ThemeProvider } from "@mui/material/styles";
import React from "react";
import ReactDOM from "react-dom/client";
import { IntlProvider } from "react-intl";
import {
  THEME_COLOR_SCHEME_SELECTOR,
  THEME_PROVIDER_CONFIG,
  theme,
} from "@desktop/theme";
import {
  installThemeCrossfadeProperties,
  installThemeSchemeGuard,
} from "@desktop/utils/theme-transition.utils";
import { installNativeBridge } from "./lib/native-bridge";
import { ContextMenuProvider } from "@desktop/components/common/ContextMenu";
import { App } from "./App";
import {
  PaletteOverrideStyle,
  PatchedThemeProvider,
  SpecProvider,
} from "./lib/spec-store";

// Same guard as the desktop entry: snap every non-crossfade scheme change.
installThemeCrossfadeProperties();
installThemeSchemeGuard(THEME_COLOR_SCHEME_SELECTOR);

// The preview renders the real components, so it installs the native seam they
// save through. Without it a control shows its optimistic value and the save is
// refused, which reads as a preview of a state the app never stores.
installNativeBridge();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <IntlProvider locale="en" defaultLocale="en" messages={{}}>
      <ThemeProvider theme={theme} {...THEME_PROVIDER_CONFIG}>
        <CssBaseline />
        <SpecProvider>
          <PaletteOverrideStyle />
          <PatchedThemeProvider>
            <ContextMenuProvider>
              <App />
            </ContextMenuProvider>
          </PatchedThemeProvider>
        </SpecProvider>
      </ThemeProvider>
    </IntlProvider>
  </React.StrictMode>,
);
