import { invoke } from "@tauri-apps/api/core";
import type { Hotkey } from "@maus-inc/types";
import {
  AppState,
  type HotkeyStrategy,
  type KeyboardListenerHealth,
} from "../state/app.state";
import { useAppStore } from "../store";
import { getEffectiveStylingMode } from "./feature.utils";
import { getPlatform } from "./platform.utils";
import { getIsDictationUnlocked } from "./user.utils";
import { getLocalDataClearGeneration } from "./local-data-write-gate";
import { recordHotkeySyncSuccess } from "./hotkey-sync-episode";
import {
  hasPendingHotkeyWrites,
  snapshotHotkeyWrites,
} from "./hotkey-write-queue";

export const DICTATE_HOTKEY = "dictate";
export const AGENT_DICTATE_HOTKEY = "agent-dictate";
export const SWITCH_WRITING_STYLE_FORWARD_HOTKEY =
  "switch-writing-style-forward";
export const SWITCH_WRITING_STYLE_BACKWARD_HOTKEY =
  "switch-writing-style-backward";
export const CANCEL_TRANSCRIPTION_HOTKEY = "cancel-transcription";
export const OPEN_CHAT_HOTKEY = "open-chat";
export const ADD_TO_DICTIONARY_HOTKEY = "add-to-dictionary";
export const ADDITIONAL_LANGUAGE_HOTKEY_PREFIX = "additional-language:";
export const SWITCH_TO_STYLE_HOTKEY_PREFIX = "switch-to-style:";

type CompositorBinding = {
  actionName: string;
  keys: string[];
};

const STATIC_COMPOSITOR_TRIGGER_ACTIONS = [
  DICTATE_HOTKEY,
  AGENT_DICTATE_HOTKEY,
  SWITCH_WRITING_STYLE_FORWARD_HOTKEY,
  SWITCH_WRITING_STYLE_BACKWARD_HOTKEY,
  CANCEL_TRANSCRIPTION_HOTKEY,
  ADD_TO_DICTIONARY_HOTKEY,
];

const isCompositorTriggerAction = (actionName: string): boolean =>
  STATIC_COMPOSITOR_TRIGGER_ACTIONS.includes(actionName) ||
  actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX) ||
  actionName.startsWith(SWITCH_TO_STYLE_HOTKEY_PREFIX);

export const getAdditionalLanguageActionName = (language: string): string =>
  `${ADDITIONAL_LANGUAGE_HOTKEY_PREFIX}${language}`;

const getAdditionalLanguageCode = (actionName: string): string | null => {
  if (!actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX)) {
    return null;
  }

  const raw = actionName.slice(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX.length);
  return raw.length > 0 ? raw : null;
};

export const getSwitchToStyleActionName = (toneId: string): string =>
  `${SWITCH_TO_STYLE_HOTKEY_PREFIX}${toneId}`;

/**
 * Every platform the app builds for, so a default cannot be added for one and
 * forgotten for another.
 *
 * `linux` was missing from this type and from the table below, and the lookup
 * had no branch for it either: on Linux every shortcut that ships with a
 * default came up unbound, which is the one platform where the person is least
 * likely to guess what the key should be. Listing the platforms exhaustively
 * makes the next default a compile error until it is answered for all three.
 *
 * Not `Record<Platform, …>`: `Platform` includes `unknown`, which is the
 * absence of an answer rather than a platform to answer for.
 */
type PlatformHotkeyCombos = {
  macos: string[][];
  windows: string[][];
  linux: string[][];
};

const DEFAULT_HOTKEY_COMBOS: Record<string, PlatformHotkeyCombos> = {
  [DICTATE_HOTKEY]: {
    macos: [["Function"]],
    windows: [["MetaLeft", "ControlLeft"]],
    // Compositor bridges cannot register a modifier-only shortcut. Include a
    // regular key so the Linux default works on both Wayland and X11.
    linux: [["ControlLeft", "AltLeft", "Space"]],
  },
  [CANCEL_TRANSCRIPTION_HOTKEY]: {
    macos: [["Escape"]],
    windows: [["Escape"]],
    linux: [["Escape"]],
  },
  [SWITCH_WRITING_STYLE_FORWARD_HOTKEY]: {
    macos: [["RightArrow"]],
    windows: [["RightArrow"]],
    linux: [["RightArrow"]],
  },
  [SWITCH_WRITING_STYLE_BACKWARD_HOTKEY]: {
    macos: [["LeftArrow"]],
    windows: [["LeftArrow"]],
    linux: [["LeftArrow"]],
  },
};

