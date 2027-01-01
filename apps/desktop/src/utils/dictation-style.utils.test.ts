import { describe, expect, it } from "vitest";
import type { StylingMode } from "@maus-inc/types";
import {
  createUtteranceToneSnapshots,
  getEffectiveToneAtFinalize,
  isActivationComboHeld,
  resolveInDictationArrowStyleSwitch,
  resolveManualStyleAtStart,
  resolveNewlyPressedDictationArrow,
  toWritingStyleTransition,
  type ToneSnapshot,
} from "./dictation-style.utils";

const START = "polished";
const SWITCHED = "email";
const APP_TARGET = "formal";

/** The ids alone, mapped onto snapshots whose kind the id tests ignore. */
type FinalizeIds = {
  stylingMode: StylingMode;
  toneIdAtStart: string | null;
  toneIdAtStop: string | null;
  liveSelectedToneId: string | null;
  appTargetToneId: string | null;
};

/** A snapshot of `id` whose capture the id-only assertions below ignore. */
const snap = (
  id: string | null,
  kind: ToneSnapshot["kind"] = "missing",
): ToneSnapshot => ({
  id,
  kind,
  localProfileId: null,
  localProfile: null,
  cloudConfig: null,
  name: null,
});

const finalizeId = (args: FinalizeIds): string | null =>
  getEffectiveToneAtFinalize({
    stylingMode: args.stylingMode,
    toneAtStart: snap(args.toneIdAtStart),
    toneAtStop: snap(args.toneIdAtStop),
    liveTone: snap(args.liveSelectedToneId),
    liveSelectionTone: snap(args.liveSelectedToneId),
    appTargetTone: snap(args.appTargetToneId),
  }).id;

const manual = (overrides: Partial<FinalizeIds> = {}): FinalizeIds => ({
  stylingMode: "manual",
  toneIdAtStart: START,
  toneIdAtStop: START,
  liveSelectedToneId: START,
  appTargetToneId: APP_TARGET,
  ...overrides,
});

describe("the finalize tone precedence", () => {
  it("styles the whole utterance with a switch made mid-dictation", () => {
    // Contract: one style applies to the WHOLE utterance and the latest
    // style chosen while recording wins, so a mid-dictation switch restyles
    // the entire final transcript rather than only the next recording.
    expect(
      finalizeId(
        manual({
          toneIdAtStop: SWITCHED,
          liveSelectedToneId: SWITCHED,
        }),
      ),
    ).toBe(SWITCHED);
  });

  it("applies a switch made during a streaming session to the final text", () => {
    expect(
      finalizeId(
        manual({
          toneIdAtStop: SWITCHED,
          liveSelectedToneId: SWITCHED,
        }),
      ),
    ).toBe(SWITCHED);
  });

  it("ignores a switch that arrives after stop has snapshotted the tone", () => {
    expect(
      finalizeId(
        manual({
          toneIdAtStop: START,
          liveSelectedToneId: SWITCHED,
        }),
      ),
    ).toBe(START);
  });

  it("uses the app-target tone in automatic mode regardless of manual switches", () => {
    expect(
      finalizeId({
        stylingMode: "app",
        toneIdAtStart: START,
        toneIdAtStop: SWITCHED,
        liveSelectedToneId: SWITCHED,
        appTargetToneId: APP_TARGET,
      }),
    ).toBe(APP_TARGET);
  });

  it("falls back to the live selection in automatic mode when the app has no tone", () => {
    expect(
      finalizeId({
        stylingMode: "app",
        toneIdAtStart: START,
        toneIdAtStop: SWITCHED,
        liveSelectedToneId: SWITCHED,
        appTargetToneId: null,
      }),
    ).toBe(SWITCHED);
  });

  it("falls back to the live selection when the stop snapshot is missing", () => {
    expect(
      finalizeId(
        manual({
          toneIdAtStop: null,
          liveSelectedToneId: SWITCHED,
        }),
      ),
    ).toBe(SWITCHED);
  });

  it("falls back to the start-time tone when stop and live are missing", () => {
    expect(
      finalizeId(
        manual({
          toneIdAtStop: null,
          liveSelectedToneId: null,
        }),
      ),
    ).toBe(START);
  });

  it("does not fall back to the app-target tone in manual mode", () => {
    expect(
      finalizeId(
        manual({
          toneIdAtStart: null,
          toneIdAtStop: null,
          liveSelectedToneId: null,
          appTargetToneId: APP_TARGET,
        }),
      ),
    ).toBeNull();
  });
});

