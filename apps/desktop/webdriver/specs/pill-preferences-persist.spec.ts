import { browser } from "@wdio/globals";

// Drives the running Tauri build, not a mock: it toggles a pill appearance
// preference through the real command layer, refreshes the webview, and reads
// the value back from the same SQLite database the app opens at boot.
describe("pill appearance preferences survive a webview reload", () => {
  // The macOS WebDriver config serves the renderer in Chrome, where there is no
  // Tauri bridge. This spec drives real commands, so skip it on that surface
  // rather than waiting 20 seconds for a bridge that cannot appear.
  before(async function (this: { skip: () => void }) {
    const isTauri = await browser.execute(() =>
      Boolean((window as any).__TAURI_INTERNALS__?.invoke),
    );
    if (!isTauri) this.skip();
  });

  const waitForBridge = async () => {
    await browser.waitUntil(
      async () =>
        Boolean(
          await browser.execute(() =>
            Boolean((window as any).__TAURI_INTERNALS__?.invoke),
          ),
        ),
      { timeout: 20_000, timeoutMsg: "Tauri IPC bridge never appeared" },
    );
  };

  const readPreferences = async () =>
    browser.execute(async () => {
      const invoke = (window as any).__TAURI_INTERNALS__.invoke;
      return invoke("user_preferences_get", {
        args: { userId: "local-user-id" },
      });
    });

  const writePreferences = async (preferences: Record<string, unknown>) =>
    browser.execute(async (next: Record<string, unknown>) => {
      const invoke = (window as any).__TAURI_INTERNALS__.invoke;
      return invoke("user_preferences_set", { preferences: next });
    }, preferences);

  const ensurePreferencesRow = async () => {
    await browser.waitUntil(
      async () => {
        try {
          const existing = await readPreferences();
          if (existing) return true;
          await writePreferences({
            userId: "local-user-id",
            pillBoundaryDeformation: false,
            pillLoadingIndicator: "verbatim",
          });
          return Boolean(await readPreferences());
        } catch {
          return false;
        }
      },
      {
        timeout: 20_000,
        interval: 500,
        timeoutMsg: "preferences row never appeared",
      },
    );
  };

  it("keeps the boundary toggle and loading indicator after reload", async () => {
    await waitForBridge();
    await ensurePreferencesRow();

    const before = (await readPreferences()) as Record<string, unknown> | null;
    expect(before).not.toBeNull();
    const originalBoundary = Boolean(before?.pillBoundaryDeformation);
    const originalLoading = String(before?.pillLoadingIndicator ?? "");
    const flipped = !originalBoundary;

    await writePreferences({
      ...(before as Record<string, unknown>),
      pillBoundaryDeformation: flipped,
    });
    const saved = (await readPreferences()) as Record<string, unknown>;
    expect(saved.pillBoundaryDeformation).toBe(flipped);

    await browser.refresh();
    await waitForBridge();

    const reloaded = (await readPreferences()) as Record<string, unknown>;
    expect(reloaded.pillBoundaryDeformation).toBe(flipped);
    expect(reloaded.pillLoadingIndicator).toBe(originalLoading);

    await writePreferences({
      ...(reloaded as Record<string, unknown>),
      pillBoundaryDeformation: originalBoundary,
    });
  });
});