export const getDefaultHotkeyCombosForAction = (
  actionName: string,
): string[][] => {
  const defaultCombos = DEFAULT_HOTKEY_COMBOS[actionName];
  if (!defaultCombos) {
    return [];
  }

  const platform = getPlatform();
  // `unknown` is the absence of a platform, not a third case to guess at, so it
  // is the one answer that stays empty.
  return platform === "unknown" ? [] : defaultCombos[platform];
};

/**
 * The dictate row the dictation-language save rewrites: the first in id order,
 * cleared rows included. Every other dictate row is re-inserted untouched, so
 * this is also the only dictate binding that dialog's draft owns when it judges
 * conflicts. Shared so the save and the warning cannot drift on which row is
 * the primary, and named by id rather than by a position in the filtered combo
 * list, which drops cleared rows and follows store order.
 */
export const getDictationPrimaryRowId = (rows: Hotkey[]): string | undefined =>
  rows
    .filter((hotkey) => hotkey.actionName === DICTATE_HOTKEY)
    .sort((left, right) => left.id.localeCompare(right.id))[0]?.id;

export const getHotkeyCombosForAction = (
  state: AppState,
  actionName: string,
): string[][] => {
  const configured = Object.values(state.hotkeyById).filter(
    (hotkey) => hotkey.actionName === actionName,
  );
  // An explicit empty binding is a cleared shortcut, not a missing record.
  // Only a genuinely unconfigured action inherits the platform default.
  return configured.length > 0
    ? configured
        .filter((hotkey) => hotkey.keys.length > 0)
        .map((hotkey) => hotkey.keys)
    : getDefaultHotkeyCombosForAction(actionName);
};

export type SwitchToStyleEntry = {
  actionName: string;
  toneId: string;
  toneName: string;
  hotkeyCombos: string[][];
};

export const getSwitchToStyleEntries = (
  state: AppState,
): SwitchToStyleEntry[] =>
  Object.values(state.toneById)
    .filter((tone) => !tone.isDeprecated)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((tone) => ({
      actionName: getSwitchToStyleActionName(tone.id),
      toneId: tone.id,
      toneName: tone.name,
      hotkeyCombos: getHotkeyCombosForAction(
        state,
        getSwitchToStyleActionName(tone.id),
      ),
    }));

/**
 * Action-name prefixes for style-switch hotkeys. The hotkey spam filter may
 * debounce these while the pill is active. Kept in one place so the filter
 * (hotkey-filter.utils.ts) and the release wiring (AppSideEffects keys_held
 * handler) can't drift apart.
 */
export const STYLE_SWITCH_ACTION_PREFIXES: readonly string[] = [
  "switch-writing-style-",
  SWITCH_TO_STYLE_HOTKEY_PREFIX,
];

/**
 * Return the style-switch action names bound to the given physical key.
 *
 * Used to release the hotkey filter's "held" state when the physical key is
 * released — the previous wiring released only on *all* keys up, which never
 * happens during hold-to-talk dictation (the dictate key stays held), wedging
 * style switching after the first press.
 */
export const getStyleSwitchActionNamesForKey = (
  state: AppState,
  key: string,
): string[] => {
  const normalized = key.toLowerCase();
  // Include every configured action covered by the shared debounce prefixes,
  // plus built-ins which can resolve to platform defaults on macOS/Windows.
  // Linux has no default cycle bindings, so absent user configuration there is
  // correctly not releasable: it could not have triggered or become held.
  const isStyleSwitchAction = (actionName: string): boolean =>
    STYLE_SWITCH_ACTION_PREFIXES.some((prefix) =>
      actionName.toLowerCase().startsWith(prefix),
    );
  const actionNames = new Set(
    Object.keys(DEFAULT_HOTKEY_COMBOS).filter(isStyleSwitchAction),
  );
  for (const hotkey of Object.values(state.hotkeyById)) {
    if (isStyleSwitchAction(hotkey.actionName)) {
      actionNames.add(hotkey.actionName);
    }
  }
  return [...actionNames].filter((actionName) =>
    getHotkeyCombosForAction(state, actionName).some((combo) =>
      combo.some((comboKey) => comboKey.toLowerCase() === normalized),
    ),
  );
};

