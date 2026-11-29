/**
 * Verification harness for the settings surface.
 *
 * Renders the REAL `SettingsLayout` and the REAL pages, inside a stand-in for
 * the app shell that reproduces the one thing the shell contributes to a
 * measurement: the width of the navigation rail and the padding of the routed
 * pane. A screenshot taken here has the same geometry as the shipped window,
 * which is the point: the settings surface can be seen, measured and
 * screenshotted at each window size the app allows, outside the Tauri runtime.
 *
 * Nothing here ships. It exists so layout changes can be checked against
 * rendered pixels rather than against the styles that were meant to produce
 * them.
 *
 * Run the preview app and open
 * `/verify-harness/settings.html?page=<page-id>&theme=<light|dark>`; the page
 * ids are the settings route ids (`home`, `dictation`, `ai-models`,
 * `shortcuts`, `appearance`, `privacy-data`, `system`, `account`).
 *
 * The native bridge is faked at the same seam the WebView uses, the
 * `__TAURI_*_INTERNALS__` objects, so no component is mocked or forked. The OS
 * plugin's internals are part of that seam: the app asks the platform for its
 * name while rendering and never resolves until it gets one.
 *
 * The app state is seeded, and empty of user data, with two exceptions the
 * overview reads: a healthy keyboard listener with a bound set of shortcuts, so
 * its Shortcuts card shows rows instead of the loading state it would show in
 * an app that has never dictated, and a successful API-key status, so the
 * provider rows describe a configured machine rather than an unconfigured one.
 *
 * The models card leads each row either with a provider's own mark or, when
 * nothing is configured, with the generic glyph for the job. Which of the two a
 * capture shows is the whole difference `?models=glyphs|providers` exists for,
 * and it defaults to `glyphs`, the state an unconfigured machine is in and the
 * one issue #370 changed: three job glyphs, one vocabulary. `providers` seeds a
 * usable key for each row so the marks can be checked against the artwork.
 */
import "@desktop/styles/fonts.css";
import "@desktop/styles/tokens.css";
import { Box, CssBaseline, Stack, ThemeProvider } from "@mui/material";
import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { IntlProvider } from "react-intl";
import { MemoryRouter, Navigate, Route, Routes } from "react-router-dom";
import { THEME_PROVIDER_CONFIG, theme } from "@desktop/theme";
import { SettingsLayout } from "@desktop/components/settings/SettingsLayout";
import en from "@desktop/i18n/locales/en.json";
import {
  ADD_TO_DICTIONARY_HOTKEY,
  CANCEL_TRANSCRIPTION_HOTKEY,
  DICTATE_HOTKEY,
  OPEN_CHAT_HOTKEY,
} from "@desktop/utils/keyboard.utils";
import type { Hotkey } from "@maus-inc/types";
import type { AppState } from "@desktop/state/app.state";
import type { SettingsApiKey } from "@desktop/state/settings.state";
import { installFakeTauri } from "./fake-tauri";

/**
 * What the settings surface asks the native side for. It reads the platform
 * while rendering, and it subscribes to the events that report a preference
 * changed elsewhere; everything else is state the harness seeds below.
 */
const ANSWERS: Record<string, unknown> = {
  platform: "macos",
  os_type: "macos",
  listen: 0,
  emit: 0,
};

(window as any).__TAURI_OS_PLUGIN_INTERNALS__ = {
  platform: "macos",
  os_type: "macos",
  family: "unix",
  eol: "\n",
  version: "14.0.0",
  arch: "aarch64",
  exe_extension: "",
};

installFakeTauri((cmd) => ANSWERS[cmd.split("|").pop() ?? ""] ?? null);

const params = new URLSearchParams(window.location.search);
const page = params.get("page") ?? "home";
const scheme: "light" | "dark" =
  params.get("theme") === "dark" ? "dark" : "light";