describe("toWritingStyleTransition", () => {
  it("maps every cycle channel to the same cycle transition", () => {
    const pill = toWritingStyleTransition({ channel: "pill", direction: 1 });
    const arrows = toWritingStyleTransition({
      channel: "arrows",
      direction: 1,
    });
    const cycleHotkey = toWritingStyleTransition({
      channel: "cycle-hotkey",
      direction: 1,
    });

    expect(pill).toEqual({ kind: "cycle", direction: 1 });
    expect(arrows).toEqual(pill);
    expect(cycleHotkey).toEqual(pill);
  });

  it("maps a style-select hotkey to a select transition", () => {
    expect(
      toWritingStyleTransition({ channel: "hotkey", toneId: SWITCHED }),
    ).toEqual({ kind: "select", toneId: SWITCHED });
  });
});

describe("resolveNewlyPressedDictationArrow", () => {
  it("returns LeftArrow when left just went down", () => {
    expect(
      resolveNewlyPressedDictationArrow(new Set(["leftarrow"]), new Set()),
    ).toBe("LeftArrow");
  });

  it("returns RightArrow when right just went down", () => {
    expect(
      resolveNewlyPressedDictationArrow(new Set(["rightarrow"]), new Set()),
    ).toBe("RightArrow");
  });

  it("returns null when the arrow was already held", () => {
    expect(
      resolveNewlyPressedDictationArrow(
        new Set(["leftarrow"]),
        new Set(["leftarrow"]),
      ),
    ).toBeNull();
  });
});

describe("resolveInDictationArrowStyleSwitch", () => {
  const ready = {
    enabled: true,
    isMainWindow: true,
    isActiveDictateSession: true,
    isManualStyling: true,
    activationHeld: true,
    newlyPressed: "RightArrow" as const,
  };

  it("cycles forward on a newly pressed RightArrow while the dictate key is held", () => {
    expect(resolveInDictationArrowStyleSwitch(ready)).toBe("forward");
  });

  it("cycles backward on a newly pressed LeftArrow while the dictate key is held", () => {
    expect(
      resolveInDictationArrowStyleSwitch({
        ...ready,
        newlyPressed: "LeftArrow",
      }),
    ).toBe("backward");
  });

  it("ignores arrows when in-dictation switching is disabled", () => {
    expect(
      resolveInDictationArrowStyleSwitch({ ...ready, enabled: false }),
    ).toBeNull();
  });

  it("ignores arrows when the dictate activation key is not held", () => {
    expect(
      resolveInDictationArrowStyleSwitch({ ...ready, activationHeld: false }),
    ).toBeNull();
  });

  it("ignores arrows outside an active manual dictate session", () => {
    expect(
      resolveInDictationArrowStyleSwitch({
        ...ready,
        isActiveDictateSession: false,
      }),
    ).toBeNull();
    expect(
      resolveInDictationArrowStyleSwitch({
        ...ready,
        isManualStyling: false,
      }),
    ).toBeNull();
  });
});

describe("createUtteranceToneSnapshots", () => {
  const cloudStart: ToneSnapshot = snap(START, "cloud");
  const localStop: ToneSnapshot = snap(SWITCHED, "local");

  it("seeds start and stop together, then overwrites only stop", () => {
    const store = createUtteranceToneSnapshots();
    store.seed(cloudStart);
    expect(store.read()).toEqual({ start: cloudStart, stop: cloudStart });
    store.snapshotAtStop(localStop);
    expect(store.read()).toEqual({ start: cloudStart, stop: localStop });
  });

  it("clears both snapshots on teardown", () => {
    const store = createUtteranceToneSnapshots();
    store.seed(cloudStart);
    store.snapshotAtStop(localStop);
    store.clear();
    expect(store.read()).toEqual({ start: snap(null), stop: snap(null) });
  });

  it("carries a mid-dictation switch through finalize", () => {
    // End-to-end contract: seed at start, the user switches while
    // recording, stop captures the switched tone, and finalize styles the
    // whole transcript with it. The switch also persists the selection, so
    // the next recording starts on the switched style.
    const store = createUtteranceToneSnapshots();
    store.seed(cloudStart);
    store.snapshotAtStop(localStop);
    const { start, stop } = store.read();

    expect(
      finalizeId(manual({ toneIdAtStart: start.id, toneIdAtStop: stop.id })),
    ).toBe(SWITCHED);
  });
});

