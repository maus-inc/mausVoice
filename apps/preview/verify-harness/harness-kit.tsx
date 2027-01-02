/**
 * Shared scaffolding for the settings-surface verification harnesses.
 *
 * The settings harness and the shortcut-dialogs harness stand up the same
 * fake native bridge, seed the same store base, and mount inside the same
 * providers. Keeping that scaffolding in one place means a capture taken in
 * either harness sits on identical geometry and an identical bridge, and a fix
 * to the stand-in lands in both at once. Nothing here ships.
 */
import "@desktop/styles/fonts.css";
import "@desktop/styles/tokens.css";
import { Box, CssBaseline, ThemeProvider } from "@mui/material";
import React, { useEffect, useState, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import { IntlProvider } from "react-intl";
import { THEME_PROVIDER_CONFIG, theme } from "@desktop/theme";
import en from "@desktop/i18n/locales/en.json";
import type { AppState } from "@desktop/state/app.state";
import { installNativeBridge } from "../src/lib/native-bridge";

/**
 * What the settings surface asks the native side for. It reads the platform
 * while rendering and subscribes to preference-change events; everything else
 * is state the harness seeds.
 */
const ANSWERS: Record<string, unknown> = {
  platform: "macos",
  os_type: "macos",
  listen: 0,
  emit: 0,
  // Answered because the local catalogue prints the machine it will run on,
  // and a capture that cannot read it draws "Device details unavailable"
  // instead of the facts the fit warnings are derived from.
  get_system_capabilities: { ramGb: 8, cpuCores: 8, gpus: [] },
};

/**
 * Install the fake bridge at the same seam the WebView uses, including the OS
 * plugin internals: the app asks the platform for its name while rendering and
 * never resolves until it gets one.
 */
export const installSettingsBridge = (): void => {
  installNativeBridge((cmd) => ANSWERS[cmd.split("|").pop() ?? ""] ?? null);
};

/** The color scheme a capture asks for, from `?theme=`. */
const harnessScheme = (): "light" | "dark" =>
  new URLSearchParams(window.location.search).get("theme") === "dark"
    ? "dark"
    : "light";

/**
 * Seed the store before first paint, then render the harness children.
 *
 * The base every settings capture shares (default preferences, a resolved
 * API-key status) is applied here; `seed` adds the surface-specific records on
 * top. A seeding failure renders as text rather than a blank page, so a broken
 * stand-in is legible in the capture instead of looking like a code fault.
 */
export const HarnessGate = ({
  seed,
  children,
}: {
  seed: (state: AppState) => void;
  children: ReactNode;
}) => {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const seedStore = async () => {
      try {
        const { setAppState } = await import("@desktop/store");
        const { INITIAL_APP_STATE } = await import("@desktop/state/app.state");
        const { createDefaultPreferences } =
          await import("@desktop/actions/user-actions-core");
        const state = structuredClone(INITIAL_APP_STATE);
        state.userPrefs = createDefaultPreferences();
        state.settings.apiKeysStatus = "success";
        seed(state);
        setAppState(state, true);
        setReady(true);
      } catch (cause) {
        setError(String(cause));
      }
    };
    seedStore().catch((cause: unknown) => setError(String(cause)));
  }, [seed]);

  if (error) {
    return <Box sx={{ p: 2 }}>harness error: {error}</Box>;
  }
  if (!ready) {
    return <Box sx={{ p: 2 }}>loading settings…</Box>;
  }
  return children;
};

/** Mount a harness inside the app's own providers, in the requested scheme. */
export const renderHarness = (node: ReactNode): void => {
  const container = document.getElementById("root");
  if (!container) {
    throw new Error("Harness page is missing its #root element");
  }
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <IntlProvider locale="en" defaultLocale="en" messages={en}>
        <ThemeProvider
          theme={theme}
          {...THEME_PROVIDER_CONFIG}
          defaultMode={harnessScheme()}
        >
          <CssBaseline />
          {node}
        </ThemeProvider>
      </IntlProvider>
    </React.StrictMode>,
  );
};
