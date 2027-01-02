// @vitest-environment jsdom
import { latestSnackbarMessage } from "../../../test/helpers/snackbar";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_PROFILE_LIMIT,
  type LocalStyleProfilesConfig,
} from "../../utils/local-style/local-style.types";
import { normalizeLocalStyleProfilesConfig } from "../../utils/local-style/profiles.utils";

const {
  setLocalStyleProfileOverridesMock,
  setLocalStyleProfilesMock,
  invokeMock,
} = vi.hoisted(() => ({
  setLocalStyleProfileOverridesMock: vi.fn(
    (_toneId: string, _overrides: unknown): Promise<void> => Promise.resolve(),
  ),
  setLocalStyleProfilesMock: vi.fn(
    (
      _update:
        | LocalStyleProfilesConfig
        | ((current: LocalStyleProfilesConfig) => LocalStyleProfilesConfig),
    ): Promise<void> => Promise.resolve(),
  ),
  invokeMock: vi.fn((_command: string): Promise<unknown> => Promise.resolve()),
}));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});

// Real ICU formatting, so a plural count reads as the reader sees it instead
// of as its raw pattern.
vi.mock("react-intl", async (importOriginal) => {
  const { reactIntlWithIdsModule } =
    await import("../../../test/helpers/react-intl-mock");
  return reactIntlWithIdsModule(importOriginal);
});

vi.mock("../../actions/user.actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../actions/user.actions")>();
  return {
    ...actual,
    setLocalStyleProfileOverrides: setLocalStyleProfileOverridesMock,
    setLocalStyleProfiles: setLocalStyleProfilesMock,
  };
});

import { INITIAL_APP_STATE } from "../../state/app.state";
import { KEYBOARD_LAYOUT_LANGUAGE } from "../../utils/language.utils";
import { getAppState, produceAppState, setAppState } from "../../store";
import { LOCAL_PROFILES_UNREADABLE_CODE } from "../../actions/user.actions";
import {
  LocalStyleProfilesSettings,
  profileOptionLabel,
} from "./LocalStyleProfilesSettings";
import { ensureUiHarness } from "../../../test/helpers/jsdom-ui-harness";

ensureUiHarness();

/** The config the action would have stored after the last edit. */
let lastStoredProfiles: LocalStyleProfilesConfig | undefined;
/** Each overrides write, resolved against the record the store held. */
let overrideWrites: Array<{ toneId: string; overrides: unknown }> = [];

let container: HTMLDivElement;
let root: Root;

const seed = (mutate?: (draft: typeof INITIAL_APP_STATE) => void) => {
  const state = structuredClone(INITIAL_APP_STATE);
  state.toneById = {};
  state.settings.aiPostProcessingDialogOpen = true;
  state.settings.aiPostProcessing.mode = "local";
  state.settings.localStyleProfiles = { builtIn: {}, custom: [] };
  mutate?.(state);
  setAppState(state, true);
};

const render = () =>
  act(() => {
    root.render(
      createElement(
        IntlProvider,
        { locale: "en", messages: {} },
        createElement(LocalStyleProfilesSettings),
      ),
    );
  });

const must = <T extends Element>(element: T | null, what: string): T => {
  if (!element) throw new Error(`missing ${what}`);
  return element;
};

/** The preview as it reads, without the struck words the style removed. */
const visibleText = (node: Node): string => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof Element)) return "";
  if (node.hasAttribute("data-visually-hidden")) return "";
  return Array.from(node.childNodes).map(visibleText).join("");
};

const visibleResult = (result: Element): string =>
  Array.from(result.childNodes)
    .filter((node) => node.nodeName !== "DEL")
    .map(visibleText)
    .join("");

/** The result paragraph, found by a word the styled sample is expected to hold. */
const previewResult = (word: string): Element =>
  must(
    Array.from(container.querySelectorAll("p")).find((paragraph) =>
      paragraph.textContent?.toLowerCase().includes(word),
    ) ?? null,
    `preview result holding ${word}`,
  );

/** Types into the sample field the way a reader would. */
const typeSample = (text: string) => {
  const textarea = must(
    container.querySelector<HTMLTextAreaElement>("textarea"),
    "sample dictation",
  );
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    setter?.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

/** Every label the profile picker offers, read the way a person reads it. */
const profileOptionLabels = () => {
  const combobox = must(
    container.querySelector<HTMLElement>('[role="combobox"]'),
    "profile select",
  );
  act(() => {
    combobox.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 }),
    );
  });
  expect(
    document.querySelector('[role="listbox"]')?.getAttribute("aria-label"),
  ).toBe(combobox.getAttribute("aria-label"));
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="option"]'),
  ).map((option) => option.textContent?.trim() ?? "");
};

const selectProfile = (name: string) => {
  const combobox = must(
    container.querySelector<HTMLElement>('[role="combobox"]'),
    "profile select",
  );
  act(() => {
    combobox.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 }),
    );
  });
  const option = must(
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (candidate) => candidate.textContent?.includes(name),
    ) ?? null,
    `${name} option`,
  );
  act(() => option.click());
};