describe("getEffectiveToneAtFinalize", () => {
  const snapshot = (
    id: string | null,
    kind: ToneSnapshot["kind"],
  ): ToneSnapshot => snap(id, kind);
  const pick = (
    overrides: Partial<Parameters<typeof getEffectiveToneAtFinalize>[0]>,
  ) =>
    getEffectiveToneAtFinalize({
      stylingMode: "manual",
      toneAtStart: snapshot(null, "missing"),
      toneAtStop: snapshot(null, "missing"),
      liveTone: snapshot(null, "missing"),
      liveSelectionTone: snapshot(null, "missing"),
      appTargetTone: snapshot(null, "missing"),
      ...overrides,
    });

  it("keeps the locality captured with the id it picks", () => {
    // A profile deleted while the take is in flight leaves an id that a cloud
    // style can later hold. The captured flag is what keeps the take on device.
    expect(
      pick({
        toneAtStart: snapshot("local:p1", "local"),
        toneAtStop: snapshot("local:p1", "local"),
        liveTone: snapshot("polished", "cloud"),
      }),
    ).toEqual(snap("local:p1", "local"));
  });

  it("hands back the captured snapshot itself rather than a rebuild", () => {
    // A rebuild would silently drop the profile definition or the cloud
    // configuration the take captured, which is the whole point of the
    // snapshot. Identity is the strongest form of that assertion.
    const stop: ToneSnapshot = {
      ...snapshot("email", "cloud"),
      localProfileId: "profile-1",
      name: "Email",
    };
    expect(pick({ toneAtStop: stop })).toBe(stop);
  });

  it("prefers the stop snapshot over the live selection", () => {
    expect(
      pick({
        toneAtStop: snapshot("email", "cloud"),
        liveTone: snapshot("local:p2", "local"),
      }),
    ).toEqual(snap("email", "cloud"));
  });

  it("falls back to the start snapshot when stop never ran", () => {
    expect(
      pick({
        toneAtStart: snapshot("local:p3", "local"),
        liveTone: snapshot(null, "missing"),
      }),
    ).toEqual(snap("local:p3", "local"));
  });

  it("reads the app target in automatic mode and never the start snapshot", () => {
    expect(
      pick({
        stylingMode: "app",
        toneAtStart: snapshot("local:p4", "local"),
        appTargetTone: snapshot("formal", "cloud"),
        liveTone: snapshot("local:p5", "local"),
      }),
    ).toEqual(snap("formal", "cloud"));
  });

  it("keeps the selection locality captured at stop in automatic mode", () => {
    // Automatic mode seeds the stop snapshot with no id, so the captured
    // selection is the only place the stop-time locality survives. A profile
    // deleted while the take is in flight leaves an id that a cloud style can
    // later hold.
    expect(
      pick({
        stylingMode: "app",
        liveSelectionTone: snapshot("local:p6", "local"),
        liveTone: snapshot("polished", "cloud"),
      }),
    ).toEqual(snap("local:p6", "local"));
  });

  it("reports no tone when nothing was captured", () => {
    expect(pick({})).toEqual(snap(null));
  });
});

describe("isActivationComboHeld", () => {
  it("is true when every key of a combo is held", () => {
    expect(
      isActivationComboHeld(
        [["Fn"], ["Control", "Shift"]],
        new Set(["control", "shift"]),
      ),
    ).toBe(true);
  });

  it("is false when no combo is fully held", () => {
    expect(
      isActivationComboHeld([["Control", "Shift"]], new Set(["control"])),
    ).toBe(false);
  });
});