const isHoldActionHotkey = (actionName: string): boolean => {
  return (
    actionName === DICTATE_HOTKEY ||
    actionName === AGENT_DICTATE_HOTKEY ||
    actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX)
  );
};

const isModifierLikeKey = (key: string): boolean => {
  const lower = key.toLowerCase();
  return (
    lower.startsWith("meta") ||
    lower.startsWith("control") ||
    lower.startsWith("shift") ||
    lower.startsWith("alt") ||
    lower.startsWith("option") ||
    lower.startsWith("function")
  );
};

export const isModifierOnlyCombo = (combo: string[]): boolean => {
  return combo.length > 0 && combo.every((key) => isModifierLikeKey(key));
};

const MODIFIER_SIDE_RE = /(Left|Right)$/i;

const appendSideLabel = (base: string, key: string): string => {
  // `match[1]` is the only capture group and it is non-optional in the pattern,
  // so a successful `exec` always yields it. Reading it through `?.[1]` and
  // bailing on `undefined` keeps that fact explicit instead of asserting it.
  const side = MODIFIER_SIDE_RE.exec(key)?.[1];
  if (side === undefined) return base;
  return `${base} ${side.charAt(0).toUpperCase()}`;
};

export const getPrettyKeyName = (key: string): string => {
  const lower = key.toLowerCase();
  if (lower.startsWith("key")) {
    return key.slice(3).toUpperCase();
  }

  if (lower.startsWith("meta")) {
    return appendSideLabel(getPlatform() === "macos" ? "⌘" : "⊞", key);
  }

  if (lower.startsWith("control")) {
    return appendSideLabel(getPlatform() === "macos" ? "⌃" : "Ctrl", key);
  }

  if (lower.startsWith("shift")) {
    return appendSideLabel(getPlatform() === "macos" ? "⇧" : "Shift", key);
  }

  if (lower.startsWith("alt") || lower.startsWith("option")) {
    return appendSideLabel(getPlatform() === "macos" ? "⌥" : "Alt", key);
  }

  if (lower.startsWith("function")) {
    return "Fn";
  }

  if (key === "LeftArrow") return "←";
  if (key === "RightArrow") return "→";
  if (key === "UpArrow") return "↑";
  if (key === "DownArrow") return "↓";

  return key;
};

export type KeycapLegend = {
  /** The glyph or word on the face. */
  label: string;
  /** Side of the board the key sits on, stacked above the label. */
  sublabel?: string;
};

/**
 * Legend for a key drawn on a keycap.
 *
 * A modifier with a side reads as "Left" stacked over the glyph rather than as
 * "Shift L" on one line: the side label is small and sits above the symbol, and
 * the inline form reads like two separate keys.
 */
const KEYCAP_LABELS: Readonly<Record<string, string>> = {
  Space: "SPC",
  Escape: "Esc",
  "⌘": "Cmd",
  "⊞": "Win",
  "⌃": "Ctrl",
  "⌥": "Alt",
  Shift: "⇧",
};

const keycapLabel = (pretty: string): string =>
  Object.hasOwn(KEYCAP_LABELS, pretty) ? KEYCAP_LABELS[pretty] : pretty;

/**
 * Health states in which a listener exists and is on its way to publishing keys.
 *
 * The two proven states are the steady ones: the grab path is alive, or the
 * listen fallback took over and still reports keys.
 *
 * `connected` and `fallback_starting` join them because a child is running and
 * no failure has been reported. `connected` is emitted by the child in shared
 * setup, before its platform loop installs the hook, so a key pressed in that
 * window is not seen yet. `fallback_starting` is the child already inside
 * `rdev::listen()`. Both last until the hook installs, until the child reports
 * `grab_failed`, or until the grace window closes, which is sub-second in the
 * ordinary case and repeats after every restart, wake, unlock and elevation
 * relaunch.
 *
 * The distinction matters for what reads this set. A stored preference, such as
 * the pill-locate setting, is offered here: the gesture cannot fire in the
 * sub-second before the hook installs because there are no keys to see, and
 * hiding a stored setting for that window is the defect that made the row look
 * missing on Windows. A one-shot action must not treat these two as proof, and
 * the failure notice does not: it uses `PROVEN_HEALTH`.
 *
 * Every other state means no child is publishing keys: `starting` has no child
 * yet, `grab_failed` is the moment between a failed hook and the listen
 * fallback, and `failed` and `stopped` have none. Something built on a global
 * stream must not claim to work in any of them.
 */
