import type { StylingMode } from "@maus-inc/types";
import type { LocalStyleProfile } from "./local-style/local-style.types";

export type WritingStyleSwitchRequest =
  | { channel: "pill" | "arrows" | "cycle-hotkey"; direction: 1 | -1 }
  | { channel: "hotkey"; toneId: string };

export type WritingStyleTransition =
  { kind: "cycle"; direction: 1 | -1 } | { kind: "select"; toneId: string };

export const toWritingStyleTransition = (
  request: WritingStyleSwitchRequest,
): WritingStyleTransition => {
  if (request.channel === "hotkey") {
    return { kind: "select", toneId: request.toneId };
  }
  return { kind: "cycle", direction: request.direction };
};

export type InDictationArrow = "LeftArrow" | "RightArrow";

/**
 * First arrow that just went down. Keys in both sets are already lowercased.
 * Left wins if both edges fire in the same update (they should not).
 */
export const resolveNewlyPressedDictationArrow = (
  current: Set<string>,
  previous: Set<string>,
): InDictationArrow | null => {
  if (current.has("leftarrow") && !previous.has("leftarrow")) {
    return "LeftArrow";
  }
  if (current.has("rightarrow") && !previous.has("rightarrow")) {
    return "RightArrow";
  }
  return null;
};

/**
 * Decides whether a Left/Right press while the dictate key is held should
 * cycle the writing style. Returns the cycle direction, or null when the
 * press must be ignored.
 */
export const resolveInDictationArrowStyleSwitch = (args: {
  enabled: boolean;
  isMainWindow: boolean;
  isActiveDictateSession: boolean;
  isManualStyling: boolean;
  activationHeld: boolean;
  newlyPressed: InDictationArrow | null;
}): "forward" | "backward" | null => {
  if (
    !args.enabled ||
    !args.isMainWindow ||
    !args.isActiveDictateSession ||
    !args.isManualStyling ||
    !args.activationHeld ||
    !args.newlyPressed
  ) {
    return null;
  }
  return args.newlyPressed === "LeftArrow" ? "backward" : "forward";
};

export type TemplateToneConfig = {
  kind: "template";
  promptTemplate: string;
  systemPromptTemplate?: string;
  category?: string;
  outputLength?: string;
  exampleInputOutput?: string;
};

export type StyleToneConfig = {
  kind: "style";
  stylePrompt: string;
  category?: string;
  outputLength?: string;
  exampleInputOutput?: string;
};

export type ToneConfig = TemplateToneConfig | StyleToneConfig;

/**
 * A style id paired with everything it named at the instant it was captured.
 * The pairing is the record: a profile can be deleted while a take is in flight
 * and a cloud style can later hold the same id, so the id alone stops proving
 * what the person selected. "missing" is an id nothing answered for, which is
 * not the same as a cloud style.
 *
 * The profile id and the cloud configuration travel with the kind because the
 * id alone does not decide what runs. A cloud style can be rebound to another
 * local profile, and another style can take the id with a different prompt, so
 * a take that resolved either again at finalization would style the words with
 * a choice the speaker never made.
 */
export type ToneSnapshot = {
  id: string | null;
  kind: "local" | "cloud" | "missing";
  /** The local profile the style runs on, as captured. */
  localProfileId: string | null;
  /**
   * The profile's resolved definition, captured with its id. A profile edited
   * or deleted while a take is in flight must not restyle words the speaker
   * wrote under the version they chose.
   */
  localProfile: LocalStyleProfile | null;
  /** The cloud style's prompt configuration, as captured. */
  cloudConfig: ToneConfig | null;
  /** The cloud style's display name, captured for attribution. */
  name: string | null;
};

const NO_TONE: ToneSnapshot = {
  id: null,
  kind: "missing",
  localProfileId: null,
  localProfile: null,
  cloudConfig: null,
  name: null,
};

/**
 * Tone that post-processing applies to the utterance being finalized.
 *
 * Contract (manual mode): ONE style applies to the WHOLE utterance, and the
 * latest style chosen while recording wins. The tone snapshotted when STOP was
 * initiated is that style, so switching mid-dictation restyles the entire
 * final transcript (not just the words spoken after the switch) and, because
 * the switch also writes `user.selectedToneId`, it becomes the default for the
 * next recording. Switches that arrive after stop live in the live tone and are
 * ignored for this utterance; the start snapshot is the last-resort fallback if
 * no stop snapshot was taken.
 *
 * Automatic mode prefers the app-target tone captured at stop. If the focused
 * app has no assigned tone, fall back to the live tone so finalize still has a
 * concrete style (labeling and post-processing both assume one). Manual mode
 * never consults the app-target tone: that value is the automatic-mode
 * assignment and must not override an explicit manual selection. Styling mode
 * is read at finalize, so a mid-session toggle to automatic picks up the app
 * tone via the automatic branch.
 *
 * Already-inserted realtime text is never restyled here: streamed sessions
 * skip post-processing in DictationStrategy, and a mid-stream switch applies
 * from the next interim segment only.
 */