beforeEach(() => {
  vi.clearAllMocks();
  overrideWrites = [];
  lastStoredProfiles = undefined;
  setLocalStyleProfileOverridesMock.mockImplementation(
    (toneId: string, update: unknown) => {
      const stored = getAppState().settings.localStyleProfiles
        .builtIn as Record<string, unknown>;
      const current = stored[toneId] ?? {};
      const overrides =
        typeof update === "function"
          ? (update as (value: unknown) => unknown)(current)
          : update;
      overrideWrites.push({ toneId, overrides });
      return Promise.resolve();
    },
  );
  setLocalStyleProfilesMock.mockImplementation((update) => {
    const current = getAppState().settings.localStyleProfiles;
    const next = typeof update === "function" ? update(current) : update;
    lastStoredProfiles = next;
    // The store notifies subscribers only when the state object changes, so a
    // mock that mutates in place would let a stale editor pass this suite.
    produceAppState((draft) => {
      draft.settings.localStyleProfiles = next;
    });
    return Promise.resolve();
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Wait for a menu to open or close by observing it, not by guessing a duration. */
const waitForMenuState = async (open: boolean): Promise<void> => {
  const deadline = Date.now() + 3000;
  while (Boolean(document.querySelector('[role="listbox"]')) !== open) {
    if (Date.now() > deadline) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
};

describe("profileOptionLabel", () => {
  it("names the style the way the select does, and falls back to its id", () => {
    const options = [
      { value: "default", label: "Polished" },
      { value: "local-custom-p1", label: "My style" },
    ];

    expect(profileOptionLabel(options, "local-custom-p1")).toBe("My style");
    expect(profileOptionLabel(options, "default")).toBe("Polished");
    expect(profileOptionLabel(options, "deleted-style")).toBe("deleted-style");
  });
});

describe("LocalStyleProfilesSettings", () => {
  it("keeps the tab and panel ids distinct across two mounts", () => {
    // The preview mounts the editor twice on one page. Shared ids left the
    // second editor's `aria-controls` pointing at the first one's hidden panel.
    seed();
    act(() => {
      root.render(
        createElement(
          IntlProvider,
          { locale: "en", messages: {} },
          createElement(
            "div",
            null,
            createElement(LocalStyleProfilesSettings),
            createElement(LocalStyleProfilesSettings),
          ),
        ),
      );
    });

    const panels = Array.from(container.querySelectorAll('[role="tabpanel"]'));
    const ids = panels.map((panel) => panel.id);
    expect(panels.length).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(ids.length);
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
    for (const tab of tabs) {
      expect(
        container.querySelector(
          `#${CSS.escape(tab.getAttribute("aria-controls") ?? "")}`,
        ),
      ).not.toBeNull();
    }
  });

  it("turns off a cleanup category for the selected built-in style", () => {
    seed();
    render();

    const input = must(
      container.querySelector<HTMLInputElement>(
        '[data-setting-key="local-style-fillers"] input',
      ),
      "filler words switch",
    );
    act(() => input.click());

    expect(overrideWrites.at(-1)).toMatchObject({
      toneId: "default",
      overrides: expect.objectContaining({
        cleanup: expect.objectContaining({ fillers: false }),
      }),
    });
  });

  it("creates a local profile and selects it", () => {
    seed();
    render();

    const button = must(
      Array.from(container.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("New profile"),
      ) ?? null,
      "new profile button",
    );
    act(() => button.click());

    expect(lastStoredProfiles).toMatchObject({
      custom: [
        expect.objectContaining({
          baseToneId: "default",
          name: "My style",
        }),
      ],
    });
    // Storing the record is not the same as showing it. The row names the
    // style the controls below edit, and the name field only exists for a
    // custom profile, so both prove the new one is selected.
    expect(container.textContent).toContain(
      "Applies to My style wherever you use it.",
    );
    expect(container.querySelector("input[maxlength]")).not.toBeNull();
  });

  it("returns to a style that exists when a create is rejected", async () => {
    seed();
    render();
    setLocalStyleProfilesMock.mockRejectedValueOnce(new Error("offline"));

    const button = must(
      Array.from(container.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("New profile"),
      ) ?? null,
      "new profile button",
    );
    await act(async () => {
      button.click();
      await Promise.resolve();
    });

    // The failed write left no profile behind, and clearing the pending mark
    // does not re-run the selection effect, so the picker itself has to move.
    // The name field exists only for a custom profile, and the row names the
    // built-in style the editor fell back to.
    expect(container.querySelector("input[maxlength]")).toBeNull();
    expect(container.textContent).toContain(
      "Applies to default wherever you use it.",
    );
  });

  it("warns that a rejected save may still apply, including after a later success and remount", async () => {
    seed();
    render();
    setLocalStyleProfilesMock.mockRejectedValueOnce(new Error("offline"));

    const button = must(
      Array.from(container.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("New profile"),
      ) ?? null,
      "new profile button",
    );
    await act(async () => {
      button.click();
      await Promise.resolve();
    });

    const warning =
      "The style change could not be confirmed and may apply later. Further edits could be overwritten.";
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      warning,
    );
    expect(latestSnackbarMessage()).not.toBe(warning);

    // A later acknowledgement does not settle an earlier detached write.
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      warning,
    );
    act(() => root.unmount());
    root = createRoot(container);
    render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      warning,
    );
  });

  it("says a preflight refusal was not saved instead of warning about a late commit", async () => {
    seed();
    render();
    // The stored payload was unreadable, so the action rejects before any
    // native write starts. Nothing can arrive later, so the uncertain-write
    // warning would mislead.
    setLocalStyleProfilesMock.mockRejectedValueOnce(
      Object.assign(new Error("unreadable"), {
        code: LOCAL_PROFILES_UNREADABLE_CODE,
      }),
    );

    const button = must(
      Array.from(container.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("New profile"),
      ) ?? null,
      "new profile button",
    );
    await act(async () => {
      button.click();
      await Promise.resolve();
    });

    expect(getAppState().settings.localStyleSaveUnconfirmed).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(latestSnackbarMessage()).toContain("so this change was not saved");
  });

  it("reports a rejection that arrives after the editor was unmounted", async () => {
    seed();
    let reject!: (error: Error) => void;
    setLocalStyleProfilesMock.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    render();
    const button = must(
      Array.from(container.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("New profile"),
      ) ?? null,
      "new profile button",
    );
    act(() => button.click());
    act(() => root.unmount());
    root = createRoot(container);
    render();
    await act(async () => {
      reject(new Error("response lost"));
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "The style change could not be confirmed and may apply later.",
    );
    expect(latestSnackbarMessage()).toContain(
      "The style change could not be confirmed and may apply later.",
    );
  });

  it.each(["closed", "mode changed"])(
    "uses a toast when the editor is hidden (%s) before rejection and unmount",
    async (hiddenReason) => {
      seed();
      let reject!: (error: Error) => void;
      setLocalStyleProfilesMock.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, fail) => {
            reject = fail;
          }),
      );
      render();
      const button = must(
        Array.from(container.querySelectorAll("button")).find((candidate) =>
          candidate.textContent?.includes("New profile"),
        ) ?? null,
        "new profile button",
      );
      act(() => button.click());
      act(() => {
        produceAppState((draft) => {
          if (hiddenReason === "closed") {
            draft.settings.aiPostProcessingDialogOpen = false;
          } else {
            draft.settings.aiPostProcessing.mode = "none";
          }
        });
      });
      await act(async () => {
        reject(new Error("response lost"));
        await Promise.resolve();
      });
      expect(latestSnackbarMessage()).toContain(
        "The style change could not be confirmed and may apply later.",
      );
    },
  );

  it("explains the profile limit in text instead of a hover tooltip", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: Array.from({ length: LOCAL_PROFILE_LIMIT }, (_, index) => ({
          id: `p${index}`,
          name: `Style ${index}`,
          baseToneId: "default",
          overrides: {},
        })),
      };
    });
    render();

    expect(container.textContent).toContain(
      `You can keep up to ${LOCAL_PROFILE_LIMIT} local styles. Delete one to create another.`,
    );
    const button = must(
      Array.from(container.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("New profile"),
      ) ?? null,
      "new profile button",
    );
    expect(button.disabled).toBe(true);
  });

  it("stores only the changed field so the base style still applies", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "My profile",
            baseToneId: "formal",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "My profile",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();

    selectProfile("My profile");

    const input = must(
      container.querySelector<HTMLInputElement>(
        '[data-setting-key="local-style-fillers"] input',
      ),
      "filler words switch",
    );
    act(() => input.click());

    expect(lastStoredProfiles).toMatchObject({
      custom: [
        expect.objectContaining({
          id: "p1",
          baseToneId: "formal",
          overrides: { cleanup: { fillers: false } },
        }),
      ],
    });
  });

  it("resets a built-in profile to its defaults", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: { default: { cleanup: { fillers: false } } },
        custom: [],
      };
    });
    render();

    const button = must(
      Array.from(container.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("Reset"),
      ) ?? null,
      "reset button",
    );
    act(() => button.click());

    expect(overrideWrites.at(-1)).toEqual({ toneId: "default", overrides: {} });
  });

  it("compares a custom profile with the base the user configured", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: { default: { cleanup: { fillers: false } } },
        custom: [
          {
            id: "p1",
            name: "My profile",
            baseToneId: "default",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "My profile",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();

    selectProfile("My profile");

    const reset = Array.from(container.querySelectorAll("button")).find(
      (candidate) => candidate.textContent?.includes("Reset to defaults"),
    );
    expect(reset).toBeDefined();
    expect((reset as HTMLButtonElement).disabled).toBe(true);
  });

  it("edits a custom profile instead of a built-in one", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "My profile",
            baseToneId: "default",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "My profile",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();

    selectProfile("My profile");

    expect(
      must(
        container.querySelector<HTMLElement>('[role="combobox"]'),
        "profile select",
      ).textContent,
    ).toContain("My profile");
  });

  it("confirms before deleting a custom profile", async () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "My profile",
            baseToneId: "default",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "My profile",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();
    selectProfile("My profile");

    const findButton = (label: string) =>
      must(
        Array.from(document.querySelectorAll("button")).find(
          (candidate) => candidate.textContent?.trim() === label,
        ) ?? null,
        `${label} button`,
      );

    act(() => findButton("Delete profile").click());
    expect(setLocalStyleProfilesMock).not.toHaveBeenCalled();

    act(() => findButton("Cancel").click());
    expect(setLocalStyleProfilesMock).not.toHaveBeenCalled();

    act(() => findButton("Delete profile").click());
    act(() => findButton("Delete").click());

    expect(lastStoredProfiles).toMatchObject({
      builtIn: {},
      custom: [],
    });

    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    expect(document.activeElement?.getAttribute("role")).toBe("combobox");
  });

  it("returns to the profile when the delete fails", async () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "My profile",
            baseToneId: "default",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "My profile",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();
    selectProfile("My profile");

    const findButton = (label: string) =>
      must(
        Array.from(document.querySelectorAll("button")).find(
          (candidate) => candidate.textContent?.trim() === label,
        ) ?? null,
        `${label} button`,
      );

    setLocalStyleProfilesMock.mockRejectedValueOnce(
      new Error("disk unavailable"),
    );
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      act(() => findButton("Delete profile").click());
      await act(async () => {
        findButton("Delete").click();
      });

      // The profile is still stored, so the picker must not stay on Polished.
      expect(
        must(container.querySelector('[role="combobox"]'), "profile select")
          .textContent,
      ).toContain("My profile");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("keeps a renamed profile distinct from the one it would match", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          { id: "p1", name: "Mine", baseToneId: "default", overrides: {} },
          { id: "p2", name: "Other", baseToneId: "default", overrides: {} },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "Mine",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
      draft.toneById["local:p2"] = {
        id: "local:p2",
        name: "Other",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_001,
        localProfileId: "p2",
      };
    });
    render();
    selectProfile("Mine");

    const field = must(
      container.querySelector<HTMLInputElement>("input[maxlength]"),
      "profile name field",
    );
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setValue?.call(field, "Other");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      field.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    });

    // Creation suffixes a duplicate name, and a rename has to do the same or
    // two styles in the picker read as one.
    expect(lastStoredProfiles?.custom.map((profile) => profile.name)).toEqual([
      "Other 2",
      "Other",
    ]);
    // The saved name is what the store now holds, so the next render has to put
    // it in the field rather than leave the text that was sent.
    render();
    expect(field.value).toBe("Other 2");
  });

  it("keeps a suffixed rename inside the name limit", () => {
    // A name at the limit has no room for a suffix. Overflowing it would make
    // normalization drop the profile and every setting stored on it.
    const longest = "n".repeat(120);
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          { id: "p1", name: "Mine", baseToneId: "default", overrides: {} },
          { id: "p2", name: longest, baseToneId: "default", overrides: {} },
        ],
      };
      for (const [id, name] of [
        ["p1", "Mine"],
        ["p2", longest],
      ] as const) {
        draft.toneById[`local:${id}`] = {
          id: `local:${id}`,
          name,
          promptTemplate: "",
          isSystem: false,
          createdAt: 0,
          sortOrder: 10_000,
          localProfileId: id,
        };
      }
    });
    render();
    selectProfile("Mine");

    const field = must(
      container.querySelector<HTMLInputElement>("input[maxlength]"),
      "profile name field",
    );
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setValue?.call(field, longest);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      field.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    });

    const names = lastStoredProfiles?.custom.map((profile) => profile.name);
    expect(names?.[0]).toBe(`${"n".repeat(118)} 2`);
    expect(names?.[0]?.length).toBe(120);
    expect(
      normalizeLocalStyleProfilesConfig(lastStoredProfiles).config.custom,
    ).toHaveLength(2);
  });

  it("shows the saved name after a padded rename", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          { id: "p1", name: "Mine", baseToneId: "default", overrides: {} },
          { id: "p2", name: "Other", baseToneId: "default", overrides: {} },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "Mine",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
      draft.toneById["local:p2"] = {
        id: "local:p2",
        name: "Other",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_001,
        localProfileId: "p2",
      };
    });
    render();
    selectProfile("Mine");

    const field = must(
      container.querySelector<HTMLInputElement>("input[maxlength]"),
      "profile name field",
    );
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setValue?.call(field, " Other ");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      field.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    });
    render();

    // The text that was sent carries the padding, so the field has to compare
    // against that and not against the trimmed name the store received.
    expect(lastStoredProfiles?.custom.map((profile) => profile.name)).toEqual([
      "Other 2",
      "Other",
    ]);
    expect(field.value).toBe("Other 2");
  });

  it("keeps an unsaved name through an unrelated render", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          { id: "p1", name: "Mine", baseToneId: "default", overrides: {} },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "Mine",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();
    selectProfile("Mine");

    const field = must(
      container.querySelector<HTMLInputElement>("input[maxlength]"),
      "profile name field",
    );
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setValue?.call(field, "Draft");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // No commit happened, so the store still holds the old name and a render
    // for any other reason must not throw the edit away.
    render();
    expect(field.value).toBe("Draft");
    expect(lastStoredProfiles).toBeUndefined();
  });

  it("keeps a newer edit when an older save lands", async () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          { id: "p1", name: "Mine", baseToneId: "default", overrides: {} },
          { id: "p2", name: "Other", baseToneId: "default", overrides: {} },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "Mine",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
      draft.toneById["local:p2"] = {
        id: "local:p2",
        name: "Other",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_001,
        localProfileId: "p2",
      };
    });
    render();
    selectProfile("Mine");

    const field = must(
      container.querySelector<HTMLInputElement>("input[maxlength]"),
      "profile name field",
    );
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    const type = (value: string) =>
      act(() => {
        setValue?.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });

    // Hold the write open so a newer keystroke lands before the older save.
    let finish: (() => void) | undefined;
    setLocalStyleProfilesMock.mockImplementationOnce((update) => {
      const current = getAppState().settings.localStyleProfiles;
      const next = typeof update === "function" ? update(current) : update;
      return new Promise<void>((resolve) => {
        finish = () =>
          act(() => {
            lastStoredProfiles = next;
            produceAppState((draft) => {
              draft.settings.localStyleProfiles = next;
            });
            resolve();
          });
      });
    });

    type("Other");
    act(() => {
      field.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      field.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    });
    type("Other draft");
    // The store now holds the suffixed name the older save produced, and the
    // subscription that follows it must leave the newer keystrokes alone. No
    // forced render: the mock notifies subscribers like the action does.
    finish?.();

    expect(lastStoredProfiles?.custom.map((profile) => profile.name)).toEqual([
      "Other 2",
      "Other",
    ]);
    expect(field.value).toBe("Other draft");
  });

  it("scrolls the preview with the page instead of under the caption band", () => {
    seed();
    render();

    // The page's caption band is its only sticky child, and it covers anything
    // parked at the same top edge. The preview column used to stick there, so
    // the band hid it as soon as the page scrolled.
    const generatedStyles = Array.from(
      document.querySelectorAll("style[data-emotion]"),
      (style) => style.textContent ?? "",
    )
      .join("\n")
      .replace(/\s+/g, "");

    expect(generatedStyles).not.toContain("position:sticky");
  });

  it("shows one section at a time and keeps the rest a click away", () => {
    seed();
    render();

    // Every section keeps its panel mounted so each tab names the panel it
    // controls. Only the selected panel is visible, so the person still reads
    // and tabs through one section at a time.
    const hidden = (key: string): boolean =>
      must(
        container.querySelector<HTMLElement>(`[data-setting-key="${key}"]`),
        key,
      ).closest("[hidden]") !== null;
    expect(hidden("local-style-fillers")).toBe(false);
    expect(hidden("local-style-spelling")).toBe(true);

    const tab = must(
      Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
        (candidate) => candidate.textContent?.startsWith("Grammar"),
      ) ?? null,
      "grammar tab",
    );
    act(() => tab.click());

    expect(hidden("local-style-fillers")).toBe(true);
    expect(hidden("local-style-spelling")).toBe(false);
  });

  it("marks the section that holds a change from the defaults", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: { default: { grammar: { spelling: false } } },
        custom: [],
      };
    });
    render();

    const tabs = Array.from(
      container.querySelectorAll<HTMLElement>('[role="tab"]'),
    );
    const grammar = must(
      tabs.find((candidate) => candidate.textContent?.startsWith("Grammar")) ??
        null,
      "grammar tab",
    );
    const writing = must(
      tabs.find((candidate) => candidate.textContent?.startsWith("Writing")) ??
        null,
      "writing tab",
    );

    expect(grammar.textContent).toContain("customized");
    expect(writing.textContent).not.toContain("customized");

    // Every tab reserves the dot's width, so gaining a change cannot move the
    // tabs beside it.
    for (const tab of tabs) {
      expect(tab.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
    }
  });

  it("stops marking a section once its values match the defaults again", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {
          default: { cleanup: { fillers: true }, grammar: { spelling: false } },
        },
        custom: [],
      };
    });
    render();

    const tabs = Array.from(
      container.querySelectorAll<HTMLElement>('[role="tab"]'),
    );
    const corrections = must(
      tabs.find((candidate) =>
        candidate.textContent?.startsWith("Corrections"),
      ) ?? null,
      "corrections tab",
    );
    const grammar = must(
      tabs.find((candidate) => candidate.textContent?.startsWith("Grammar")) ??
        null,
      "grammar tab",
    );

    // Filler removal defaults to on, so an override that names it and leaves it
    // on is not a change, and the dot would point at nothing.
    expect(corrections.textContent).not.toContain("customized");
    expect(grammar.textContent).toContain("customized");
  });

  it("names each LocalStyleProfilesSettings listbox from its own trigger", async () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "My profile",
            baseToneId: "bullets",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "My profile",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();

    const openNamedListbox = async (
      settingKey: string,
      expectedName: string,
    ) => {
      const row = must(
        container.querySelector<HTMLElement>(
          `[data-setting-key="${settingKey}"]`,
        ),
        `${settingKey} row`,
      );
      const trigger = must(
        row.querySelector<HTMLElement>('[role="combobox"]'),
        `${settingKey} combobox`,
      );
      expect(trigger.getAttribute("aria-label")).toBe(expectedName);
      act(() => {
        trigger.dispatchEvent(
          new MouseEvent("mousedown", { bubbles: true, button: 0 }),
        );
      });
      await waitForMenuState(true);
      const listbox = must(
        document.querySelector<HTMLElement>('[role="listbox"]'),
        `${settingKey} listbox`,
      );
      expect(listbox.getAttribute("aria-label")).toBe(expectedName);
      const options = Array.from(
        listbox.querySelectorAll<HTMLElement>('[role="option"]'),
      );
      expect(options.length).toBeGreaterThan(1);
      expect(
        options.every(
          (option) =>
            (
              option.getAttribute("aria-label") ??
              option.textContent ??
              ""
            ).trim().length > 0,
        ),
      ).toBe(true);
      return options;
    };
    const selectAndClose = async (options: HTMLElement[], text?: string) => {
      const option = must(
        options.find((candidate) =>
          text
            ? candidate.textContent?.includes(text)
            : candidate.getAttribute("aria-selected") === "true",
        ) ?? null,
        text ? `${text} option` : "selected option",
      );
      act(() => option.click());
      await waitForMenuState(false);
    };

    await selectAndClose(
      await openNamedListbox("local-style-profile", "Local style to tune"),
      "My profile",
    );
    await selectAndClose(
      await openNamedListbox("local-style-base", "Base style"),
    );
    await selectAndClose(
      await openNamedListbox("local-style-strictness", "Correction strictness"),
    );

    const writing = must(
      Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
        (tab) => tab.textContent?.includes("Writing"),
      ) ?? null,
      "Writing tab",
    );
    act(() => writing.click());

    for (const [settingKey, label] of [
      ["local-style-register", "Register"],
      ["local-style-concision", "Concision"],
      ["local-style-contractions", "Contractions"],
      ["local-style-spelling-variant", "Regional spelling"],
      ["local-style-list-marker", "List marker"],
    ]) {
      const options = await openNamedListbox(settingKey, label);
      const selected = must(
        options.find(
          (option) => option.getAttribute("aria-selected") === "true",
        ) ?? null,
        `${settingKey} selected option`,
      );
      act(() => selected.click());
      await waitForMenuState(false);
    }
  });

  it("names the prose paragraph listbox", async () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "My profile",
            baseToneId: "default",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "My profile",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();

    const profileRow = must(
      container.querySelector<HTMLElement>(
        '[data-setting-key="local-style-profile"]',
      ),
      "profile row",
    );
    const profileTrigger = must(
      profileRow.querySelector<HTMLElement>('[role="combobox"]'),
      "profile combobox",
    );
    act(() => {
      profileTrigger.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
    });
    await waitForMenuState(true);
    const profileListbox = must(
      document.querySelector<HTMLElement>('[role="listbox"]'),
      "profile listbox",
    );
    const customProfile = must(
      Array.from(
        profileListbox.querySelectorAll<HTMLElement>('[role="option"]'),
      ).find((option) => option.textContent?.includes("My profile")) ?? null,
      "custom profile option",
    );
    act(() => customProfile.click());
    await waitForMenuState(false);

    const writing = must(
      Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
        (tab) => tab.textContent?.includes("Writing"),
      ) ?? null,
      "Writing tab",
    );
    act(() => writing.click());
    const paragraphRow = must(
      container.querySelector<HTMLElement>(
        '[data-setting-key="local-style-paragraphs"]',
      ),
      "paragraph row",
    );
    const paragraphTrigger = must(
      paragraphRow.querySelector<HTMLElement>('[role="combobox"]'),
      "paragraph combobox",
    );
    expect(paragraphTrigger.getAttribute("aria-label")).toBe("Paragraphs");
    act(() => {
      paragraphTrigger.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
    });
    await waitForMenuState(true);
    const paragraphListbox = must(
      document.querySelector<HTMLElement>('[role="listbox"]'),
      "paragraph listbox",
    );
    expect(paragraphListbox.getAttribute("aria-label")).toBe("Paragraphs");
    const selectedParagraphOption = must(
      Array.from(
        paragraphListbox.querySelectorAll<HTMLElement>('[role="option"]'),
      ).find((option) => option.getAttribute("aria-selected") === "true") ??
        null,
      "selected paragraph option",
    );
    expect(
      (
        selectedParagraphOption.getAttribute("aria-label") ??
        selectedParagraphOption.textContent ??
        ""
      ).trim(),
    ).not.toBe("");
    act(() => selectedParagraphOption.click());
  });

  it("names the strictness options in the description the reader sees", () => {
    seed();
    render();

    // The description points at two option labels. Spelled out by hand it
    // drifted from the select in every locale, so both names are read from the
    // same descriptors the options render.
    const row = must(
      container.querySelector<HTMLElement>(
        '[data-setting-key="local-style-strictness"]',
      ),
      "strictness row",
    );
    const text = row.textContent ?? "";
    expect(text).toContain("Balanced applies every rule.");
    expect(text).toContain(
      "Conservative keeps a phrase unless the correction is near certain.",
    );
    expect(
      must(
        row.querySelector<HTMLElement>('[role="combobox"]'),
        "strictness select",
      ).textContent,
    ).toBe("Balanced");
  });

  it("names the contractions options in the description the reader sees", () => {
    seed();
    render();

    const writing = must(
      Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
        (candidate) => candidate.textContent?.startsWith("Writing"),
      ) ?? null,
      "writing tab",
    );
    act(() => writing.click());

    const row = must(
      container.querySelector<HTMLElement>(
        '[data-setting-key="local-style-contractions"]',
      ),
      "contractions row",
    );
    const text = row.textContent ?? "";
    const selected = must(
      row.querySelector<HTMLElement>('[role="combobox"]'),
      "contractions select",
    ).textContent;
    expect(selected).toBe("Match register");
    expect(text).toContain(
      "Match register expands contractions in Formal and contracts them in Casual.",
    );
  });

  it("stores correction strictness for the style being tuned", () => {
    seed();
    render();

    const combobox = must(
      container.querySelector<HTMLElement>(
        '[role="combobox"][aria-label="Correction strictness"]',
      ),
      "strictness select",
    );
    act(() => {
      combobox.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 }),
      );
    });
    const option = must(
      Array.from(document.querySelectorAll<HTMLElement>("[role=option]")).find(
        (candidate) => candidate.textContent?.includes("Conservative"),
      ) ?? null,
      "conservative option",
    );
    act(() => option.click());

    expect(overrideWrites.at(-1)).toMatchObject({
      toneId: "default",
      overrides: expect.objectContaining({ strictness: "conservative" }),
    });
  });

  it("re-reads the keyboard layout when the window regains focus", async () => {
    seed((draft) => {
      draft.dictationLanguageOverride = KEYBOARD_LAYOUT_LANGUAGE;
    });
    invokeMock.mockResolvedValue("en");
    await act(async () => {
      render();
      await Promise.resolve();
    });

    const sample = must(
      container.querySelector<HTMLTextAreaElement>("textarea"),
      "sample dictation",
    ).value;
    const previewText = () => previewResult("friday").textContent ?? "";

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(previewText()).not.toBe(sample);

    invokeMock.mockResolvedValue("de");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });

    expect(invokeMock).toHaveBeenCalledTimes(2);
    // German is not English, so the engine leaves the sample as it is.
    expect(previewText()).toBe(sample);
  });

  it("ignores a language lookup that a later one replaced", async () => {
    seed((draft) => {
      draft.dictationLanguageOverride = KEYBOARD_LAYOUT_LANGUAGE;
    });
    const pending: Array<(language: string) => void> = [];
    invokeMock.mockImplementation(
      () => new Promise<string>((resolve) => pending.push(resolve)),
    );
    await act(async () => {
      render();
      await Promise.resolve();
    });

    const sample = must(
      container.querySelector<HTMLTextAreaElement>("textarea"),
      "sample dictation",
    ).value;
    const previewText = () => previewResult("friday").textContent ?? "";

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(pending).toHaveLength(2);

    // The newer request answers first and settles the preview on German, then
    // the older request answers with English and must not undo it.
    await act(async () => {
      pending[1]?.("de");
      await Promise.resolve();
    });
    await act(async () => {
      pending[0]?.("en");
      await Promise.resolve();
    });

    expect(previewText()).toBe(sample);
  });

  it("marks the words a style changed and counts the edits", () => {
    seed();
    render();

    const result = previewResult("friday");

    const removed = Array.from(result.querySelectorAll("del"))
      .map((element) => element.textContent ?? "")
      .join("");
    // The filler and the hesitation are struck, and the rest of the sentence
    // reads as the style wrote it, including the capital the engine added.
    expect(removed).toContain("um");
    expect(removed).toContain("uh");
    expect(visibleResult(result)).toContain(
      "I think we should move the review to Friday",
    );
    expect(container.textContent).toContain("2 changes");
  });

  it("marks a correction with an insertion beside the struck word", () => {
    seed();
    render();

    typeSample("there is many reasons to wait");

    const result = previewResult("reasons");

    // The agreement fix reads as a struck word and the word written in its
    // place, and the rest of the sentence stands.
    expect(
      Array.from(result.querySelectorAll("del")).map(
        (element) => element.textContent,
      ),
    ).toContain("Removed: is");
    expect(
      Array.from(result.querySelectorAll("ins")).map(
        (element) => element.textContent,
      ),
    ).toContain("Added: are");
    // The result reads as the styled text; the struck words are the only
    // thing the reader sees on top of it.
    expect(visibleResult(result)).toBe("There are many reasons to wait.");
  });

  it("puts the sample back when the reader edited it", () => {
    seed();
    render();

    const textarea = must(
      container.querySelector<HTMLTextAreaElement>("textarea"),
      "sample dictation",
    );
    const original = textarea.value;
    const restoreBefore = must(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Restore sample",
      ) ?? null,
      "restore sample",
    );
    expect(restoreBefore.disabled).toBe(true);

    typeSample("a different sentence");

    const restore = must(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Restore sample",
      ) ?? null,
      "restore sample",
    );
    act(() => restore.click());

    expect(
      must(
        container.querySelector<HTMLTextAreaElement>("textarea"),
        "sample dictation",
      ).value,
    ).toBe(original);
  });

  it("caps the sample so a pasted document cannot hold the page", () => {
    seed();
    render();

    const textarea = must(
      container.querySelector<HTMLTextAreaElement>("textarea"),
      "sample dictation",
    );
    expect(textarea.getAttribute("maxlength")).toBe("2000");
    expect(container.textContent).not.toContain("stops at 2000 characters");

    typeSample("a".repeat(2000));

    // The cap is silent when a paste is truncated, so the field says it ran out
    // of room rather than dropping the rest of the text without a word.
    expect(container.textContent).toContain("stops at 2000 characters");
  });

  it("says why a non-English sample is left alone", async () => {
    seed((draft) => {
      draft.dictationLanguageOverride = KEYBOARD_LAYOUT_LANGUAGE;
    });
    invokeMock.mockResolvedValue("de");
    await act(async () => {
      render();
      await Promise.resolve();
    });

    expect(container.textContent).toContain(
      "Local styling supports English only, so this sample is left unchanged.",
    );
  });

  it("says so when a style leaves the sample alone", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {
          default: {
            cleanup: {
              fillers: false,
              stutters: false,
              selfCorrections: false,
              spokenPunctuation: false,
              spokenForms: false,
            },
            grammar: {
              spelling: false,
              agreement: false,
              articles: false,
              wordConfusion: false,
              punctuation: false,
            },
          },
        },
        custom: [],
      };
    });
    render();

    typeSample("Move the review to Friday.");

    expect(container.textContent).toContain("No changes");
    expect(container.textContent).toContain(
      "This style leaves the sample unchanged.",
    );
  });

  it("names a change that is only capitals and sentence marks", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: { default: { cleanup: { fillers: false } } },
        custom: [],
      };
    });
    render();

    // With the fillers kept, the only difference left is the capital and the
    // sentence marks, which the preview does not strike.
    expect(container.textContent).not.toContain("No changes");
    expect(container.textContent).toContain(
      "This style only changes capitals, spacing and sentence marks in this sample.",
    );
  });

  it("keeps the original text when cleanup empties the sample", () => {
    seed();
    render();

    // Filler-only input is what a subtractive pass empties. The live path keeps
    // the raw transcript rather than inserting nothing, so the preview has to
    // show the sample and say why instead of claiming there is nothing here.
    typeSample("um uh er");

    expect(container.textContent).not.toContain("Nothing to preview yet.");
    expect(container.textContent).toContain("um uh er");
    expect(container.textContent).toContain(
      "Cleanup removes every word in this sample, so Local mode keeps the original text.",
    );
  });

  it("says there is nothing to preview only when the sample is blank", () => {
    seed();
    render();

    typeSample("   ");

    expect(container.textContent).toContain("Nothing to preview yet.");
    expect(container.textContent).not.toContain(
      "Cleanup removes every word in this sample",
    );
  });

  it("claims no surface-only change when the sample is too long to compare", () => {
    seed();
    render();

    // Over the comparison limit the card has no marks to read. A capital and a
    // sentence mark still change the text, and claiming the style moved only
    // those would hide whatever else it did.
    typeSample(
      Array.from({ length: 401 }, (_, index) => `word${index}`).join(" "),
    );

    expect(container.textContent).not.toContain(
      "This style only changes capitals, spacing and sentence marks in this sample.",
    );
  });

  it("gives every tab its own panel and shows only the selected one", () => {
    seed();
    render();

    const tabs = Array.from(
      container.querySelectorAll<HTMLElement>('[role="tab"]'),
    );
    expect(tabs).toHaveLength(3);
    for (const tab of tabs) {
      const panel = must(
        container.querySelector<HTMLElement>(
          `#${CSS.escape(tab.getAttribute("aria-controls") ?? "")}`,
        ),
        `panel for ${tab.textContent ?? "tab"}`,
      );
      // A panel is labelled by the tab it belongs to, so a screen reader
      // announces the section the controls below it change.
      expect(panel.getAttribute("aria-labelledby")).toBe(tab.id);
      const selected = tab.getAttribute("aria-selected") === "true";
      expect(panel.hasAttribute("hidden")).toBe(!selected);
    }
  });

  it("puts the preview after the controls in the document", () => {
    seed();
    render();

    const sample = must(container.querySelector("textarea"), "sample field");
    const controls = must(
      container.querySelector<HTMLElement>(
        '[data-setting-key="local-style-profile"]',
      ),
      "profile row",
    );
    // The knobs come before the result. Preview-first put the first control
    // 525px below the top of the dialog body at an 820px window, so a person
    // could not change anything without scrolling past a result for a style
    // they had not chosen yet.
    expect(
      controls.compareDocumentPosition(sample) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("marks a custom profile that reuses a built-in name", () => {
    seed((draft) => {
      draft.toneById.default = {
        id: "default",
        name: "Polished",
        promptTemplate: "",
        isSystem: true,
        createdAt: 0,
        sortOrder: 0,
      };
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "Polished",
            baseToneId: "default",
            overrides: {},
          },
        ],
      };
      draft.toneById["local:p1"] = {
        id: "local:p1",
        name: "Polished",
        promptTemplate: "",
        isSystem: false,
        createdAt: 0,
        sortOrder: 10_000,
        localProfileId: "p1",
      };
    });
    render();

    const labels = profileOptionLabels();

    expect(labels).toContain("Polished");
    expect(labels).toContain("Polished (custom)");
  });

  it("keeps every custom label distinct from the labels around it", () => {
    // A custom named after another custom's rendered label used to come out
    // with the same visible text and the same accessible name.
    seed((draft) => {
      draft.toneById.default = {
        id: "default",
        name: "Polished",
        promptTemplate: "",
        isSystem: true,
        createdAt: 0,
        sortOrder: 0,
      };
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          { id: "p1", name: "Polished", baseToneId: "default", overrides: {} },
          {
            id: "p2",
            name: "Polished (custom)",
            baseToneId: "default",
            overrides: {},
          },
        ],
      };
      for (const id of ["p1", "p2"]) {
        draft.toneById[`local:${id}`] = {
          id: `local:${id}`,
          name: id,
          promptTemplate: "",
          isSystem: false,
          createdAt: 0,
          sortOrder: 10_000,
          localProfileId: id,
        };
      }
    });
    render();

    const labels = profileOptionLabels();

    expect(labels).toHaveLength(new Set(labels).size);
    expect(labels.filter((label) => label.startsWith("Polished"))).toHaveLength(
      3,
    );
  });

  it("keeps labels distinct when a name matches a generated one first", () => {
    // The reverse order of the case above: the custom named after the suffix is
    // listed before the one that takes the suffix, so the generated label was
    // handed out twice.
    seed((draft) => {
      draft.toneById.default = {
        id: "default",
        name: "Polished",
        promptTemplate: "",
        isSystem: true,
        createdAt: 0,
        sortOrder: 0,
      };
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [
          {
            id: "p1",
            name: "Polished (custom)",
            baseToneId: "default",
            overrides: {},
          },
          { id: "p2", name: "Polished", baseToneId: "default", overrides: {} },
        ],
      };
      for (const id of ["p1", "p2"]) {
        draft.toneById[`local:${id}`] = {
          id: `local:${id}`,
          name: id,
          promptTemplate: "",
          isSystem: false,
          createdAt: 0,
          sortOrder: 10_000,
          localProfileId: id,
        };
      }
    });
    render();

    const labels = profileOptionLabels();

    expect(labels).toHaveLength(new Set(labels).size);
    expect(labels).toContain("Polished (custom)");
    expect(labels).toContain("Polished 2 (custom)");
  });

  it("resets one section without touching the others", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {
          default: {
            cleanup: { fillers: false },
            grammar: { spelling: false },
          },
        },
        custom: [],
      };
    });
    render();

    const reset = must(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Reset section",
      ) ?? null,
      "reset section",
    );
    act(() => reset.click());

    // Only the corrections keys go, so the grammar change the reader made
    // survives a reset of the section they were looking at.
    expect(overrideWrites.at(-1)).toEqual({
      toneId: "default",
      overrides: { grammar: { spelling: false } },
    });
  });

  it("keeps the section reset disabled for a style that matches its defaults", () => {
    seed();
    render();

    const reset = must(
      Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Reset section",
      ) ?? null,
      "reset section",
    );
    expect(reset.disabled).toBe(true);
  });

  it("names the output shape a style writes", () => {
    seed((draft) => {
      draft.settings.localStyleProfiles = {
        builtIn: {},
        custom: [],
      };
    });
    render();

    const grammarTab = must(
      Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find(
        (candidate) => candidate.textContent?.startsWith("Writing"),
      ) ?? null,
      "writing tab",
    );
    act(() => grammarTab.click());

    expect(
      container.querySelector('[data-setting-key="local-style-output"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Prose");
  });
});

it("keeps the result count in a live region before it has anything to say", () => {
  // A live region inserted together with its text is not announced, so the
  // region has to exist while the count is still empty.
  render();
  typeSample("");

  const status = must(
    container.querySelector('[role="status"]'),
    "status region",
  );
  expect(status.textContent).toBe("");
});