const DELIVERING_HEALTH: ReadonlySet<KeyboardListenerHealth> = new Set([
  "connected",
  "healthy_grab",
  "fallback_starting",
  "degraded_listen_fallback",
]);

/**
 * Health states that have proven a key path alive, not merely started one.
 *
 * The failure notice resets on these rather than on every delivering state:
 * `connected` reports the same child that was just declared dead a moment
 * earlier, so resetting there would let a child that keeps reconnecting and
 * dying re-raise no more than one notice per flap. Proof is the signal that the
 * episode is over.
 */
const PROVEN_HEALTH: ReadonlySet<KeyboardListenerHealth> = new Set([
  "healthy_grab",
  "degraded_listen_fallback",
]);

/** Whether the native listener may be publishing key snapshots right now. */
export const listenerDeliversKeys = (health: KeyboardListenerHealth): boolean =>
  DELIVERING_HEALTH.has(health);

/** Whether the native listener has proven a key path alive. */
export const listenerIsProvenHealthy = (
  health: KeyboardListenerHealth,
): boolean => PROVEN_HEALTH.has(health);

/**
 * Whether this build is receiving a global key stream right now.
 *
 * The strategy says whether a global source exists at all: macOS, Windows and
 * Linux X11 run the native listener, while a Wayland session runs the
 * compositor bridge instead, which registers chords and publishes no key
 * stream. Health says whether that source is publishing snapshots, which is the
 * only thing a gesture with no window focus can be detected from.
 *
 * Both halves are asked in one place because the answer is read in two: the
 * settings row decides whether to offer the gesture, and the detector decides
 * whether to watch for it. Two spellings of the same rule drift, and the pair
 * that disagreed is what advertised a gesture on a dead listener and then hid
 * one that was still arriving.
 */
export const globalKeyStreamIsLive = (
  strategy: HotkeyStrategy | null,
  health: KeyboardListenerHealth,
): boolean => strategy === "listener" && listenerDeliversKeys(health);

/**
 * Applies the startup health seed, unless a health event landed while the read
 * was pending.
 *
 * The seed exists because events emitted before the subscription registered are
 * lost, and the store would sit at its initial `stopped`. A seed that lands after
 * such an event would replace the newer value with an older snapshot, and the
 * native side does not repeat an unchanged state, so the stale value would stay
 * until the next transition, leaving a live listener reading as not live.
 *
 * The check and the write happen in one synchronous block, so no event callback
 * can slip in between them and be overwritten by the value it replaced.
 */
export const seedListenerHealth = async (
  readHealth: () => Promise<KeyboardListenerHealth>,
  hasNewerEvent: () => boolean,
  apply: (health: KeyboardListenerHealth) => void,
): Promise<void> => {
  const health = await readHealth();
  if (hasNewerEvent()) {
    return;
  }
  apply(health);
};

export const getKeycapLegend = (key: string): KeycapLegend => {
  const side = MODIFIER_SIDE_RE.exec(key)?.[1];
  if (side === undefined || !isModifierLikeKey(key))
    return { label: keycapLabel(getPrettyKeyName(key)) };
  const base = getPrettyKeyName(key.slice(0, -side.length));
  return {
    label: keycapLabel(base),
    sublabel: side.charAt(0).toUpperCase() + side.slice(1).toLowerCase(),
  };
};

export type AdditionalLanguageEntry = {
  actionName: string;
  language: string;
  hotkeyCombos: string[][];
};

export const getAdditionalLanguageEntries = (
  state: AppState,
): AdditionalLanguageEntry[] => {
  return Object.values(state.hotkeyById)
    .filter(
      (hotkey) =>
        hotkey &&
        hotkey.actionName.startsWith(ADDITIONAL_LANGUAGE_HOTKEY_PREFIX),
    )
    .map((hotkey) => {
      const language = getAdditionalLanguageCode(hotkey.actionName);
      if (!language) {
        return null;
      }
      return {
        actionName: hotkey.actionName,
        language,
        // Rows represent individual bindings, even when several use the same
        // language. Looking up all combos by action would give each row the
        // first binding and silently overwrite the others on the next save.
        hotkeyCombos: hotkey.keys.length > 0 ? [hotkey.keys] : [],
      };
    })
    .filter((entry): entry is AdditionalLanguageEntry => Boolean(entry));
};