export const getEffectiveToneAtFinalize = (args: {
  stylingMode: StylingMode;
  toneAtStart: ToneSnapshot;
  toneAtStop: ToneSnapshot;
  liveTone: ToneSnapshot;
  liveSelectionTone: ToneSnapshot;
  appTargetTone: ToneSnapshot;
}): ToneSnapshot => {
  const firstNamed = (...candidates: ToneSnapshot[]): ToneSnapshot =>
    candidates.find((candidate) => candidate.id !== null) ?? NO_TONE;
  return args.stylingMode !== "manual"
    ? firstNamed(args.appTargetTone, args.liveSelectionTone, args.liveTone)
    : firstNamed(args.toneAtStop, args.liveTone, args.toneAtStart);
};

/**
 * Per-utterance tone snapshots. Seed at recording start, overwrite stop
 * when stop is initiated, clear on abort / type-mode / stop teardown.
 */
export type UtteranceToneSnapshotStore = {
  seed: (tone: ToneSnapshot) => void;
  snapshotAtStop: (tone: ToneSnapshot) => void;
  clear: () => void;
  read: () => { start: ToneSnapshot; stop: ToneSnapshot };
};

export const createUtteranceToneSnapshots = (): UtteranceToneSnapshotStore => {
  let start: ToneSnapshot = NO_TONE;
  let stop: ToneSnapshot = NO_TONE;
  return {
    seed(tone) {
      start = tone;
      stop = tone;
    },
    snapshotAtStop(tone) {
      stop = tone;
    },
    clear() {
      start = NO_TONE;
      stop = NO_TONE;
    },
    read() {
      return { start, stop };
    },
  };
};

/** True when every key of any combo is currently held (keys already lowercased). */
export const isActivationComboHeld = (
  combos: string[][],
  keysHeldLower: Set<string>,
): boolean =>
  combos.some((combo) =>
    combo.every((key) => keysHeldLower.has(key.toLowerCase())),
  );

/**
 * What a recording start does with the style the focused app remembers.
 *
 * The app's remembered style was written by an earlier take, so adopting it
 * over a style the person chose after that take would silently undo the newer
 * choice. An explicit choice therefore outranks the remembered style until the
 * app holds it too, at which point there is nothing left to protect and the
 * next start can follow the app again.
 *
 * `liveToneId` is the style the pill names, not the raw stored selection: the
 * recording has to use what the person sees.
 *
 * Protection is per app. `satisfied` says this start already uses the choice,
 * so the caller stops protecting the choice here and nowhere else. An app row
 * that holds the choice while the pill names another style is not satisfied:
 * the recording would use the style the person did not pick.
 * `stale` says the marker no longer names the live selection, so it protects
 * nothing and the caller can drop it.
 */
export type ManualStyleStartDecision =
  | { kind: "adopt"; toneId: string }
  | { kind: "restore"; toneId: string }
  | { kind: "keep"; satisfied: boolean; stale: boolean };

export const resolveManualStyleAtStart = (args: {
  appToneId: string | null;
  activeToneIds: readonly string[];
  liveToneId: string;
  explicitToneId: string | null;
  adoptedToneId: string | null;
}): ManualStyleStartDecision => {
  const {
    appToneId,
    activeToneIds,
    liveToneId,
    explicitToneId,
    adoptedToneId,
  } = args;
  // The live selection names the choice, or it names a tone an app adopted over
  // it, which does not supersede it. Any other value is a newer pick made
  // elsewhere, and that does.
  // A choice naming a style the person deactivated can never be recorded: the
  // recording uses the live selection, which no longer names it, so restoring it
  // would write an inactive style and leave the app on whatever falls back.
  const explicitChoiceIsActive =
    explicitToneId !== null && activeToneIds.includes(explicitToneId);
  const explicitChoiceIsLive =
    explicitChoiceIsActive &&
    (explicitToneId === liveToneId || liveToneId === adoptedToneId);
  if (explicitChoiceIsLive) {
    if (explicitToneId === liveToneId) {
      return {
        kind: "keep",
        satisfied: appToneId === liveToneId,
        stale: false,
      };
    }
    // The app's own style replaced the choice during an earlier start. The
    // choice is still the newest decision for this app, so it goes back. The
    // app already holding the choice does not settle this start: the recording
    // uses the live selection, which is the app's style here, so the choice is
    // restored whether or not the app's row matches it.
    return { kind: "restore", toneId: explicitToneId };
  }
  const appToneIsUsable =
    appToneId !== null && activeToneIds.includes(appToneId);
  if (appToneIsUsable && appToneId !== liveToneId) {
    return { kind: "adopt", toneId: appToneId };
  }
  return { kind: "keep", satisfied: false, stale: explicitToneId !== null };
};
