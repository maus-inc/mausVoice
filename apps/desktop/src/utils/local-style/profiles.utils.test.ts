import { describe, expect, it } from "vitest";
import { parseLocalStyleProfilesConfig } from "./profiles.utils";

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