/**
 * Fire-style shortcuts (cancel/switch style) are handled on key release in TS and should not
 * be natively grabbed, so shared shortcuts like Cmd+Z keep working.
 */
const isActionGrabbable = (state: AppState, actionName: string): boolean => {
  if (actionName === CANCEL_TRANSCRIPTION_HOTKEY) {
    return state.activeRecordingMode !== null;
  }

  if (
    actionName === SWITCH_WRITING_STYLE_FORWARD_HOTKEY ||
    actionName === SWITCH_WRITING_STYLE_BACKWARD_HOTKEY
  ) {
    return (
      state.activeRecordingMode !== null &&
      getEffectiveStylingMode(state) === "manual"
    );
  }

  if (actionName === DICTATE_HOTKEY || actionName === AGENT_DICTATE_HOTKEY) {
    return getIsDictationUnlocked(state);
  }

  return true;
};

const collectActionNames = (state: AppState): Set<string> => {
  const actionNames = new Set<string>();
  for (const hotkey of Object.values(state.hotkeyById)) {
    if (hotkey.keys.length > 0) {
      actionNames.add(hotkey.actionName);
    }
  }
  for (const name of Object.keys(DEFAULT_HOTKEY_COMBOS)) {
    actionNames.add(name);
  }
  return actionNames;
};

const collectCombosForAction = (
  state: AppState,
  actionName: string,
): { grabbable: string[][]; primaryNonModifier: string[] | null } => {
  const actionCombos = getHotkeyCombosForAction(state, actionName);
  const grabbable: string[][] = [];
  let primaryNonModifier: string[] | null = null;

  if (!isActionGrabbable(state, actionName)) {
    return { grabbable, primaryNonModifier };
  }

  for (const combo of actionCombos) {
    if (combo.length === 0) {
      continue;
    }
    // Modifier-only fire hotkeys (e.g. Cmd) must not be natively grabbed:
    // they need key-up handling so supersets like Cmd+Z still pass through.
    if (!isHoldActionHotkey(actionName) && isModifierOnlyCombo(combo)) {
      continue;
    }
    grabbable.push(combo);
    if (primaryNonModifier === null && !isModifierOnlyCombo(combo)) {
      primaryNonModifier = combo;
    }
  }
  return { grabbable, primaryNonModifier };
};

type NativeHotkeySnapshot = {
  combos: string[][];
  compositorBindings: CompositorBinding[];
};

// Each target can finish independently. Retain the idle and recording payloads
// derived from its last confirmed complete snapshot, never from a later
// incomplete store. A generation tag prevents replay after a local-data clear.
type RecordingPayload<T> = {
  idle: T;
  active: T | null;
  pendingCandidate: T | null;
  activeApplied: boolean;
  generation: number;
  databaseRevision: number;
  strategy: HotkeyStrategy | null;
};
let listenerPayload: RecordingPayload<string[][]> | null = null;
let compositorPayload: RecordingPayload<CompositorBinding[]> | null = null;
let recordingDatabaseRevision = 0;

/** A possible database replacement invalidates retained and in-flight payloads. */
export const invalidateRetainedRecordingGrabs = (): void => {
  recordingDatabaseRevision += 1;
};

// An idle sync may retain a recording payload only if that exact payload was
// already confirmed. Computing it from idle state alone could activate a stale
// shortcut that had never actually been grabbed before a failed refresh.
const confirmedRecordingPayload = <T>(
  previous: RecordingPayload<T> | null,
  candidate: T,
  generation: number,
  databaseRevision: number,
  strategy: HotkeyStrategy | null,
): T | null =>
  previous?.generation === generation &&
  previous.databaseRevision === databaseRevision &&
  previous.strategy === strategy &&
  previous.active !== null &&
  JSON.stringify(previous.active) === JSON.stringify(candidate)
    ? previous.active
    : null;

const nativeHotkeySnapshot = (state: AppState): NativeHotkeySnapshot => {
  const combos: string[][] = [];
  const compositorBindings: CompositorBinding[] = [];
  for (const actionName of collectActionNames(state)) {
    const { grabbable, primaryNonModifier } = collectCombosForAction(
      state,
      actionName,
    );
    combos.push(...grabbable);
    if (isCompositorTriggerAction(actionName) && primaryNonModifier) {
      compositorBindings.push({ actionName, keys: primaryNonModifier });
    }
  }
  return { combos, compositorBindings };
};

