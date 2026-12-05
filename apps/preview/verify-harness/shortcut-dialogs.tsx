/**
 * Verification harness for the shortcut configuration dialogs.
 *
 * Renders the REAL `ShortcutsDialog`, `StyleHotkeysDialog` and
 * `DictationLanguageDialog` against a fake native bridge, with the store seeded
 * so each surface shows the states issue #438 cares about: named conflicts, the
 * additional-binding ordinals, the manual-styling pair, and the empty style
 * list. The dialogs live in `RootDialogs`, which the settings harness does not
 * mount, so this page is the one place their rendered pixels can be checked
 * outside the Tauri runtime. Nothing here ships.
 *
 * Open `/verify-harness/shortcut-dialogs.html?dialog=<shortcuts|styles|language>
 * &theme=<light|dark>&scenario=<populated|conflict|kept|defaults|empty>`.
 */
import { Box } from "@mui/material";
import React from "react";
import { ShortcutsDialog } from "@desktop/components/settings/ShortcutsDialog";
import { StyleHotkeysDialog } from "@desktop/components/settings/StyleHotkeysDialog";
import { DictationLanguageDialog } from "@desktop/components/settings/DictationLanguageDialog";
import {
  ADD_TO_DICTIONARY_HOTKEY,
  AGENT_DICTATE_HOTKEY,
  CANCEL_TRANSCRIPTION_HOTKEY,
  DICTATE_HOTKEY,
  OPEN_CHAT_HOTKEY,
  SWITCH_WRITING_STYLE_BACKWARD_HOTKEY,
  SWITCH_WRITING_STYLE_FORWARD_HOTKEY,
  getAdditionalLanguageActionName,
  getSwitchToStyleActionName,
} from "@desktop/utils/keyboard.utils";
import { LOCAL_USER_ID } from "@desktop/utils/user.utils";
import type { AppState } from "@desktop/state/app.state";
import type { Hotkey, Tone, User } from "@maus-inc/types";
import {
  HarnessGate,
  installSettingsBridge,
  renderHarness,
} from "./harness-kit";

installSettingsBridge();

const params = new URLSearchParams(window.location.search);
const dialog = params.get("dialog") ?? "shortcuts";
const scenario = params.get("scenario") ?? "populated";

const tone = (id: string, name: string, sortOrder: number): Tone => ({
  id,
  name,
  promptTemplate: "",
  isSystem: false,
  createdAt: 1,
  sortOrder,
});

const hotkey = (id: string, actionName: string, keys: string[]): Hotkey => ({
  id,
  actionName,
  keys,
});

/** A signed-in local user who dictates manually, so the style pair is listed. */
const seedUser = (state: AppState): void => {
  const user: User = {
    id: LOCAL_USER_ID,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    name: "Harness",
    onboarded: true,
    playInteractionChime: true,
    hasFinishedTutorial: true,
    wordsThisMonth: 0,
    wordsTotal: 0,
    stylingMode: "manual",
    preferredLanguage: "en",
  };
  state.userById[LOCAL_USER_ID] = user;
};

/** The general hotkeys every populated scenario binds, in store order. */
const baseHotkeys = (): Hotkey[] => [
  hotkey("h-dictate", DICTATE_HOTKEY, ["ControlLeft", "ShiftLeft", "KeyD"]),
  hotkey("h-agent", AGENT_DICTATE_HOTKEY, ["ControlLeft", "ShiftLeft", "KeyA"]),
  hotkey("h-cancel", CANCEL_TRANSCRIPTION_HOTKEY, ["ControlLeft", "Escape"]),
  hotkey("h-chat", OPEN_CHAT_HOTKEY, ["ControlLeft", "ShiftLeft", "KeyC"]),
  hotkey("h-dictionary", ADD_TO_DICTIONARY_HOTKEY, []),
  hotkey("h-next-style", SWITCH_WRITING_STYLE_FORWARD_HOTKEY, [
    "ControlLeft",
    "ShiftLeft",
    "Period",
  ]),
  hotkey("h-prev-style", SWITCH_WRITING_STYLE_BACKWARD_HOTKEY, [
    "ControlLeft",
    "ShiftLeft",
    "Comma",
  ]),
  hotkey("h-lang-es", getAdditionalLanguageActionName("es"), ["KeyE"]),
  hotkey("h-lang-fr", getAdditionalLanguageActionName("fr"), ["KeyF"]),
];

