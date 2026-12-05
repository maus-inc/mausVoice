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
  it("counts every saved binding of an included action, not just its first", () => {
    const state = stateWith([
      { id: "1", actionName: "dictate", keys: ["KeyA"] },
      { id: "2", actionName: "dictate", keys: ["KeyB"] },
    ]);
    // The shortcuts dialog saves one row at a time, so an action's other
    // bindings survive and a press still satisfies any of them.
    expect(
      getActionsOverlappingCombos(
        state,
        [["KeyB"]],
        (binding) => binding.actionName !== "dictate",
      ),
    ).toEqual(["dictate"]);
  });

  it("excludes one binding of an action and still counts the others", () => {
    const state = stateWith([
      { id: "1", actionName: "dictate", keys: ["KeyA"] },
      { id: "2", actionName: "dictate", keys: ["KeyB"] },
    ]);
    // The dictation-language save rewrites one dictate row and re-inserts the
    // rest, so only that row is the draft's own. It is named by id, not by its
    // position in the list.
    const ownsFirst = (binding: { id: string }) => binding.id === "1";
    expect(getActionsOverlappingCombos(state, [["KeyB"]], ownsFirst)).toEqual([
      "dictate",
    ]);
    expect(getActionsOverlappingCombos(state, [["KeyA"]], ownsFirst)).toEqual(
      [],
    );
  });

  it("keeps counting a binding when a cleared row sorts before it", () => {
    const state = stateWith([
      { id: "a", actionName: "dictate", keys: [] },
      { id: "b", actionName: "dictate", keys: ["KeyB"] },
    ]);
    // The save rewrites row a, the cleared one, and keeps row b. A position in
    // the filtered combo list would call b the first binding and hide it.
    const ownsRowA = (binding: { id: string }) => binding.id === "a";
    expect(getActionsOverlappingCombos(state, [["KeyB"]], ownsRowA)).toEqual([
      "dictate",
    ]);
  });

  it("names the row the save replaces even when store order differs", () => {
    const state = stateWith([
      { id: "z", actionName: "dictate", keys: ["KeyA"] },
      { id: "a", actionName: "dictate", keys: ["KeyB"] },
    ]);
    // Store order puts z first; the save sorts by id and rewrites a.
    const ownsRowA = (binding: { id: string }) => binding.id === "a";
    expect(getActionsOverlappingCombos(state, [["KeyA"]], ownsRowA)).toEqual([
      "dictate",
    ]);
    expect(getActionsOverlappingCombos(state, [["KeyB"]], ownsRowA)).toEqual(
      [],
    );
  });

  it("drops an excluded action entirely", () => {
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
    const found = getActionsOverlappingCombos(state, [["KeyA"]], (binding) =>
      binding.actionName.startsWith("switch-to-style:"),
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