const pages: Record<string, () => Promise<{ default: React.ComponentType }>> = {
  home: () => import("@desktop/components/settings/pages/HomeSettingsPage"),
  dictation: () =>
    import("@desktop/components/settings/pages/DictationSettingsPage"),
  "ai-models": () =>
    import("@desktop/components/settings/pages/AiModelsSettingsPage"),
  shortcuts: () =>
    import("@desktop/components/settings/pages/ShortcutsSettingsPage"),
  appearance: () =>
    import("@desktop/components/settings/pages/AppearanceSettingsPage"),
  "privacy-data": () =>
    import("@desktop/components/settings/pages/PrivacyDataSettingsPage"),
  system: () => import("@desktop/components/settings/pages/SystemSettingsPage"),
  account: () =>
    import("@desktop/components/settings/pages/AccountSettingsPage"),
};

/**
 * A page from the lazy routes, imported on demand like the app's own routes so
 * the harness adds no more to first paint than the shipped menu entry does.
 */
const LazyPage = ({ id }: { id: string }) => {
  const [Page, setPage] = useState<React.ComponentType | null>(null);
  useEffect(() => {
    void pages[id]().then((module) => setPage(() => module.default));
  }, [id]);
  return Page ? <Page /> : null;
};

/**
 * The shortcuts the harness binds, in the shape the hotkey store uses.
 *
 * `actionName` carries the app's action ids rather than display names: the card
 * matches a record to a row by that field, which is why a seed that looked
 * plausible still rendered an empty list.
 */
const HARNESS_HOTKEYS: Hotkey[] = [
  {
    id: "harness-dictate",
    actionName: DICTATE_HOTKEY,
    // Keyboard event codes, which is what the listener stores: a modifier
    // carries its side and a letter is `Key` plus the letter. A display word
    // such as "Ctrl" is not a code, and the badge would draw it as a keycap
    // named Ctrl instead of the platform's own modifier glyph.
    keys: ["ControlLeft", "ShiftLeft", "KeyD"],
  },
  {
    id: "harness-cancel",
    actionName: CANCEL_TRANSCRIPTION_HOTKEY,
    keys: ["ControlLeft", "Escape"],
  },
  { id: "harness-dictionary", actionName: ADD_TO_DICTIONARY_HOTKEY, keys: [] },
  {
    id: "harness-chat",
    actionName: OPEN_CHAT_HOTKEY,
    keys: ["ControlLeft", "ShiftLeft", "KeyC"],
  },
];

/**
 * The API-key records the models card resolves a provider from.
 *
 * `keyFull` stands in for a credential the app could decrypt; without it a row
 * resolves to "not configured" and draws the generic job glyph, which is the
 * state this harness was already showing and the one the card is least often
 * in when a person opens settings.
 */
const HARNESS_API_KEYS: SettingsApiKey[] = [
  {
    id: "harness-groq",
    name: "Groq key",
    provider: "groq",
    createdAt: "2026-01-01T00:00:00.000Z",
    keyFull: "gsk_harness_groq",
    keySuffix: "9f2a",
  },
  {
    id: "harness-openrouter",
    name: "OpenRouter key",
    provider: "openrouter",
    createdAt: "2026-01-02T00:00:00.000Z",
    keyFull: "sk-or_harness_openrouter",
    keySuffix: "11be",
  },
  {
    id: "harness-deepgram",
    name: "Deepgram key",
    provider: "deepgram",
    createdAt: "2026-01-03T00:00:00.000Z",
    keyFull: "dg_harness_deepgram",
    keySuffix: "4c7d",
  },
];

/**
 * Which leading mark the models card should draw, from `?models=`.
 *
 * Read once at module scope rather than through a subscription: the harness
 * seeds the store before first paint and never changes it afterwards, so the
 * value has one lifetime and threading a hook through the seed would suggest a
 * reactivity the harness does not have.
 */
const MODELS_STATE = (() => {
  const requested = new URLSearchParams(window.location.search).get("models");
  return requested === "providers" ? "providers" : "glyphs";
})();

