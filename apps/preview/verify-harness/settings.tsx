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
 * capture shows is the whole difference `?models=glyphs|providers|incapable`
 * exists for, and it defaults to `glyphs`, the state an unconfigured machine is
 * in and the one issue #370 changed: three job glyphs, one vocabulary.
 * `providers` seeds a usable key for each row so the marks can be checked
 * against the artwork; `incapable` seeds one usable key on the task it cannot
 * perform, so the row's refusal can be looked at rather than only asserted.
 */
import { Box, Stack } from "@mui/material";
import React, { useEffect, useState } from "react";
import { MemoryRouter, Navigate, Route, Routes } from "react-router-dom";
import { SettingsLayout } from "@desktop/components/settings/SettingsLayout";
import { AIPostProcessingDialog } from "@desktop/components/settings/AIPostProcessingDialog";
import { AITranscriptionDialog } from "@desktop/components/settings/AITranscriptionDialog";
import {
  ADD_TO_DICTIONARY_HOTKEY,
  CANCEL_TRANSCRIPTION_HOTKEY,
  DICTATE_HOTKEY,
  OPEN_CHAT_HOTKEY,
} from "@desktop/utils/keyboard.utils";
import type { Hotkey } from "@maus-inc/types";
import type { AppState } from "@desktop/state/app.state";
import {
  createEmptyLocalTranscriptionModelStatusMap,
  type LocalTranscriptionModelStatusMap,
  type SettingsApiKey,
} from "@desktop/state/settings.state";
import type { LocalWhisperModel } from "@desktop/utils/local-transcription.utils";
import {
  HarnessGate,
  installSettingsBridge,
  renderHarness,
} from "./harness-kit";

installSettingsBridge();

