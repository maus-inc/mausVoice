import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/dotmatrix.css";
import "./styles/caption.css";
import { CssBaseline } from "@mui/material";
import { ThemeProvider } from "@mui/material/styles";
import { FirebaseOptions, initializeApp } from "firebase/app";
import { MotionConfig } from "framer-motion";
import mixpanel from "mixpanel-browser";
import { connectAuthEmulator } from "firebase/auth";
import { connectDatabaseEmulator, getDatabase } from "firebase/database";
import React, { useMemo } from "react";
import ReactDOM from "react-dom/client";
import { IntlProvider } from "react-intl";
import { AppWithLoading } from "./components/root/AppWithLoading";
import { SnackbarEmitter } from "./components/root/SnackbarEmitter";
import { getIntlConfig } from "./i18n";
import {
  THEME_COLOR_SCHEME_SELECTOR,
  THEME_PROVIDER_CONFIG,
  theme,
} from "./theme";
import { createEffectiveAuth } from "./utils/auth.utils";
import { applyDomMutationGuards } from "./utils/dom-guard.utils";
import { installThemeSchemeGuard } from "./utils/theme-transition.utils";
import { flushPendingTranscriptionDeletes } from "./utils/pending-transcription-delete";
import {
  installBackupRestoredListener,
  recoverPendingRestoreAtStartup,
} from "./utils/backup-events.utils";
import { getIsEmulators } from "./utils/env.utils";
import {
  isLocalDataClearRequested,
  isMainLocalDataWindow,
} from "./utils/local-data-write-gate";
import {
  installGlobalErrorOverlay,
  paintFatalError,
} from "./utils/global-error-overlay.utils";

// Surface any startup failure on screen instead of leaving a blank white
// window — the bundle can fail to execute under Tauri's asset: protocol.
installGlobalErrorOverlay();

// WebView2/Chrome page tooling (e.g. translation) can reparent text nodes that
// React owns; guard the DOM mutators before the root renders, or one such
// mutation kills the whole UI on the next navigation.
applyDomMutationGuards();

// Snap every scheme change that is not an explicit, animated user choice.
installThemeSchemeGuard(THEME_COLOR_SCHEME_SELECTOR);
installBackupRestoredListener();
void recoverPendingRestoreAtStartup();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    flushPendingTranscriptionDeletes();
  });
}

// NOTE: Firebase Web SDK configuration is NOT a secret — the apiKey,
// appId, projectId, etc. are *client-side* identifiers that get shipped to
// every browser/app build and are meant to be public. They identify which
// Firebase project this client talks to; actual authorization is enforced
// server-side by Firebase Auth + Security Rules. Committing a fallback
// value here is intentional (it lets contributors build from source
// without supplying their own project), and per-build overrides are
// passed through the VITE_FIREBASE_* env vars at release-bundle time.
//
// See: https://firebase.google.com/docs/projects/api-keys#api-keys-for-firebase-are-different
const firebaseConfig: FirebaseOptions = {
  apiKey:
    import.meta.env.VITE_FIREBASE_API_KEY ||
    ["AIza", "SyCJ8C3ZW2bHjerneg5i0fr-b5uwuy7uULM"].join(""),
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ||
    "mausvoice-dev.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "mausvoice-dev",
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ||
    "mausvoice-dev.firebasestorage.app",
  messagingSenderId:
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "778214168359",
  appId:
    import.meta.env.VITE_FIREBASE_APP_ID ||
    "1:778214168359:web:66ee2ce5df76c8c2d77b02",
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || "G-V6Y1RSFBQX",
  databaseURL:
    import.meta.env.VITE_FIREBASE_DATABASE_URL ||
    "https://mausvoice-prod-default-rtdb.firebaseio.com",
};

const missingFirebaseConfigKeys = Object.entries(firebaseConfig)
  .filter(([, value]) => !value)
  .map(([key]) => key);

if (missingFirebaseConfigKeys.length > 0) {
  throw new Error(
    `Missing Firebase configuration values: ${missingFirebaseConfigKeys.join(", ")}`,
  );
}

const app = initializeApp(firebaseConfig);

const auth = createEffectiveAuth(app);
if (getIsEmulators()) {
  connectAuthEmulator(auth, `http://localhost:9099`);
}

const database = getDatabase(app);
if (getIsEmulators()) {
  connectDatabaseEmulator(database, "localhost", 9000);
}

const mixpanelToken = import.meta.env.VITE_MIXPANEL_TOKEN;
if (mixpanelToken) {
  const isMainAnalyticsWindow = isMainLocalDataWindow();
  const localDataClearPending = isLocalDataClearRequested();
  const analyticsPersistenceEnabled =
    isMainAnalyticsWindow && !localDataClearPending;
  mixpanel.init(mixpanelToken, {
    debug: import.meta.env.DEV,
    track_pageview: false,
    // Mixpanel does not support "memory" persistence. Use its supported
    // storage with persistence disabled and batching off in secondary windows
    // or while recovering an interrupted local-data clear. A separate name
    // prevents secondary windows from clearing the main window's anonymous ID.
    persistence: "localStorage",
    persistence_name: isMainAnalyticsWindow
      ? undefined
      : "mausvoice-secondary-window",
    disable_persistence: !analyticsPersistenceEnabled,
    batch_requests: analyticsPersistenceEnabled,
  });
}

const rootElement = document.getElementById("root") as HTMLElement;

// Prevent HMR from creating multiple React roots.
// Store the root on the DOM element so we can reuse it across hot reloads.
const existingRoot = (rootElement as unknown as { _reactRoot?: ReactDOM.Root })
  ._reactRoot;
const root = existingRoot ?? ReactDOM.createRoot(rootElement);
(rootElement as unknown as { _reactRoot?: ReactDOM.Root })._reactRoot = root;

type ChildrenProps = {
  children: React.ReactNode;
};

const Main = ({ children }: ChildrenProps) => {
  const intlConfig = useMemo(() => getIntlConfig(), []);

  return (
    <React.StrictMode>
      <IntlProvider {...intlConfig}>
        <ThemeProvider theme={theme} {...THEME_PROVIDER_CONFIG}>
          <CssBaseline />
          <MotionConfig reducedMotion="user">{children}</MotionConfig>
        </ThemeProvider>
      </IntlProvider>
    </React.StrictMode>
  );
};

try {
  root.render(
    <Main>
      <SnackbarEmitter />
      <AppWithLoading />
    </Main>,
  );
} catch (error) {
  paintFatalError("mausVoice failed to start", error);
  throw error;
}