const isCurrentStrategy = (strategy: HotkeyStrategy | null): boolean =>
  useAppStore.getState().hotkeyStrategy === strategy;

// A successful IPC can finish after a newer complete snapshot has already
// arrived. Do not call that stale push current or send its second target.
const isNativeSnapshotCurrent = (
  strategy: HotkeyStrategy | null,
  snapshot: NativeHotkeySnapshot,
): boolean =>
  isCurrentStrategy(strategy) &&
  JSON.stringify(nativeHotkeySnapshot(useAppStore.getState())) ===
    JSON.stringify(snapshot);

type RetainedNativeSnapshot = {
  hotkeys: AppState["hotkeyById"];
  ids: AppState["settings"]["hotkeyIds"];
  strategy: HotkeyStrategy | null;
  native: NativeHotkeySnapshot;
  writeRevision: number;
};

// Keep only shortcut inputs, not the whole app state, while a native queue is
// waiting. A slow IPC must not retain old transcription or message trees.
const retainNativeSnapshot = (
  state: AppState,
  native = nativeHotkeySnapshot(state),
  writeRevision = snapshotHotkeyWrites().revision,
): RetainedNativeSnapshot => ({
  hotkeys: state.hotkeyById,
  ids: state.settings.hotkeyIds,
  strategy: state.hotkeyStrategy,
  native,
  writeRevision,
});

const isLoadedNativeSnapshotUnchanged = (
  retained: RetainedNativeSnapshot,
): boolean => {
  const latest = useAppStore.getState();
  return (
    retained.hotkeys === latest.hotkeyById &&
    retained.ids === latest.settings.hotkeyIds &&
    retained.writeRevision === snapshotHotkeyWrites().revision &&
    isNativeSnapshotCurrent(retained.strategy, retained.native)
  );
};

// The listener may already have accepted a complete snapshot when a refresh
// makes readiness false. Only finish its compositor half if no write crossed
// that push and the exact loaded snapshot can still be used.
const canCompleteCompositorSnapshot = (
  retained: RetainedNativeSnapshot,
  hadPendingWrite: boolean,
  shouldSync?: () => boolean,
  canContinueLoaded?: () => boolean,
): boolean => {
  const finishPartial =
    !hadPendingWrite &&
    canContinueLoaded?.() &&
    isLoadedNativeSnapshotUnchanged(retained);
  return (
    (!shouldSync || shouldSync() || !!finishPartial) &&
    isNativeSnapshotCurrent(retained.strategy, retained.native)
  );
};

const syncHotkeyCombosToNativeNow = async (
  shouldSync?: () => boolean,
  canContinueLoaded?: () => boolean,
  canUseQueuedSnapshot?: () => boolean,
): Promise<boolean> => {
  if (shouldSync && !shouldSync() && !canUseQueuedSnapshot?.()) return false;
  const state = useAppStore.getState();
  const writeRevision = snapshotHotkeyWrites().revision;
  const hadPendingWrite = hasPendingHotkeyWrites();
  const generation = getLocalDataClearGeneration();
  const databaseRevision = recordingDatabaseRevision;
  const isRecording = state.activeRecordingMode !== null;
  const current = nativeHotkeySnapshot(state);
  const idle = isRecording
    ? nativeHotkeySnapshot({ ...state, activeRecordingMode: null })
    : current;
  const active = isRecording
    ? current
    : nativeHotkeySnapshot({ ...state, activeRecordingMode: "dictate" });

  // A rejected IPC can leave an unknown or partially applied configuration.
  // Until it succeeds, cleanup may only send empty and restoration is unsafe.
  const listenerActive = isRecording
    ? active.combos
    : confirmedRecordingPayload(
        listenerPayload,
        active.combos,
        generation,
        databaseRevision,
        state.hotkeyStrategy,
      );
  listenerPayload = {
    idle: [],
    active: null,
    pendingCandidate: null,
    activeApplied: false,
    generation,
    databaseRevision,
    strategy: state.hotkeyStrategy,
  };
  await invoke("sync_hotkey_combos", { combos: current.combos });
  listenerPayload = {
    idle: idle.combos,
    active: listenerActive,
    pendingCandidate: active.combos,
    activeApplied: isRecording,
    generation,
    databaseRevision,
    strategy: state.hotkeyStrategy,
  };

  if (state.hotkeyStrategy === "bridge") {
    // A refresh can make readiness false after the listener was already
    // updated. Finish only the same last-loaded snapshot, not a newer read or
    // an edit that began and settled during the first IPC. The caller's
    // separate authority guard also rules out pending writes and local clear.
    if (
      !canCompleteCompositorSnapshot(
        retainNativeSnapshot(state, current, writeRevision),
        hadPendingWrite,
        shouldSync,
        canContinueLoaded,
      )
    )
      return false;
    const compositorActive = isRecording
      ? active.compositorBindings
      : confirmedRecordingPayload(
          compositorPayload,
          active.compositorBindings,
          generation,
          databaseRevision,
          state.hotkeyStrategy,
        );
    compositorPayload = {
      idle: [],
      active: null,
      pendingCandidate: null,
      activeApplied: false,
      generation,
      databaseRevision,
      strategy: state.hotkeyStrategy,
    };
    await invoke("sync_compositor_hotkeys", {
      bindings: current.compositorBindings,
    });
    compositorPayload = {
      idle: idle.compositorBindings,
      active: compositorActive,
      pendingCandidate: active.compositorBindings,
      activeApplied: isRecording,
      generation,
      databaseRevision,
      strategy: state.hotkeyStrategy,
    };
  }
  // Readiness may have changed while the final IPC was in flight. A caller
  // saving a draft must not mistake that for activation of the current map.
  const activated =
    (!shouldSync || shouldSync()) &&
    isNativeSnapshotCurrent(state.hotkeyStrategy, current);
  if (activated && generation === getLocalDataClearGeneration()) {
    recordHotkeySyncSuccess(generation);
  }
  return activated;
};

