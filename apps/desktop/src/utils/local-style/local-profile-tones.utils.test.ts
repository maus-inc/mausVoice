import { describe, expect, it, vi } from "vitest";
import { createDefaultPreferences } from "../../actions/user-actions-core";
import type { AppState } from "../../state/app.state";
import { INITIAL_APP_STATE } from "../../state/app.state";
import type { LocalStyleProfileDefinition } from "./local-style.types";
import {
  applyLocalProfileTones,
  isToneRemovalProved,
  markLocalProfileCreationsPending,
  settleLocalProfileCreations,
  sweepDanglingLocalAssignments,
} from "./local-profile-tones.utils";

vi.mock("../../i18n/intl", () => ({
  getIntl: () => ({ formatMessage: () => "On device" }),
}));

const profile = (id: string, name: string): LocalStyleProfileDefinition => ({
  id,
  name,
  baseToneId: "default",
  overrides: {},
});

const draftWith = (
  tones: AppState["toneById"],
  profiles: LocalStyleProfileDefinition[],
): AppState => {
  const draft = structuredClone(INITIAL_APP_STATE);
  draft.toneById = tones;
  draft.settings.localStyleProfiles.custom = profiles;
  // A style that is absent from a complete registry is gone. The registry is
  // complete once a tone read succeeds and a preference payload supplies the
  // profile list, so the sweep needs both.
  draft.tones.status = "success";
  draft.userPrefs = createDefaultPreferences();
  return draft;
};

const targetNaming = (toneId: string): AppState["appTargetById"] => ({
  "target-1": {
    id: "target-1",
    name: "Notes",
    createdAt: "2026-01-01T00:00:00.000Z",
    toneId,
    iconPath: null,
    pasteKeybind: null,
    insertionMethod: null,
    typingSpeedMs: null,
  },
});

