/**
 * The native seam the preview installs, with the commands a control writes
 * through answered in memory.
 *
 * The preview renders the real components, and a component that saves keeps its
 * state through `invoke` behind the local-data write gate, which refuses a write
 * from any window but `main`. Without the seam a switch shows its optimistic
 * value and then fails the save, so the preview would report a state the app
 * never stores. With it the write completes and the panel behaves as it does in
 * the app.
 *
 * Only the commands the settings surface uses are answered here. Anything else
 * falls through to the caller's fallback, so a command this table does not know
 * cannot silently succeed.
 */
import {
  installFakeTauri,
  type FakeInvoke,
} from "../../verify-harness/fake-tauri";

type OsPluginInternals = NonNullable<Window["__TAURI_OS_PLUGIN_INTERNALS__"]>;

const OS_INTERNALS: OsPluginInternals = {
  platform: "macos",
  os_type: "macos",
  family: "unix",
  eol: "\n",
  version: "14.0.0",
  arch: "aarch64",
  exe_extension: "",
};

export const createNativeAnswers = (
  fallback: FakeInvoke = () => null,
): FakeInvoke => {
  // The row the last save stored, so a read after a write returns it the way
  // the backend does. Without it a control could look saved from store state
  // the transport never held.
  let saved: unknown = null;
  return (cmd, args) => {
    switch (cmd.split("|").pop()) {
      // The repository maps the saved record back with `fromLocalPreferences`,
      // and the payload it sent is that same record, so echoing it is the save.
      case "user_preferences_set":
        saved = args?.preferences ?? null;
        return saved;
      case "user_preferences_get":
        return saved;
      case "app_target_list":
        return [];
      case "app_target_upsert":
        return args?.args ?? null;
      // The preview tab is a focused, unmaximised window. Answered with null,
      // the title bar stores a non-boolean and paints its controls dimmed.
      case "is_focused":
        return true;
      case "is_maximized":
        return false;
      default:
        return fallback(cmd, args);
    }
  };
};

export const installNativeBridge = (fallback?: FakeInvoke): void => {
  window.__TAURI_OS_PLUGIN_INTERNALS__ = OS_INTERNALS;
  installFakeTauri(createNativeAnswers(fallback));
};