const params = new URLSearchParams(window.location.search);
const page = params.get("page") ?? "home";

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
    postProcessingModel: "llama-3.1-70b-versatile",
  },
  {
    id: "harness-openrouter",
    name: "OpenRouter key",
    provider: "openrouter",
    createdAt: "2026-01-02T00:00:00.000Z",
    keyFull: "sk-or_harness_openrouter",
    keySuffix: "11be",
    postProcessingModel: "meta-llama/llama-3.1-70b-instruct",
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

/**
 * A key whose provider cannot perform the task it is selected for, from
 * `?models=incapable`.
 *
 * This is a real configuration rather than an invented one: a saved Claude key
 * is a legitimate post-processing credential, and setting it as the
 * transcription key is the mistake the row has to survive. `getTranscriptionPrefs`
 * refuses that provider and runs the dictation locally, so the row that shows
 * "Configured" here would be describing something the app does not do. The
 * harness seeds the mistake so the row's answer to it can be looked at, which a
 * unit test can assert but not show.
 */
const INCAPABLE_STATE = (() => {
  const requested = new URLSearchParams(window.location.search).get("models");
  return requested === "incapable";
})();

/**
 * The local model catalogue, opened over the Dictation page, from
 * `?catalogue=states`.
 *
 * The catalogue only exists in local mode and only inside a dialog the app's
 * root mounts against a store flag, so the settings harness drew neither, and a
 * row state that exists only while a transfer is part-way through a pause could
 * not be looked at at all. This scenario seeds one row per state the catalogue
 * can be in, on one machine, so a single frame shows whether the columns still
 * line up when the words in them differ in length. Nothing else changes: the
 * same components, the same bridge, the same providers.
 *
 * The states are the ones `resolveLocalModelPresentation` can return, and the
 * active model is a downloaded one so the selected check is drawn too.
 */
const CATALOGUE_STATE = (() => {
  return (
    new URLSearchParams(window.location.search).get("catalogue") === "states"
  );
})();

const HARNESS_INCAPABLE_KEY: SettingsApiKey = {
  id: "harness-claude",
  name: "Work Claude",
  provider: "claude",
  createdAt: "2026-01-04T00:00:00.000Z",
  keyFull: "sk-ant-harness-claude",
  keySuffix: "7e31",
  postProcessingModel: "claude-3-opus",
};

/**
 * The settings-surface seed, applied by the shared gate before first paint.
 * The gate has already cloned the initial state and set default preferences
 * and a resolved API-key status; this adds the records the surface reads.
 */
const seedSettings = (state: AppState): void => {
  // The Overview's models card leads each row with the provider's own mark
  // when the row resolves to a configured provider, and falls back to the
  // job's generic glyph otherwise. Seeded with only a status, every row
  // resolved to "not configured" and every capture showed the fallback, so the
  // card was verified in the one state it is least often in. These are the
  // app's own records, not a card-specific stub: the API-key page reads the
  // same table, and `keyFull` is what makes a row count as configured rather
  // than as a key awaiting re-entry.
  if (INCAPABLE_STATE) {
    // One usable key, chosen for the task it cannot do. The post-processing row
    // gets it too, where it is the correct choice, so one capture shows the
    // same record being right for one task and wrong for the other.
    state.settings.apiKeys = [HARNESS_INCAPABLE_KEY];
    state.apiKeyById = Object.fromEntries(
      [HARNESS_INCAPABLE_KEY].map((key) => [key.id, { ...key, userId: "u1" }]),
    ) as AppState["apiKeyById"];
    state.settings.apiKeysStatus = "success";
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = HARNESS_INCAPABLE_KEY.id;
    state.settings.aiPostProcessing.mode = "api";
    state.settings.aiPostProcessing.selectedApiKeyId = HARNESS_INCAPABLE_KEY.id;
  }
  if (MODELS_STATE === "providers") {
    state.settings.apiKeys = HARNESS_API_KEYS;
    state.apiKeyById = Object.fromEntries(
      HARNESS_API_KEYS.map((key) => [key.id, { ...key, userId: "u1" }]),
    ) as AppState["apiKeyById"];
    // One provider per row, so the three marks on the card are three different
    // marks rather than the same one three times. The mode has to say "api" as
    // well: the card reports the mode the app would actually dispatch with, so
    // a provider selected under a local mode is not a configured provider and
    // still draws the fallback glyph.
    state.settings.aiTranscription.mode = "api";
    state.settings.aiTranscription.selectedApiKeyId = "harness-groq";
    state.settings.aiPostProcessing.mode = "api";
    state.settings.aiPostProcessing.selectedApiKeyId = "harness-openrouter";
    state.settings.agentMode.mode = "api";
    state.settings.agentMode.selectedApiKeyId = "harness-deepgram";
  }
  state.hotkeyStrategy = "listener";
  state.keyboardListenerHealth = "healthy_grab";
  // The Overview's Shortcuts card reports the keys that are bound, and an
  // empty store is what it shows as "Loading" forever. The rest of the surface
  // reads the same records when a shortcut row is opened, so the seed is the
  // app's own shape rather than a card-specific stub.
  state.hotkeyById = Object.fromEntries(
    HARNESS_HOTKEYS.map((hotkey) => [hotkey.id, hotkey]),
  );
  state.settings.hotkeyIds = HARNESS_HOTKEYS.map((hotkey) => hotkey.id);
  state.settings.hotkeysStatus = "success";
  if (CATALOGUE_STATE) {
    seedLocalCatalogue(state);
  }
};

/**
 * One row per state the local catalogue can be in.
 *
 * Written through the app's own state shape (`modelStatuses` and
 * `modelDownloads`), so a row draws itself from the same values a real
 * machine reports. The two failures are the two the catalogue separates: a
 * checked model that will not load, and a runtime that cannot load it at all.
 */
const seedLocalCatalogue = (state: AppState): void => {
  state.settings.aiTranscription.mode = "local";
  state.settings.aiTranscription.modelSize = "parakeet-tdt-0.6b";
  state.settings.aiTranscription.device = "cpu";
  state.settings.aiTranscription.availableDevices = [
    { id: "cpu", name: "CPU", mode: "cpu" },
  ] as AppState["settings"]["aiTranscription"]["availableDevices"];
  state.settings.aiTranscriptionDialogOpen = true;

  const management = state.settings.aiTranscription.localModelManagement;
  const checked = (model: LocalWhisperModel, valid: boolean) => ({
    model,
    downloaded: true,
    checked: true,
    valid,
    fileBytes: 488_000_000,
    validationError: valid ? null : "ggml tensor type mismatch",
  });
  management.modelStatusesLoaded = true;
  management.modelStatuses = {
    ...createEmptyLocalTranscriptionModelStatusMap(),
    "parakeet-tdt-0.6b": checked("parakeet-tdt-0.6b", true),
    base: {
      model: "base",
      downloaded: true,
      checked: false,
      valid: false,
      fileBytes: 148_000_000,
      validationError: null,
    },
    small: checked("small", false),
    "canary-1b": {
      ...checked("canary-1b", false),
      validationError:
        "cannot validate 'canary-1b' without a working ONNX Runtime",
    },
  } as LocalTranscriptionModelStatusMap;
  management.modelDownloads = {
    medium: {
      jobId: "harness-medium",
      model: "medium",
      status: "running",
      bytesDownloaded: 642_000_000,
      totalBytes: 1_530_000_000,
      progress: 0.42,
      error: null,
    },
    turbo: {
      jobId: "harness-turbo",
      model: "turbo",
      status: "paused",
      bytesDownloaded: 1_030_000_000,
      totalBytes: 1_600_000_000,
      progress: 0.64,
      error: null,
    },
    large: {
      jobId: "harness-large",
      model: "large",
      status: "failed",
      bytesDownloaded: 12_000_000,
      totalBytes: 3_100_000_000,
      progress: 0.01,
      error: "The network connection was lost while reading the response.",
    },
  } as AppState["settings"]["aiTranscription"]["localModelManagement"]["modelDownloads"];
};

/** The routed settings panes, kept apart from the shell that frames them. */
const SettingsRoutes = () => (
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
);

/**
 * The rail-plus-pane frame a settings capture is measured inside. The widths
 * and padding are the app's own, so a harness still and an in-app still sit on
 * the same geometry.
 */
const SettingsShell = () => (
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
        <SettingsRoutes />
      </Box>
    </Box>
  </Stack>
);

/**
 * The two AI configuration dialogs, mounted where the app mounts them.
 *
 * A settings row does not render its own dialog: it sets a flag in the store
 * and the app's root renders `AITranscriptionDialog` / `AIPostProcessingDialog`
 * against that flag (see `components/root/RootDialogs.tsx`). The harness framed
 * only the layout and the pages, so a capture could click a provider row, draw
 * the press exactly on the row, and still show no dialog — the click was real
 * and the dialog it opened lived outside the frame. Mounting the two real
 * dialogs here, and only these two, makes the harness show what clicking the
 * row actually does.
 *
 * The rest of `RootDialogs` stays out on purpose: those dialogs belong to
 * surfaces this harness does not draw, and mounting them would put unrelated
 * modal surfaces one seeded flag away from a settings still.
 */
const ProviderDialogs = () => (
  <>
    <AITranscriptionDialog />
    <AIPostProcessingDialog />
  </>
);

const App = () => (
  <HarnessGate seed={seedSettings}>
    <MemoryRouter initialEntries={[`/dashboard/settings/${page}`]}>
      <SettingsShell />
      <ProviderDialogs />
    </MemoryRouter>
  </HarnessGate>
);

renderHarness(<App />);
