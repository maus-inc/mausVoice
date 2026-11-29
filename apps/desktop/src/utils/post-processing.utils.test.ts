import type { ApiKey, ApiKeyProvider, Tone } from "@maus-inc/types";
import { beforeEach, describe, expect, it } from "vitest";
import { INITIAL_APP_STATE, type AppState } from "../state/app.state";
import {
  getLocalStyleNames,
  isPostProcessingEnabled,
  isPostProcessingOff,
  isStyleSelectionAvailable,
  toneNeedsLlm,
} from "./post-processing.utils";

const makeApiKey = (
  provider: ApiKeyProvider = "groq",
  keyFull: string | null = "secret",
): ApiKey => ({
  id: "post-processing-key",
  name: "Post-processing",
  provider,
  createdAt: "2026-08-19T00:00:00.000Z",
  keyFull,
});

describe("isPostProcessingEnabled", () => {
  let state: AppState;

  beforeEach(() => {
    state = structuredClone(INITIAL_APP_STATE);
  });

  it("is disabled when the mode has not been configured", () => {
    expect(isPostProcessingEnabled(state)).toBe(false);
  });

  it("is disabled in off mode even when a valid provider is selected", () => {
    state.settings.aiPostProcessing.mode = "none";
    state.settings.aiPostProcessing.selectedApiKeyId = "post-processing-key";
    state.apiKeyById["post-processing-key"] = makeApiKey();

    expect(isPostProcessingEnabled(state)).toBe(false);
  });

  it("is disabled in API mode without a selected provider", () => {
    state.settings.aiPostProcessing.mode = "api";

    expect(isPostProcessingEnabled(state)).toBe(false);
  });

  it("is disabled in API mode when the selected provider is stale", () => {
    state.settings.aiPostProcessing.mode = "api";
    state.settings.aiPostProcessing.selectedApiKeyId = "missing-key";

    expect(isPostProcessingEnabled(state)).toBe(false);
  });

  it("is enabled in API mode with a configured provider key", () => {
    state.settings.aiPostProcessing.mode = "api";
    state.settings.aiPostProcessing.selectedApiKeyId = "post-processing-key";
    state.apiKeyById["post-processing-key"] = makeApiKey();

    expect(isPostProcessingEnabled(state)).toBe(true);
  });

  it.each(["ollama", "openai-compatible"] as const)(
    "supports the keyless %s provider just like the generation pipeline",
    (provider) => {
      state.settings.aiPostProcessing.mode = "api";
      state.settings.aiPostProcessing.selectedApiKeyId = "post-processing-key";
      state.apiKeyById["post-processing-key"] = makeApiKey(provider, null);

      expect(isPostProcessingEnabled(state)).toBe(true);
    },
  );
});

describe("isPostProcessingOff", () => {
  let state: AppState;

  beforeEach(() => {
    state = structuredClone(INITIAL_APP_STATE);
  });

  it("is true before a mode is chosen and in the off mode", () => {
    expect(isPostProcessingOff(state)).toBe(true);

    state.settings.aiPostProcessing.mode = "none";
    expect(isPostProcessingOff(state)).toBe(true);
  });

  it("is false in API mode even before a usable provider is selected", () => {
    state.settings.aiPostProcessing.mode = "api";

    // Not the same question as `isPostProcessingEnabled`: this state is on and
    // misconfigured, so the app still offers the provider controls and must not
    // describe itself as running only local styles.
    expect(isPostProcessingOff(state)).toBe(false);
    expect(isPostProcessingEnabled(state)).toBe(false);
  });
});

describe("isStyleSelectionAvailable", () => {
  let state: AppState;

  beforeEach(() => {
    state = structuredClone(INITIAL_APP_STATE);
  });

  it("is available even when post-processing is disabled (fast path)", () => {
    state.settings.aiPostProcessing.mode = "none";
    expect(isStyleSelectionAvailable(state)).toBe(true);
  });

  it("is available when tones exist", () => {
    state.toneById["default"] = {
      id: "default",
      name: "Polished",
      promptTemplate: "test",
      isSystem: true,
      createdAt: 0,
      sortOrder: 0,
    };
    expect(isStyleSelectionAvailable(state)).toBe(true);
  });
});

describe("toneNeedsLlm", () => {
  it.each([
    "default",
    "email",
    "chat",
    "formal",
    "prompt",
    "bullets",
    "concise",
    "notes",
  ])("keeps the built-in %s style local", (id) => {
    // The processing path applies a deterministic transform for each of these
    // with no provider, so none of them needs the LLM.
    expect(toneNeedsLlm({ id })).toBe(false);
  });

  it("counts a verbatim tone as local even though it has no transform", () => {
    // Verbatim asks the processing path for no change at all, which the app can
    // honour on its own: the raw transcript is already the answer.
    expect(
      toneNeedsLlm({ id: "verbatim", shouldDisablePostProcessing: true }),
    ).toBe(false);
  });

  it("counts a custom style as needing the LLM", () => {
    // A custom style is a free-form prompt. Nothing but a provider can read it.
    expect(toneNeedsLlm({ id: "my-project-update" })).toBe(true);
  });
});

describe("getLocalStyleNames", () => {
  const makeTone = (
    id: string,
    name: string,
    overrides: Partial<Tone> = {},
  ): Tone => ({
    id,
    name,
    promptTemplate: "test",
    isSystem: true,
    createdAt: 0,
    sortOrder: 0,
    ...overrides,
  });

  it("names the built-in styles in the order the picker shows them", () => {
    const toneById: Record<string, Tone> = {
      "my-style": makeTone("my-style", "Mine", {
        isSystem: false,
        sortOrder: -1,
      }),
      default: makeTone("default", "Polished", { sortOrder: 0 }),
      verbatim: makeTone("verbatim", "Verbatim", {
        sortOrder: 1,
        shouldDisablePostProcessing: true,
      }),
      email: makeTone("email", "Email", { sortOrder: 2 }),
      "retired-tone": makeTone("retired-tone", "Retired", { sortOrder: 3 }),
      notes: makeTone("notes", "Notes", { sortOrder: 7 }),
    };

    expect(getLocalStyleNames(toneById)).toEqual([
      "Polished",
      "Email",
      "Notes",
    ]);
  });

  it("follows the store order when it disagrees with sortOrder", () => {
    // The picker sorts system styles by group and creation time, which are both
    // equal, so it shows store order. A list re-sorted by `sortOrder` would
    // name the styles in one order and show them in another.
    const toneById: Record<string, Tone> = {
      notes: makeTone("notes", "Notes", { sortOrder: 0 }),
      email: makeTone("email", "Email", { sortOrder: 9 }),
    };

    expect(getLocalStyleNames(toneById)).toEqual(["Notes", "Email"]);
  });

  it("returns nothing before the style list has loaded", () => {
    expect(getLocalStyleNames({})).toEqual([]);
  });
});