// Serializes native combo syncs. The store subscription in AppSideEffects
// fires this once per grab-relevant change, and those arrive in bursts while
// startup data loads — overlapping calls snapshot `getState()` at call time,
// so an older push could resolve last and leave the native listener grabbing
// a stale combo set. Chaining each run onto the previous one (and reading the
// store when the run actually starts, not when it was requested) guarantees
// the last applied set is always the latest state. A failed run must not
// break the chain for later callers, hence the separate caught `syncQueue`.
// The returned promise is the run itself (NOT `syncQueue`): callers like
// AppSideEffects, hotkey.actions and StyleHotkeysDialog deliberately catch
// rejections to surface native-grab failures — returning the caught queue
// value would silently swallow them.
let syncQueue: Promise<void> = Promise.resolve();

// Automatic callers pass a guard checked after queued work drains and between
// native commands. The optional second guard can retain only the unchanged
// complete snapshot captured while ready, if a later refresh is unready.
/** Returns false when the push is no longer a complete, current activation. */
export const syncHotkeyCombosToNative = (
  shouldSync?: () => boolean,
  canContinueLoaded?: () => boolean,
  onStart?: () => void,
): Promise<boolean> => {
  try {
    const retained =
      canContinueLoaded && shouldSync?.() && !hasPendingHotkeyWrites()
        ? retainNativeSnapshot(useAppStore.getState())
        : null;
    const canUseQueuedSnapshot = () =>
      retained !== null &&
      !!canContinueLoaded?.() &&
      isLoadedNativeSnapshotUnchanged(retained);
    const run = syncQueue.then(() => {
      onStart?.();
      return syncHotkeyCombosToNativeNow(
        shouldSync,
        canContinueLoaded,
        canUseQueuedSnapshot,
      );
    });
    syncQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  } catch (error) {
    // Snapshot capture happens before queueing. Preserve the async contract so
    // callers can report activation failure without invalidating the read.
    return Promise.reject(error);
  }
};

/**
 * A clear must wait for already-dispatched IPC before replacing both native
 * payloads with empty ones. The clear gate prevents new guarded pushes, and
 * this shares their queue so a late pre-clear push cannot outlive teardown.
 */
export const clearNativeHotkeyGrabs = (): Promise<void> => {
  const run = syncQueue.then(async () => {
    const errors: unknown[] = [];
    try {
      await invoke("sync_hotkey_combos", { combos: [] });
    } catch (error) {
      errors.push(error);
    }
    try {
      await invoke("sync_compositor_hotkeys", { bindings: [] });
    } catch (error) {
      errors.push(error);
    }
    listenerPayload = null;
    compositorPayload = null;
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, "Hotkey teardown failed");
  });
  syncQueue = run.catch(() => undefined);
  return run;
};

