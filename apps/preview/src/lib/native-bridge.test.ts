import { describe, expect, it } from "vitest";
import { createNativeAnswers, installNativeBridge } from "./native-bridge";

describe("the preview native answers", () => {
  it("echoes a preference save, because the repository maps the payload back", () => {
    const answers = createNativeAnswers();
    const preferences = { userId: "local", postProcessingMode: "local" };
    expect(answers("user_preferences_set", { preferences })).toEqual(
      preferences,
    );
  });

  it("returns the saved row on the next read, so a write survives it", () => {
    const answers = createNativeAnswers();
    expect(
      answers("user_preferences_get", { args: { userId: "local" } }),
    ).toBeNull();
    const preferences = { userId: "local", postProcessingMode: "local" };
    answers("user_preferences_set", { preferences });
    expect(
      answers("user_preferences_get", { args: { userId: "local" } }),
    ).toEqual(preferences);
  });

  it("lists no app targets and echoes an upsert, so a clear finds nothing stale", () => {
    const answers = createNativeAnswers();
    expect(answers("app_target_list", undefined)).toEqual([]);
    const params = { id: "app-1", name: "Notes", toneId: null };
    expect(answers("app_target_upsert", { args: params })).toEqual(params);
  });

  it("reports the preview tab as a focused, unmaximised window", () => {
    // A null here reached the title bar's focused state, which painted every
    // window control dimmed for the whole session.
    const answers = createNativeAnswers();
    expect(answers("plugin:window|is_focused", undefined)).toBe(true);
    expect(answers("plugin:window|is_maximized", undefined)).toBe(false);
  });

  it("falls through for a command it does not answer", () => {
    const answers = createNativeAnswers((cmd) => `fallback:${cmd}`);
    expect(answers("plugin:store|load", {})).toBe("fallback:plugin:store|load");
    expect(createNativeAnswers()("plugin:store|load", {})).toBeNull();
  });
});

describe("the preview native bridge", () => {
  it("answers a write as the main window, so the local-data gate allows it", async () => {
    installNativeBridge();
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: string } };
          invoke: (cmd: string, args: unknown) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    expect(internals.metadata.currentWindow.label).toBe("main");
    const preferences = { userId: "local", postProcessingMode: "none" };
    await expect(
      internals.invoke("user_preferences_set", { preferences }),
    ).resolves.toEqual(preferences);
  });
});