/**
 * Overlaps the surfaces must name: the cancel key is a subset of the dictate
 * combo, and the two language rows share a key.
 */
const conflictHotkeys = (): Hotkey[] => {
  const hotkeys = baseHotkeys();
  hotkeys[0] = hotkey("h-dictate", DICTATE_HOTKEY, ["ControlLeft", "KeyD"]);
  hotkeys[2] = hotkey("h-cancel", CANCEL_TRANSCRIPTION_HOTKEY, ["ControlLeft"]);
  hotkeys[7] = hotkey("h-lang-es", getAdditionalLanguageActionName("es"), [
    "KeyE",
  ]);
  hotkeys[8] = hotkey("h-lang-fr", getAdditionalLanguageActionName("fr"), [
    "KeyE",
  ]);
  return hotkeys;
};

/**
 * A second "Hold to dictate" binding added through Keyboard shortcuts, sharing
 * the Spanish row's key. The language save re-inserts it untouched, so the
 * language row has to name it even though the dialog only displays the first.
 */
const keptBindingHotkeys = (): Hotkey[] => {
  const hotkeys = baseHotkeys();
  hotkeys.push(hotkey("h-dictate-second", DICTATE_HOTKEY, ["KeyE"]));
  return hotkeys;
};

/**
 * The platform-default dictate key (so its row reads "Default"), an unbound
 * cancel key (so it reads "Set hotkey"), and a second assistant binding (so the
 * "Additional shortcut 1" ordinal shows).
 */
const defaultHotkeys = (): Hotkey[] => {
  const hotkeys = baseHotkeys();
  hotkeys[0] = hotkey("h-dictate", DICTATE_HOTKEY, ["Function"]);
  hotkeys[2] = hotkey("h-cancel", CANCEL_TRANSCRIPTION_HOTKEY, []);
  hotkeys.push(hotkey("h-agent-extra", AGENT_DICTATE_HOTKEY, ["KeyG"]));
  return hotkeys;
};

const hotkeysForScenario = (): Hotkey[] => {
  if (scenario === "conflict") return conflictHotkeys();
  if (scenario === "kept") return keptBindingHotkeys();
  if (scenario === "defaults") return defaultHotkeys();
  return baseHotkeys();
};

/** Two styles, sharing a key in the conflict scenario so each names the other. */
const seedStyles = (state: AppState): void => {
  if (scenario === "empty") return;
  const tones = [tone("t1", "Meeting notes", 0), tone("t2", "Casual", 1)];
  state.toneById = Object.fromEntries(tones.map((entry) => [entry.id, entry]));
  const styleKeys =
    scenario === "conflict" ? [["KeyM"], ["KeyM"]] : [["KeyM"], ["KeyN"]];
  tones.forEach((entry, index) => {
    const binding = hotkey(
      `h-style-${entry.id}`,
      getSwitchToStyleActionName(entry.id),
      styleKeys[index],
    );
    state.hotkeyById[binding.id] = binding;
    state.settings.hotkeyIds.push(binding.id);
  });
};

const openRequestedDialog = (state: AppState): void => {
  if (dialog === "shortcuts") state.settings.shortcutsDialogOpen = true;
  else if (dialog === "styles") state.settings.styleHotkeysDialogOpen = true;
  else state.settings.dictationLanguageDialogOpen = true;
};

const seedShortcuts = (state: AppState): void => {
  state.hotkeyStrategy = "listener";
  state.keyboardListenerHealth = "healthy_grab";
  state.settings.hotkeysStatus = "success";
  state.tones.status = "success";
  state.local.assistantModeEnabled = true;
  seedUser(state);
  const hotkeys = hotkeysForScenario();
  state.hotkeyById = Object.fromEntries(
    hotkeys.map((entry) => [entry.id, entry]),
  );
  state.settings.hotkeyIds = hotkeys.map((entry) => entry.id);
  seedStyles(state);
  openRequestedDialog(state);
};

const App = () => (
  <HarnessGate seed={seedShortcuts}>
    <Box sx={{ height: "100vh", width: "100%", bgcolor: "background.default" }}>
      <ShortcutsDialog />
      <StyleHotkeysDialog />
      <DictationLanguageDialog />
    </Box>
  </HarnessGate>
);

renderHarness(<App />);