/**
 * A stop during a failed or pending read must release recording-only grabs.
 * Use the idle sets computed with the last native pushes, never the incomplete
 * current store. Shared combos remain if another action owns them. A database
 * replacement invalidates those idle sets, so only an empty cleanup is safe.
 * This shares the regular queue and rechecks ownership at each IPC.
 */
export const removeRecordingGrabsFromNative = (
  shouldRemove: () => boolean,
): Promise<void> => {
  const run = syncQueue.then(async () => {
    if (!shouldRemove()) return;
    const errors: unknown[] = [];
    const generation = getLocalDataClearGeneration();
    const strategy = useAppStore.getState().hotkeyStrategy;
    const databaseRevision = recordingDatabaseRevision;
    const removeTarget = async <T>(
      payload: RecordingPayload<T> | null,
      empty: T,
      apply: (value: T) => Promise<unknown>,
      forceEmpty = false,
    ): Promise<void> => {
      if (
        !shouldRemove() ||
        !isCurrentStrategy(strategy) ||
        payload?.generation !== generation ||
        payload.strategy !== strategy
      )
        return;
      payload.activeApplied = false;
      try {
        await apply(
          !forceEmpty && payload.databaseRevision === recordingDatabaseRevision
            ? payload.idle
            : empty,
        );
      } catch (error) {
        errors.push(error);
      }
    };
    const removeListener = (forceEmpty = false) =>
      removeTarget(
        listenerPayload,
        [],
        (combos) => invoke("sync_hotkey_combos", { combos }),
        forceEmpty,
      );
    const removeCompositor = (forceEmpty = false) =>
      removeTarget(
        compositorPayload,
        [],
        (bindings) => invoke("sync_compositor_hotkeys", { bindings }),
        forceEmpty,
      );

    await removeListener();
    await removeCompositor();
    // An already-dispatched idle payload cannot be cancelled. If a database
    // retry invalidated it while either target was in flight, follow it with
    // empty payloads before later queued syncs can install the new snapshot.
    if (databaseRevision !== recordingDatabaseRevision) {
      await removeListener(true);
      await removeCompositor(true);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, "Hotkey cleanup failed");
  });
  syncQueue = run.catch(() => undefined);
  return run;
};

const restoreRecordingTarget = async <T>(
  payload: RecordingPayload<T> | null,
  generation: number,
  strategy: HotkeyStrategy | null,
  mayUsePendingCandidate: () => boolean,
  apply: (active: T) => Promise<unknown>,
): Promise<void> => {
  if (
    payload?.generation !== generation ||
    payload.databaseRevision !== recordingDatabaseRevision ||
    payload.strategy !== strategy ||
    payload.activeApplied
  )
    return;
  const active =
    payload.active ??
    (mayUsePendingCandidate() ? payload.pendingCandidate : null);
  if (!active) return;
  await apply(active);
  payload.active = active;
  payload.activeApplied = true;
};

/**
 * A stop cleanup may already be in flight when a new take starts. If a read
 * then blocks normal synchronization, restore only the previously confirmed
 * recording payload, never the incomplete live map. During an optimistic write
 * (with a still-loaded snapshot), the active variant of the last confirmed idle
 * snapshot is also safe; it does not contain any of the pending edits. Both
 * targets share the queue and recheck authority at each native boundary.
 */
export const restoreRecordingGrabsFromNative = (
  shouldRestore: () => boolean,
  mayUsePendingCandidate: () => boolean = () => false,
): Promise<void> => {
  const run = syncQueue.then(async () => {
    if (!shouldRestore()) return;
    const generation = getLocalDataClearGeneration();
    const strategy = useAppStore.getState().hotkeyStrategy;
    const errors: unknown[] = [];
    try {
      await restoreRecordingTarget(
        listenerPayload,
        generation,
        strategy,
        mayUsePendingCandidate,
        (combos) => invoke("sync_hotkey_combos", { combos }),
      );
    } catch (error) {
      errors.push(error);
    }
    if (shouldRestore() && isCurrentStrategy(strategy)) {
      try {
        await restoreRecordingTarget(
          compositorPayload,
          generation,
          strategy,
          mayUsePendingCandidate,
          (bindings) => invoke("sync_compositor_hotkeys", { bindings }),
        );
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, "Hotkey restore failed");
  });
  syncQueue = run.catch(() => undefined);
  return run;
};
