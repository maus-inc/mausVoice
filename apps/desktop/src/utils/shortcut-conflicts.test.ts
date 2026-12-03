// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import type { AppState } from "../state/app.state";
import {
  combosOverlap,
  getActionsOverlappingCombos,
  getConflictingActionNames,
  getRowConflictPartners,
} from "./shortcut-conflicts";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));

const stateWith = (
  hotkeys: Array<{ id: string; actionName: string; keys: string[] }>,
): AppState => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.hotkeyById = Object.fromEntries(
    hotkeys.map((hotkey) => [hotkey.id, hotkey]),
  );
  return state;
};

describe("combosOverlap", () => {
  it("treats an empty combo as never overlapping", () => {
    expect(combosOverlap([], ["KeyA"])).toBe(false);
    expect(combosOverlap(["KeyA"], [])).toBe(false);
    expect(combosOverlap([], [])).toBe(false);
  });

  it("matches identical combos regardless of case or order", () => {
    expect(
      combosOverlap(["ControlLeft", "KeyA"], ["keya", "controlleft"]),
    ).toBe(true);
  });

  it("matches when one combo is a subset of the other in either direction", () => {
    expect(combosOverlap(["ControlLeft"], ["ControlLeft", "KeyA"])).toBe(true);
    expect(combosOverlap(["ControlLeft", "KeyA"], ["ControlLeft"])).toBe(true);
  });

  it("does not match disjoint or partially overlapping combos", () => {
    expect(
      combosOverlap(["ControlLeft", "KeyA"], ["ControlLeft", "KeyB"]),
    ).toBe(false);
    expect(combosOverlap(["KeyA"], ["KeyB"])).toBe(false);
  });
});

describe("getActionsOverlappingCombos", () => {
  it("still reports an action whose second binding overlaps when only the first is excluded", () => {
    const state = stateWith([
      { id: "1", actionName: "dictate", keys: ["KeyA"] },
      { id: "2", actionName: "dictate", keys: ["KeyB"] },
    ]);
    // A draft that displays only the first dictate binding must still warn
    // about the second, which it never shows and which a save leaves in place.
    expect(
      getActionsOverlappingCombos(
        state,
        [["KeyB"]],
        (name, combo) => name === "dictate" && combo.includes("KeyA"),
      ),
    ).toEqual(["dictate"]);
  });

  it("drops the action once every overlapping binding is excluded", () => {
    const state = stateWith([
      { id: "1", actionName: "dictate", keys: ["KeyA"] },
      { id: "2", actionName: "dictate", keys: ["KeyB"] },
    ]);
    expect(getActionsOverlappingCombos(state, [["KeyB"]], () => true)).toEqual(
      [],
    );
  });
});

describe("getConflictingActionNames", () => {
  it("names the other configured action whose combo overlaps", () => {
    const state = stateWith([
      { id: "1", actionName: "dictate", keys: ["ControlLeft", "KeyA"] },
      { id: "2", actionName: "cancel-transcription", keys: ["ControlLeft"] },
      { id: "3", actionName: "open-chat", keys: ["KeyB"] },
    ]);
    expect(getConflictingActionNames(state, "dictate")).toEqual([
      "cancel-transcription",
    ]);
  });

  it("excludes the action itself and ignores empty bindings", () => {
    const state = stateWith([
      { id: "1", actionName: "dictate", keys: ["KeyA"] },
      { id: "2", actionName: "dictate", keys: ["KeyA"] },
      { id: "3", actionName: "open-chat", keys: [] },
    ]);
    expect(getConflictingActionNames(state, "dictate")).toEqual([]);
  });

  it("returns nothing for an action with no effective combo", () => {
    const state = stateWith([
      { id: "1", actionName: "open-chat", keys: ["KeyB"] },
    ]);
    expect(getConflictingActionNames(state, "add-to-dictionary")).toEqual([]);
  });
});

describe("getActionsOverlappingCombos", () => {
  it("honors the exclusion predicate", () => {
    const state = stateWith([
      { id: "1", actionName: "switch-to-style:a", keys: ["KeyA"] },
      { id: "2", actionName: "cancel-transcription", keys: ["KeyA"] },
    ]);
    const found = getActionsOverlappingCombos(state, [["KeyA"]], (name) =>
      name.startsWith("switch-to-style:"),
    );
    expect(found).toEqual(["cancel-transcription"]);
  });
});

describe("getRowConflictPartners", () => {
  it("lists the indices of the other rows each row overlaps", () => {
    const partners = getRowConflictPartners([
      ["KeyA"],
      ["KeyA", "ControlLeft"],
      ["KeyB"],
    ]);
    expect(partners).toEqual([[1], [0], []]);
  });

  it("ignores empty rows", () => {
    expect(getRowConflictPartners([[], ["KeyA"], []])).toEqual([[], [], []]);
  });
});