describe("a profile write in flight", () => {
  it("keeps the assignment a pending creation names", () => {
    // The profile is in the store and its save is queued. A reload that holds
    // the older payload has no tone for it, and that gap is not a deletion.
    const draft = draftWith({}, []);
    draft.appTargetById = targetNaming("local:notes");
    markLocalProfileCreationsPending(draft, ["notes"]);

    applyLocalProfileTones(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBe("local:notes");
  });

  it("clears it once the creation settles and the profile is still gone", () => {
    const draft = draftWith({}, []);
    draft.appTargetById = targetNaming("local:notes");
    markLocalProfileCreationsPending(draft, ["notes"]);
    settleLocalProfileCreations(draft, ["notes"]);

    applyLocalProfileTones(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBeNull();
  });

  it("keeps a pending creation's tone while the stored config omits it", () => {
    // A recovery read that runs before the queued save lands loads an older
    // payload with no profile for this tone. Dropping it here reroutes a take
    // selected on the profile to a cloud style.
    const draft = draftWith({}, [profile("notes", "Notes")]);
    applyLocalProfileTones(draft);
    expect(draft.toneById["local:notes"]).toBeDefined();

    draft.settings.localStyleProfiles.custom = [];
    markLocalProfileCreationsPending(draft, ["notes"]);
    applyLocalProfileTones(draft);

    expect(draft.toneById["local:notes"]?.localProfileId).toBe("notes");
  });

  it("drops the tone once the creation settles and the profile is still gone", () => {
    const draft = draftWith({}, [profile("notes", "Notes")]);
    applyLocalProfileTones(draft);

    draft.settings.localStyleProfiles.custom = [];
    markLocalProfileCreationsPending(draft, ["notes"]);
    settleLocalProfileCreations(draft, ["notes"]);
    applyLocalProfileTones(draft);

    expect(draft.toneById["local:notes"]).toBeUndefined();
  });
});

describe("applyLocalProfileTones", () => {
  it("clears a target that still names a dropped profile", () => {
    const draft = draftWith({}, [profile("notes", "Notes")]);
    draft.appTargetById = {
      "target-1": {
        id: "target-1",
        name: "Notes",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "local:notes",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      },
    };

    applyLocalProfileTones(draft);
    draft.settings.localStyleProfiles.custom = [];
    applyLocalProfileTones(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBeNull();
  });

  it("keeps an assignment while the tone registry is incomplete", () => {
    const draft = draftWith({}, [profile("notes", "Notes")]);
    draft.tones.status = "error";
    draft.appTargetById = {
      "target-1": {
        id: "target-1",
        name: "Notes",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "local:cloud-style",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      },
    };

    applyLocalProfileTones(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBe("local:cloud-style");
  });

  it("keeps an assignment while the profile is renamed in place", () => {
    // A rename deletes the tone and writes it again under the same id, so a
    // lookup taken between those steps saw the id as gone.
    const draft = draftWith({}, [profile("notes", "Notes")]);
    draft.appTargetById = {
      "target-1": {
        id: "target-1",
        name: "Notes",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "local:notes",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      },
    };
    applyLocalProfileTones(draft);

    draft.settings.localStyleProfiles.custom = [profile("notes", "Notes 2")];
    applyLocalProfileTones(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBe("local:notes");
    expect(draft.toneById["local:notes"]?.name).toBe("Notes 2");
  });

  it("drops the tone of a profile that was deleted", () => {
    const draft = draftWith({}, [profile("notes", "Notes")]);
    applyLocalProfileTones(draft);
    expect(Object.keys(draft.toneById)).toEqual(["local:notes"]);

    draft.settings.localStyleProfiles.custom = [];
    applyLocalProfileTones(draft);
    expect(Object.keys(draft.toneById)).toEqual([]);
  });

  it("keeps a cloud tone whose id starts with the local prefix", () => {
    // A cloud tone id is an unrestricted string. Deleting by prefix alone would
    // remove a style the user made on another device.
    const draft = draftWith(
      {
        "local:cloud": {
          id: "local:cloud",
          name: "Cloud tone",
          promptTemplate: "Write like a pirate.",
          isSystem: false,
          createdAt: 0,
          sortOrder: 1,
        },
      },
      [],
    );
    applyLocalProfileTones(draft);
    expect(draft.toneById["local:cloud"]?.name).toBe("Cloud tone");
  });

  it("keeps a target on a cloud tone whose id starts with the local prefix", () => {
    // The sweep holds only the profiles, so an id it does not list is not proof
    // that the style is gone. A target on a cloud style that shares the prefix
    // lost its assignment on every profile edit.
    const draft = draftWith(
      {
        "local:cloud": {
          id: "local:cloud",
          name: "Cloud tone",
          promptTemplate: "Write like a pirate.",
          isSystem: false,
          createdAt: 0,
          sortOrder: 1,
        },
      },
      [profile("notes", "Notes")],
    );
    draft.appTargetById = {
      "target-1": {
        id: "target-1",
        name: "Notes",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "local:cloud",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      },
    };

    applyLocalProfileTones(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBe("local:cloud");
  });

  it("does not overwrite a cloud tone that holds a profile's id", () => {
    const draft = draftWith(
      {
        "local:notes": {
          id: "local:notes",
          name: "Cloud tone",
          promptTemplate: "Write like a pirate.",
          isSystem: false,
          createdAt: 0,
          sortOrder: 1,
        },
      },
      [profile("notes", "Notes")],
    );
    applyLocalProfileTones(draft);
    expect(draft.toneById["local:notes"]?.name).toBe("Cloud tone");
  });
});

describe("isToneRemovalProved", () => {
  it("treats a missing tone as gone only after a complete read", () => {
    const draft = draftWith({}, []);
    expect(isToneRemovalProved(draft, "local:notes")).toBe(true);
    draft.tones.userTonesComplete = false;
    expect(isToneRemovalProved(draft, "local:notes")).toBe(false);
  });

  it("clears a tone this module synthesized even after a partial read", () => {
    const draft = draftWith({}, [profile("notes", "Notes")]);
    applyLocalProfileTones(draft, { clearAssignments: false });
    draft.tones.userTonesComplete = false;

    expect(isToneRemovalProved(draft, "local:notes")).toBe(true);
  });

  it("does not treat a write removal as proof while the read is incomplete", () => {
    // A deleted local profile does not prove that a cloud tone with the same
    // id is gone, so an absent tone stays unproved until the read completes.
    const draft = draftWith({}, []);
    draft.tones.userTonesComplete = false;

    expect(isToneRemovalProved(draft, "local:notes")).toBe(false);
  });
});

describe("sweepDanglingLocalAssignments", () => {
  it("keeps an assignment after a partial read that still lists the tone", () => {
    // The partial read keeps a cloud tone that holds a local profile's id. The
    // assignment names a style that exists, so nothing may clear it.
    const draft = draftWith({}, [profile("notes", "Notes")]);
    draft.tones.userTonesComplete = false;
    draft.toneById["local:notes"] = {
      id: "local:notes",
      name: "Cloud style",
      promptTemplate: "Keep it short",
      isSystem: false,
      createdAt: 0,
      sortOrder: 1,
    };
    draft.appTargetById = {
      "target-1": {
        id: "target-1",
        name: "Notes",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "local:notes",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      },
    };
    draft.settings.localStyleProfiles.custom = [];

    applyLocalProfileTones(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBe("local:notes");
  });

  it("keeps an assignment while the stored profile payload is unreadable", () => {
    // An unreadable payload reads as an empty config, which looks exactly like
    // every profile being deleted. A sweep that runs later, from an app-target
    // load, must still refuse to act on it.
    const draft = draftWith({}, []);
    draft.settings.localStyleProfilesReadable = false;
    draft.appTargetById = {
      "target-1": {
        id: "target-1",
        name: "Notes",
        createdAt: "2026-01-01T00:00:00.000Z",
        toneId: "local:notes",
        iconPath: null,
        pasteKeybind: null,
        insertionMethod: null,
        typingSpeedMs: null,
      },
    };

    sweepDanglingLocalAssignments(draft);

    expect(draft.appTargetById["target-1"]?.toneId).toBe("local:notes");
  });
});
