import type { Tone } from "@maus-inc/types";
import { describe, expect, it } from "vitest";
import { INITIAL_APP_STATE } from "../state/app.state";
import type { AppState } from "../state/app.state";
import { toneNeedsLlm } from "./post-processing.utils";
import {
  getDefaultSystemTones,
  isToneReadOnly,
  toneSnapshot,
} from "./tone.utils";

describe("isToneReadOnly", () => {
  it("keeps a user tone editable", () => {
    expect(isToneReadOnly({ isSystem: false })).toBe(false);
  });

  it("locks a system tone", () => {
    expect(isToneReadOnly({ isSystem: true })).toBe(true);
  });

  it("locks a global tone", () => {
    expect(isToneReadOnly({ isSystem: false, isGlobal: true })).toBe(true);
  });

  it("locks a synthesized local profile tone", () => {
    expect(
      isToneReadOnly({ isSystem: false, localProfileId: "profile-1" }),
    ).toBe(true);
  });
});

describe("local styles", () => {
  const localIds = [
    "local-standard",
    "local-clean",
    "local-casual",
    "local-professional",
    "local-custom",
  ];

  it("ships each local style in the style list with its own description", () => {
    const tones = getDefaultSystemTones();
    for (const id of localIds) {
      const tone = tones.find((candidate) => candidate.id === id);
      expect(tone, id).toBeDefined();
      expect(tone?.isLocalStyle).toBe(true);
      expect(tone?.isSystem).toBe(true);
      expect(tone?.description?.length ?? 0).toBeGreaterThan(20);
      expect(tone?.description).toMatch(/on-device|this computer/);
    }
  });

  it("does not report a local style as needing a provider", () => {
    for (const id of localIds) {
      expect(toneNeedsLlm({ id, isLocalStyle: true })).toBe(false);
    }
    expect(toneNeedsLlm({ id: "default" })).toBe(false);
    expect(toneNeedsLlm({ id: "my-own-prompt" })).toBe(true);
  });
});

describe("toneSnapshot", () => {
  const stateWith = (toneById: AppState["toneById"], id: string | null) =>
    toneSnapshot({ ...INITIAL_APP_STATE, toneById }, id);

  const tone = (overrides: Partial<Tone>): Tone => ({
    id: "tone",
    name: "Tone",
    promptTemplate: "prompt",
    isSystem: false,
    createdAt: 0,
    sortOrder: 0,
    ...overrides,
  });

  it("reports an id that names no style as missing", () => {
    expect(stateWith({}, "gone")).toEqual({ id: "gone", kind: "missing" });
  });

  it("reports a synthesized local profile as local", () => {
    expect(
      stateWith({ profile: tone({ localProfileId: "profile-1" }) }, "profile"),
    ).toEqual({ id: "profile", kind: "local" });
  });

  it("reports a built-in local style as local", () => {
    expect(
      stateWith({ "local-clean": tone({ isLocalStyle: true }) }, "local-clean"),
    ).toEqual({ id: "local-clean", kind: "local" });
  });

  it("reports a prompt-backed style as cloud", () => {
    expect(stateWith({ mine: tone({}) }, "mine")).toEqual({
      id: "mine",
      kind: "cloud",
    });
  });
});
