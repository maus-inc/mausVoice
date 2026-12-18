import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tauri-apps/api/core")>();
  return { ...actual, invoke: invokeMock };
});

import {
  concreteLanguageOrUndefined,
  KEYBOARD_LAYOUT_LANGUAGE,
} from "./language.utils";
import { resolveConcreteDictationLanguage } from "./user.utils";

beforeEach(() => {
  invokeMock.mockReset();
});

describe("resolveConcreteDictationLanguage", () => {
  it("resolves the keyboard-layout sentinel to the layout in use", async () => {
    // The sentinel names a layout, not a language: a provider given the word
    // rejects it, and a take that outlived the pill has no store left to ask.
    invokeMock.mockResolvedValue("fr-FR");

    await expect(
      resolveConcreteDictationLanguage(KEYBOARD_LAYOUT_LANGUAGE),
    ).resolves.toBe("fr");
    expect(invokeMock).toHaveBeenCalledWith("get_keyboard_language");
  });

  it("falls back to English when the layout cannot be read", async () => {
    invokeMock.mockRejectedValue(new Error("no keyboard"));

    await expect(
      resolveConcreteDictationLanguage(KEYBOARD_LAYOUT_LANGUAGE),
    ).resolves.toBe("en");
  });

  it("keeps auto-detect and narrows a locale without asking the keyboard", async () => {
    await expect(resolveConcreteDictationLanguage("auto")).resolves.toBe(
      "auto",
    );
    await expect(resolveConcreteDictationLanguage("en-US")).resolves.toBe("en");
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("concreteLanguageOrUndefined", () => {
  it("never hands a provider the layout sentinel", () => {
    // Defence in depth for the session boundary: a caller that passes the
    // sentinel gets the live resolution instead of a thrown coercion.
    expect(
      concreteLanguageOrUndefined(KEYBOARD_LAYOUT_LANGUAGE),
    ).toBeUndefined();
    expect(concreteLanguageOrUndefined(null)).toBeUndefined();
    expect(concreteLanguageOrUndefined("")).toBeUndefined();
    expect(concreteLanguageOrUndefined("fr")).toBe("fr");
    expect(concreteLanguageOrUndefined("auto")).toBe("auto");
  });
});
