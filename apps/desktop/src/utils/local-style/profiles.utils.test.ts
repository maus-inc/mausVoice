import { describe, expect, it } from "vitest";
import {
  parseLocalStyleProfilesConfig,
  readLocalStyleProfilesConfig,
} from "./profiles.utils";

const stored = (overrides: unknown, baseToneId = "default") =>
  JSON.stringify({
    builtIn: {},
    custom: [{ id: "p1", name: "Mine", baseToneId, overrides }],
  });

describe("parseLocalStyleProfilesConfig", () => {
  it("keeps a profile whose overrides are partly unreadable", () => {
    // The definition used to fail as a whole, and the reload sweep then cleared
    // every app assignment that named the profile.
    const parsed = parseLocalStyleProfilesConfig(
      stored({ strictness: "not-a-level", concision: "strong" }),
    );

    expect(parsed.custom.map((profile) => profile.id)).toEqual(["p1"]);
    expect(parsed.custom[0]?.overrides).toEqual({});
  });

  it("still drops a profile whose base style is gone", () => {
    const parsed = parseLocalStyleProfilesConfig(stored({}, "missing-style"));

    expect(parsed.custom).toEqual([]);
  });
});

describe("readLocalStyleProfilesConfig", () => {
  it("reads a missing value as an empty config that is readable", () => {
    expect(readLocalStyleProfilesConfig(null)).toEqual({
      config: { builtIn: {}, custom: [] },
      readable: true,
    });
  });

  it("treats a custom value that is not a list as unreadable", () => {
    // Valid JSON is not a config. Reading this as an empty config would let a
    // reload clear every assignment that names a profile.
    expect(readLocalStyleProfilesConfig('{"builtIn":{},"custom":{}}')).toEqual({
      config: { builtIn: {}, custom: [] },
      readable: false,
    });
  });

  it("treats a top-level value that is not an object as unreadable", () => {
    expect(readLocalStyleProfilesConfig("[]").readable).toBe(false);
    expect(readLocalStyleProfilesConfig("null").readable).toBe(false);
    expect(readLocalStyleProfilesConfig('"weekly"').readable).toBe(false);
  });

  it("reads an empty object and a null custom as the empty config", () => {
    expect(readLocalStyleProfilesConfig("{}")).toEqual({
      config: { builtIn: {}, custom: [] },
      readable: true,
    });
    expect(readLocalStyleProfilesConfig('{"custom":null}').readable).toBe(true);
  });

  it("treats malformed JSON as unreadable", () => {
    expect(readLocalStyleProfilesConfig("{not json").readable).toBe(false);
  });
});