const App = () => {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const { setAppState } = await import("@desktop/store");
        const { INITIAL_APP_STATE } = await import("@desktop/state/app.state");
        const { createDefaultPreferences } =
          await import("@desktop/actions/user-actions-core");
        // No cast: it is an `AppState`, and the cast is what let the invalid
        // `"healthy"` health below through, hiding rows in every capture.
        const state = structuredClone(INITIAL_APP_STATE);
        state.userPrefs = createDefaultPreferences();
        // The Overview's models card leads each row with the provider's own
        // mark when the row resolves to a configured provider, and falls back
        // to the job's generic glyph otherwise. Seeded with only a status, every
        // row resolved to "not configured" and every capture showed the
        // fallback, so the card was verified in the one state it is least often
        // in. These are the app's own records, not a card-specific stub: the
        // API-key page reads the same table, and `keyFull` is what makes a row
        // count as configured rather than as a key awaiting re-entry.
        if (MODELS_STATE === "providers") {
          state.settings.apiKeys = HARNESS_API_KEYS;
          state.settings.apiKeysStatus = "success";
          state.apiKeyById = Object.fromEntries(
            HARNESS_API_KEYS.map((key) => [key.id, { ...key, userId: "u1" }]),
          ) as AppState["apiKeyById"];
          // One provider per row, so the three marks on the card are three
          // different marks rather than the same one three times. The mode has
          // to say "api" as well: the card reports the mode the app would
          // actually dispatch with, so a provider selected under a local mode
          // is not a configured provider and still draws the fallback glyph.
          state.settings.aiTranscription.mode = "api";
          state.settings.aiTranscription.selectedApiKeyId = "harness-groq";
          state.settings.aiPostProcessing.mode = "api";
          state.settings.aiPostProcessing.selectedApiKeyId =
            "harness-openrouter";
          state.settings.agentMode.mode = "api";
          state.settings.agentMode.selectedApiKeyId = "harness-deepgram";
        } else {
          state.settings.apiKeysStatus = "success";
        }
        state.hotkeyStrategy = "listener";
        state.keyboardListenerHealth = "healthy_grab";
        // The Overview's Shortcuts card reports the keys that are bound, and an
        // empty store is what it shows as "Loading" forever. The rest of the
        // surface reads the same records when a shortcut row is opened, so the
        // seed is the app's own shape rather than a card-specific stub.
        state.hotkeyById = Object.fromEntries(
          HARNESS_HOTKEYS.map((hotkey) => [hotkey.id, hotkey]),
        );
        state.settings.hotkeyIds = HARNESS_HOTKEYS.map((hotkey) => hotkey.id);
        state.settings.hotkeysStatus = "success";
        setAppState(state, true);
        setReady(true);
      } catch (cause) {
        setError(String(cause));
      }
    })();
  }, []);

  if (error) {
    return <Box sx={{ p: 2 }}>harness error: {error}</Box>;
  }
  if (!ready) {
    return <Box sx={{ p: 2 }}>loading settings…</Box>;
  }

  return (
    <MemoryRouter initialEntries={[`/dashboard/settings/${page}`]}>
      <Stack
        direction="row"
        sx={{ height: "100vh", width: "100%", overflow: "hidden" }}
      >
        {/* The app's navigation rail, reduced to the width it takes before the
            routed pane starts. Its own contents are irrelevant to a settings
            measurement; its 232px are not. */}
        <Box
          aria-hidden
          sx={{
            display: { xs: "none", sm: "block" },
            width: 232,
            flexShrink: 0,
          }}
        />
        <Box
          sx={{
            flexGrow: 1,
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
            p: { xs: 1, sm: 1.5 },
            pt: { xs: 0.5, sm: 1 },
          }}
        >
          <Box sx={{ flexGrow: 1, minHeight: 0, overflow: "auto" }}>
            <Routes>
              <Route path="/dashboard/settings" element={<SettingsLayout />}>
                <Route
                  index
                  element={<Navigate to="/dashboard/settings/home" replace />}
                />
                {Object.keys(pages).map((id) => (
                  <Route key={id} path={id} element={<LazyPage id={id} />} />
                ))}
              </Route>
            </Routes>
          </Box>
        </Box>
      </Stack>
    </MemoryRouter>
  );
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <IntlProvider locale="en" defaultLocale="en" messages={en}>
      <ThemeProvider
        theme={theme}
        {...THEME_PROVIDER_CONFIG}
        defaultMode={scheme}
      >
        <CssBaseline />
        <App />
      </ThemeProvider>
    </IntlProvider>
  </React.StrictMode>,
);
