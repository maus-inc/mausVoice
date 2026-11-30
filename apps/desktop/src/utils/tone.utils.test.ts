import { describe, expect, it } from "vitest";
import { isToneReadOnly } from "./tone.utils";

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