describe("resolveManualStyleAtStart", () => {
  const decide = (args: {
    appToneId: string | null;
    liveToneId?: string;
    explicitToneId?: string | null;
    adoptedToneId?: string | null;
    activeToneIds?: string[];
  }) =>
    resolveManualStyleAtStart({
      appToneId: args.appToneId,
      activeToneIds: args.activeToneIds ?? ["polished", "email", "formal"],
      liveToneId: args.liveToneId ?? "email",
      explicitToneId: args.explicitToneId ?? null,
      adoptedToneId: args.adoptedToneId ?? null,
    });

  it("adopts the app style when nothing protects the live selection", () => {
    expect(decide({ appToneId: "formal" })).toEqual({
      kind: "adopt",
      toneId: "formal",
    });
  });

  it("keeps an explicit choice the app has not caught up with", () => {
    expect(decide({ appToneId: "formal", explicitToneId: "email" })).toEqual({
      kind: "keep",
      satisfied: false,
      stale: false,
    });
  });

  it("stops protecting a choice the app already holds", () => {
    expect(decide({ appToneId: "email", explicitToneId: "email" })).toEqual({
      kind: "keep",
      satisfied: true,
      stale: false,
    });
  });

  it("drops a protection that no longer names the live selection", () => {
    expect(
      decide({
        appToneId: "formal",
        liveToneId: "polished",
        explicitToneId: "email",
      }),
    ).toEqual({ kind: "adopt", toneId: "formal" });
    expect(
      decide({
        appToneId: null,
        liveToneId: "polished",
        explicitToneId: "email",
      }),
    ).toEqual({ kind: "keep", satisfied: false, stale: true });
  });

  it("leaves the selection alone when the app has no usable style", () => {
    expect(decide({ appToneId: null })).toEqual({
      kind: "keep",
      satisfied: false,
      stale: false,
    });
    expect(decide({ appToneId: "retired" })).toEqual({
      kind: "keep",
      satisfied: false,
      stale: false,
    });
  });

  it("puts the choice back after an app replaced the selection", () => {
    expect(
      decide({
        appToneId: "formal",
        liveToneId: "polished",
        explicitToneId: "email",
        adoptedToneId: "polished",
      }),
    ).toEqual({ kind: "restore", toneId: "email" });
  });

  it("keeps the choice when it survives an adoption made elsewhere", () => {
    expect(
      decide({
        appToneId: null,
        liveToneId: "polished",
        explicitToneId: "email",
        adoptedToneId: "polished",
      }),
    ).toEqual({ kind: "restore", toneId: "email" });
  });

  it("restores the choice even when the app's row already holds it", () => {
    // The row matching the choice is not the same as the start using it. The
    // recording reads the live selection, which is still the app's style, so
    // this start restores the choice instead of keeping it.
    expect(
      decide({
        appToneId: "email",
        liveToneId: "polished",
        explicitToneId: "email",
        adoptedToneId: "polished",
      }),
    ).toEqual({ kind: "restore", toneId: "email" });
  });

  it("drops a choice whose style was deactivated instead of restoring it", () => {
    // The style is no longer active, so the choice cannot be recorded and the marker
    // protects nothing. Restoring it would write an inactive style id.
    expect(
      decide({
        appToneId: "polished",
        liveToneId: "polished",
        explicitToneId: "email",
        adoptedToneId: "polished",
        activeToneIds: ["polished", "formal"],
      }),
    ).toEqual({ kind: "keep", satisfied: false, stale: true });
  });

  it("treats a selection with no adoption behind it as a newer pick", () => {
    expect(
      decide({
        appToneId: "formal",
        liveToneId: "polished",
        explicitToneId: "email",
        adoptedToneId: null,
      }),
    ).toEqual({ kind: "adopt", toneId: "formal" });
  });

  it("does not adopt the style the live selection already names", () => {
    expect(decide({ appToneId: "email" })).toEqual({
      kind: "keep",
      satisfied: false,
      stale: false,
    });
  });
});
