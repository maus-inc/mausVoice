import "../styles/fonts.css";
import { CssBaseline } from "@mui/material";
import { ThemeProvider } from "@mui/material/styles";
import React, { useMemo } from "react";
import { IntlProvider } from "react-intl";
import { getIntlConfig } from "../i18n";
import {
  THEME_COLOR_SCHEME_SELECTOR,
  THEME_PROVIDER_CONFIG,
  theme,
} from "../theme";
import { applyDomMutationGuards } from "../utils/dom-guard.utils";
import {
  installGlobalErrorOverlay,
  paintFatalError,
} from "../utils/global-error-overlay.utils";
import { getOrCreateReactRoot } from "../utils/react-root.utils";
import {
  installThemeCrossfadeProperties,
  installThemeSchemeGuard,
} from "../utils/theme-transition.utils";
import { PreviewApp } from "./PreviewApp";
import { applyPreviewDialog } from "./dialog-capture";
import { applyPreviewScenario, previewScenarioFromLocation } from "./runtime";

installGlobalErrorOverlay();
applyDomMutationGuards();
// Same theme seams as the desktop entry, so the simulated desktop animates and
// snaps scheme changes the way the shipped app does.
installThemeCrossfadeProperties();
installThemeSchemeGuard(THEME_COLOR_SCHEME_SELECTOR);
applyPreviewScenario(previewScenarioFromLocation(window.location));
applyPreviewDialog(window.location.search);

const rootElement = document.getElementById("root") as HTMLElement;
const root = getOrCreateReactRoot(rootElement);

const PreviewProviders = ({ children }: { children: React.ReactNode }) => {
  const intlConfig = useMemo(() => getIntlConfig(), []);
  return (
    <React.StrictMode>
      <IntlProvider {...intlConfig}>
        <ThemeProvider theme={theme} {...THEME_PROVIDER_CONFIG}>
          <CssBaseline />
          {children}
        </ThemeProvider>
      </IntlProvider>
    </React.StrictMode>
  );
};

try {
  root.render(
    <PreviewProviders>
      <PreviewApp />
    </PreviewProviders>,
  );
} catch (error) {
  paintFatalError("mausVoice preview failed to start", error);
  throw error;
}
