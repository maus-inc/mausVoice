import { browser, $, expect } from "@wdio/globals";

type TileLocator = ReturnType<typeof $>;

/**
 * MausAgent native deliverable contract (webdriver).
 *
 * Implementation map:
 *   k5.9.9.1  #299 switch row press transform — apps/desktop/src/components/common/ListTile.tsx
 *             (switch semantics: apps/desktop/src/components/settings/SettingRow.tsx)
 *   m3.0.0.1  #300 History navigation only (no saved-audio playback measurement)
 *   r7.3.0.2  #301 sidebar route prefetch        — apps/desktop/src/utils/route-prefetch.ts
 *   v2.0.7.0  #307 version tag overlap           — apps/desktop/src/components/dashboard/DashboardMenu.tsx
 *   p4.3.0.8  #308 preview popup eye toggle      — apps/desktop/src/preview/PreviewRoot.tsx
 *
 * Native verification notes:
 *   - The dashboard mounts `FeatureReleaseDialog`, a modal tour that swallows
 *     every pointer event until dismissed. `before()` clicks through it
 *     (locale-proof: the last dialog action button always advances/dismisses).
 *   - Pointer actuation uses real W3C actions with an approach move. A held
 *     press release completes a click and navigates, so every test routes
 *     through `ensureOn()` to start from a known state.
 *   - The browser resource timeline is blind to `tauri://` subresources
 *     (WebKit omits non-HTTP schemes: `getEntriesByType("resource")` stays
 *     empty even for boot chunks), so #301 is asserted through the
 *     `maus:route-prefetch` event that `createRouteLoader` dispatches on the
 *     first successful module load.
 *   - #300 asserts `location.pathname` plus a route-exclusive body string:
 *     the home page shares the "No transcriptions yet." empty state with the
 *     history page, so text alone can never prove navigation.
 *   - #308 is verified at the webview level only: the preview popup is a
 *     separate webview entry and is not reachable from the main window.
 */

const INTENT_MS = 400;
const PAGE_LOAD = 20_000;

/**
 * Sidebar tiles are `li` rows (ListTile) carrying their label as text, driven
 * by onClick navigation (no href, no aria-label on the row itself).
 */
const TILE_XPATH: Record<string, string> = {
  "/dashboard": '//li[.//*[normalize-space(text())="Home"]]',
  "/dashboard/transcriptions": '//li[.//*[normalize-space(text())="History"]]',
  "/dashboard/dictionary": '//li[.//*[normalize-space(text())="Dictionary"]]',
  "/dashboard/settings": '//li[.//*[normalize-space(text())="Settings"]]',
};

async function appReady() {
  await browser.waitUntil(
    async () => {
      const state = await browser.execute(() => ({
        rootChildren: document.querySelector("#root")?.children.length ?? 0,
        bootText: document.body.innerText.includes("Starting mausVoice"),
      }));
      return state.rootChildren > 0 && !state.bootText;
    },
    { timeout: 20_000, timeoutMsg: "static: app boot did not finish" },
  );
}

/**
 * Route equality with one deliberate relaxation: the Settings index hands off
 * to its default sub-tab (/dashboard/settings -> .../settings/home), so any
 * settings sub-route satisfies a request for /dashboard/settings.
 */
function routeMatches(pathname: string, current: string): boolean {
  if (current === pathname) return true;
  return (
    pathname === "/dashboard/settings" &&
    current.startsWith("/dashboard/settings/")
  );
}

/**
 * The root index route always redirects (`/` -> `/dashboard` or `/welcome`),
 * and the react-aria notification layer mounts before the router settles, so
 * "root has children" does not mean the app is routed. Wait for the router to
 * leave `/` before reading state.
 */
async function settleRoute() {
  await browser.waitUntil(
    async () => (await browser.execute(() => window.location.pathname)) !== "/",
    { timeout: 15_000, timeoutMsg: "static: router never left /" },
  );
}

// Self-contained on purpose: `browser.execute` serializes the function
// source, so these must not reference module scope. One canonical lookup for
// the Settings row and the version caption, shared by every contract block.
function settingsRowSnapshot() {
  const rows = [...document.querySelectorAll("nav li")];
  const row = rows.find((li) =>
    [...li.querySelectorAll("span, p, div")].some(
      (n) =>
        n.children.length === 0 && (n.textContent ?? "").trim() === "Settings",
    ),
  );
  if (!row) return null;
  const ancestors: string[] = [];
  let node: Element | null = row;
  while (node) {
    const t = getComputedStyle(node).transform;
    if (t && t !== "none") ancestors.push(`${node.tagName}:${t}`);
    node = node.parentElement;
  }
  const r = row.getBoundingClientRect();
  return {
    transformed: ancestors,
    centerHitsRow: row.contains(
      document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
    ),
    rect: { x: r.x, y: r.y, width: r.width, height: r.height },
  };
}

function versionCaptionRect() {
  const captions = [...document.querySelectorAll("nav p, nav span")];
  const el = captions.find((node) =>
    /^v\d+\.\d+\.\d+/.test((node.textContent ?? "").trim()),
  );
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

function audioSliderSnapshot(title: string) {
  const slider = [
    ...document.querySelectorAll<HTMLInputElement>(
      '[role="dialog"] .MuiSlider-root input[type="range"]',
    ),
  ].find(
    (candidate) =>
      document
        .getElementById(candidate.getAttribute("aria-labelledby") ?? "")
        ?.textContent?.trim() === title,
  );
  const label = slider
    ? document.getElementById(slider.getAttribute("aria-labelledby") ?? "")
    : null;
  return slider
    ? {
        value: slider.value,
        valueText: slider.getAttribute("aria-valuetext"),
        readout: label?.nextElementSibling?.textContent?.trim() ?? null,
      }
    : null;
}

function focusReplacementSwitch() {
  const toggle = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input[role="switch"]',
  );
  toggle?.focus();
  return Boolean(toggle && document.activeElement === toggle);
}

function focusAudioSlider(title: string) {
  const slider = [
    ...document.querySelectorAll<HTMLInputElement>(
      '[role="dialog"] .MuiSlider-root input[type="range"]',
    ),
  ].find(
    (candidate) =>
      document
        .getElementById(candidate.getAttribute("aria-labelledby") ?? "")
        ?.textContent?.trim() === title,
  );
  slider?.focus();
  return Boolean(slider && document.activeElement === slider);
}

async function expectVersionBelowSettings() {
  const settings = await browser.execute(settingsRowSnapshot);
  const caption = await browser.execute(versionCaptionRect);
  if (!settings || !caption)
    throw new Error("Expected both the Settings row and the version caption");
  expect(caption.width).toBeGreaterThan(0);
  expect(caption.height).toBeGreaterThan(0);
  expect(caption.y).toBeGreaterThanOrEqual(
    settings.rect.y + settings.rect.height - 2,
  );
  expect(settings.centerHitsRow).toBe(true);
}

async function stateSnapshot(tag: string) {
  const state = await browser.execute(() => ({
    path: window.location.pathname,
    dialog: !!document.querySelector(".MuiDialog-container"),
    sidebar: !!document.querySelector('[aria-label="Settings"]'),
  }));
  return `${tag} path=${state.path} dialog=${state.dialog} sidebar=${state.sidebar}`;
}

/**
 * Locale-proof modal dismissal: the FeatureReleaseDialog tour's last action
 * button is always the advance ("Next") or confirm ("Got it!") CTA. No-ops
 * when the dialog is absent (already dismissed for this profile).
 */
async function dismissFeatureDialog() {
  for (let i = 0; i < 12; i++) {
    const clicked = await browser.execute(() => {
      const dlg = document.querySelector(".MuiDialog-container");
      if (!dlg) return false;
      const buttons = dlg.querySelectorAll("button");
      const target = buttons[buttons.length - 1];
      target?.click();
      return true;
    });
    if (!clicked) return;
    await browser.pause(150);
  }
  const left = await browser.execute(
    () => !!document.querySelector(".MuiDialog-container"),
  );
  if (left) {
    throw new Error("static: feature-release dialog did not dismiss");
  }
}

async function resolveTile(tile: TileLocator, name: string) {
  const el = await tile;
  try {
    await el.waitForExist({ timeout: 10_000, timeoutMsg: "no-tile" });
  } catch {
    throw new Error(
      `static: tile ${name} missing | ${await stateSnapshot(name)}`,
    );
  }
  return el;
}

/**
 * Deterministic route entry: reload the app root (the only entry the packaged
 * asset protocol reliably serves), dismiss the modal, then click the sidebar
 * tile for `tileName` when the router lands elsewhere. Keeps every test
 * independent of prior side effects (a held-press release completes a click
 * and navigates).
 */
async function ensureOn(pathname: string) {
  let current = await browser.execute(() => window.location.pathname);
  if (!routeMatches(pathname, current)) {
    await browser.url("tauri://localhost/");
    await appReady();
    await settleRoute();
    await dismissFeatureDialog();
    current = await browser.execute(() => window.location.pathname);
    if (!routeMatches(pathname, current)) {
      await realClick($(TILE_XPATH[pathname]), pathname);
      await browser.waitUntil(
        async () =>
          routeMatches(
            pathname,
            await browser.execute(() => window.location.pathname),
          ),
        {
          timeout: PAGE_LOAD,
          timeoutMsg: `static: tile for ${pathname} did not navigate`,
        },
      );
    }
    current = await browser.execute(() => window.location.pathname);
    if (!routeMatches(pathname, current)) {
      throw new Error(
        `static: navigate to ${pathname} failed | path=${current}`,
      );
    }
  }
  await dismissFeatureDialog();
}

/**
 * Preview runtime bootstraps the populated workspace unless the toolbar's
 * scenario is explicitly reset. Contracts that require zero saved rows must
 * establish that fixture instead of inheriting state from a previous run.
 */
async function resetPreviewScenario(scenario: "empty") {
  const toolbar = $("[data-preview-toolbar]");
  const toggle = toolbar.$("button[aria-expanded]");
  await toggle.waitForDisplayed({ timeout: 5_000 });
  const expanded = await toggle.getAttribute("aria-expanded");
  if (expanded !== "true") await toggle.click();

  await toolbar.$('[role="combobox"]').click();
  const option = $(`[role="option"][data-value="${scenario}"]`);
  await option.waitForDisplayed({ timeout: 5_000 });
  await option.click();
  await browser.waitUntil(
    async () =>
      await browser.execute((id: string) => {
        const toolbar = document.querySelector("[data-preview-toolbar]");
        const select = toolbar?.querySelector('[role="combobox"]');
        return (
          new URLSearchParams(location.search).get("scenario") === id &&
          select?.getAttribute("aria-expanded") === "false" &&
          !document.querySelector('[role="listbox"]')
        );
      }, scenario),
    {
      timeout: 5_000,
      timeoutMsg: `static: preview scenario did not settle to ${scenario}`,
    },
  );

  // Leave no preview-only floating card on top of the real route controls.
  const currentToggle = toolbar.$("button[aria-expanded]");
  if ((await currentToggle.getAttribute("aria-expanded")) === "true") {
    await currentToggle.click();
  }
  await browser.waitUntil(
    async () => (await currentToggle.getAttribute("aria-expanded")) === "false",
    {
      timeout: 5_000,
      timeoutMsg: "static: preview toolbar did not close after fixture reset",
    },
  );
}

async function realClick(tile: TileLocator, name: string) {
  const el = await resolveTile(tile, name);
  await browser
    .action("pointer")
    .move({ origin: el, x: 2, y: 2 })
    .down()
    .up()
    .perform();
}

async function realHover(tile: TileLocator, name: string, dwellMs: number) {
  const el = await resolveTile(tile, name);
  await browser.action("pointer").move({ origin: el, x: 2, y: 2 }).perform();
  await browser.pause(dwellMs);
}

async function seedUser(): Promise<boolean> {
  return browser.execute(
    async (payload: string) => {
      try {
        const raw = JSON.parse(payload) as {
          id: string;
          name: string;
          bio: string;
          onboarded: boolean;
        };
        await (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke(c: string, a: unknown): Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__.invoke("user_set_one", {
          user: {
            id: raw.id,
            name: raw.name,
            bio: raw.bio,
            onboarded: raw.onboarded,
          },
        });
        return true;
      } catch {
        return false;
      }
    },
    JSON.stringify({
      // The app's canonical identity: onboarding creates the profile with
      // `getMyEffectiveUserId` (LOCAL_USER_ID / PERSONAL_USER_ID), and
      // `getMyUser(state)` looks the row up by exactly that id. A foreign
      // UUID would be stored but never resolved as the current user.
      id: "local-user-id",
      name: "MausAgent",
      bio: "Verified native session",
      onboarded: true,
    }),
  );
}

describe("MausAgent native deliverable contract", () => {
  before(async () => {
    await browser.url("tauri://localhost/");
    await appReady();
    await settleRoute();

    // The user row is written through the tauri command layer and the boot
    // router reads it right after refresh. Retry the seed/reload pair to
    // absorb the startup race where the first read lands before the write is
    // visible, then require the authenticated dashboard.
    let href = "/";
    for (let attempt = 0; attempt < 3 && href !== "/dashboard"; attempt++) {
      const seeded = await seedUser();
      if (!seeded) {
        throw new Error("static: user_set_one seed upsert failed");
      }
      // Full re-entry, not `browser.refresh()`: the packaged asset protocol
      // only reliably serves the app root, and a WebDriver refresh does not
      // re-run the SPA boot the way a root navigation does (the retry loop
      // otherwise re-checks stale in-memory state and never retries at all).
      await browser.url("tauri://localhost/");
      await appReady();
      await settleRoute();
      await dismissFeatureDialog();
      href = await browser.execute(() => window.location.pathname);
    }

    const readBack = await browser.execute(async () => {
      try {
        const row = await (
          window as unknown as {
            __TAURI_INTERNALS__: {
              invoke(c: string, a: unknown): Promise<unknown>;
            };
          }
        ).__TAURI_INTERNALS__.invoke("user_get_one", {});
        return row ? JSON.stringify(row).slice(0, 400) : "null";
      } catch (error) {
        return `err:${error instanceof Error ? error.message : String(error)}`;
      }
    });
    if (href !== "/dashboard") {
      const diag = await browser.execute(() => ({
        path: window.location.pathname,
        text: document.body.innerText.slice(0, 160).replace(/\s+/g, " "),
        root: (document.querySelector("#root")?.innerHTML ?? "").slice(0, 160),
      }));
      throw new Error(
        `static: expected authenticated /dashboard, got ${String(href)} user_get_one=${readBack} text=${diag.text} root=${diag.root}`,
      );
    }
  });

  it("r7.3.0.2 #301 prefetches a sidebar route chunk on hover, exactly once", async () => {
    try {
      await ensureOn("/dashboard");
      const settingsTile = $(TILE_XPATH["/dashboard/settings"]);

      await browser.execute(() => {
        const log = [] as string[];
        (window as unknown as { __pfLog: string[] }).__pfLog = log;
        window.addEventListener("maus:route-prefetch", (event) => {
          log.push((event as CustomEvent<string>).detail);
        });
      });

      const countSettings = () =>
        browser.execute(
          () =>
            ((window as unknown as { __pfLog: string[] }).__pfLog ?? []).filter(
              (key) => key === "/dashboard/settings",
            ).length,
        );

      // Absent before any hover (the settings module is not part of boot).
      expect(await countSettings()).toBe(0);

      await realHover(settingsTile, "Settings", INTENT_MS);
      await browser.waitUntil(async () => (await countSettings()) >= 1, {
        timeout: 5_000,
        timeoutMsg:
          "static: hover did not prefetch the /dashboard/settings route module",
      });
      expect(await countSettings()).toBe(1);

      // Hovering again must not warm the module a second time.
      await realHover(settingsTile, "Settings", INTENT_MS);
      await browser.pause(300);
      expect(await countSettings()).toBe(1);
    } catch (error) {
      throw new Error(
        `static: ${error instanceof Error ? error.message : String(error)} | ${await stateSnapshot("#301")}`,
      );
    }
  });

  it("r7.3.0.2b #301 records before/after route-navigation latency", async () => {
    // The acceptance criteria ask for a measured before/after on a
    // representative route. Module imports are memoized per page load, so
    // "before" (click with no warmup) and "after" (hover-warm, then click) are
    // measured across two fresh app loads of the same route.
    try {
      const freshApp = async () => {
        await browser.url("tauri://localhost/");
        await appReady();
        await settleRoute();
        await dismissFeatureDialog();
      };
      const clickToSettled = async (pathname: string) => {
        await realClick($(TILE_XPATH[pathname]), pathname);
        const started = Date.now();
        await browser.waitUntil(
          async () =>
            (await browser.execute(() => window.location.pathname)) ===
            pathname,
          {
            timeout: PAGE_LOAD,
            timeoutMsg: `static: measurement navigation to ${pathname} failed`,
          },
        );
        await settleRoute();
        return Date.now() - started;
      };

      // Before: a plain click navigates and lazy-loads the module.
      await freshApp();
      const coldMs = await clickToSettled("/dashboard/transcriptions");

      // After: the hover warms the chunk first on this same page load; the
      // click then only routes.
      await freshApp();
      await browser.execute(() => {
        const log = [] as string[];
        (window as unknown as { __pfLog: string[] }).__pfLog = log;
        window.addEventListener("maus:route-prefetch", (event) => {
          log.push((event as CustomEvent<string>).detail);
        });
      });
      await realHover(
        $(TILE_XPATH["/dashboard/transcriptions"]),
        "History",
        INTENT_MS,
      );
      await browser.waitUntil(
        async () =>
          (await browser.execute(
            () =>
              (
                (window as unknown as { __pfLog: string[] }).__pfLog ?? []
              ).filter((key) => key === "/dashboard/transcriptions").length,
          )) >= 1,
        { timeout: 5_000, timeoutMsg: "static: hover did not warm History" },
      );
      const warmMs = await clickToSettled("/dashboard/transcriptions");

      // The numbers ride in the failure message; the passing path stays
      // quiet per the repository rule (no console.log on a happy path).
      if (warmMs > coldMs + 250) {
        throw new Error(
          `static: #301 warm navigation regressed: nav-before=${coldMs}ms nav-after=${warmMs}ms (History, click to settled)`,
        );
      }
    } catch (error) {
      throw new Error(
        `static: ${error instanceof Error ? error.message : String(error)} | ${await stateSnapshot("#301-nav")}`,
      );
    }
  });

  it("k5.9.9.1 #299 renders list rows with a stable, press-safe layout", async () => {
    let flipped = false;
    // Hoisted so the `finally` restore can read it even when an assertion
    // between the flip and the restore throws.
    let preFlipChecked = false;
    try {
      await ensureOn("/dashboard");
      const settingsTile = $(TILE_XPATH["/dashboard/settings"]);

      // Contract 1: the row renders no hidden interactive DOM (the removed
      // hover-layer IconButton used to sit display:none inside every row).
      const rowSnap = await browser.execute(settingsRowSnapshot);
      const hidden = rowSnap
        ? await browser.execute(
            (rowRect: { x: number; y: number; width: number }) => {
              const row = [...document.querySelectorAll("li")].find((li) => {
                const r = li.getBoundingClientRect();
                return (
                  Math.abs(r.x - rowRect.x) < 1 &&
                  Math.abs(r.y - rowRect.y) < 1 &&
                  Math.abs(r.width - rowRect.width) < 1
                );
              });
              if (!row) return -1;
              return [...row.querySelectorAll("button, a, input")].filter(
                (el) => getComputedStyle(el).display === "none",
              ).length;
            },
            rowSnap.rect,
          )
        : -1;
      expect(hidden).toBe(0);

      // Contract 2: a real held press leaves no transformed ancestor and the
      // row keeps its layout rect (the old intent styles scaled the row).
      const before = await browser.execute(settingsRowSnapshot);
      expect(before).not.toBeNull();
      expect(before!.transformed).toEqual([]);

      const tileEl = await resolveTile(settingsTile, "Settings");
      await browser
        .action("pointer")
        .move({ origin: tileEl, x: 2, y: 2 })
        .down()
        .perform();
      const during = await browser.execute(settingsRowSnapshot);
      await browser.releaseActions();
      expect(during!.transformed).toEqual([]);
      expect(during!.rect).toEqual(before!.rect);

      // Contract 3: keyboard activation on a real switch row toggles exactly
      // once per Space, leaves the row's rect stable, and transforms nothing.
      await ensureOn("/dashboard/settings");
      await browser.execute(() => {
        const links = [...document.querySelectorAll("a")];
        const target = links.find((a) =>
          (a.textContent ?? "").includes("Appearance"),
        );
        target?.click();
      });
      await browser.waitUntil(
        async () =>
          (await browser.execute(
            () => document.querySelectorAll('input[role="switch"]').length,
          )) > 0,
        {
          timeout: 5_000,
          timeoutMsg: "static: no switch rows on the appearance page",
        },
      );
      const toggleState = await browser.execute(() => {
        const input = document.querySelector<HTMLInputElement>(
          'input[role="switch"]',
        )!;
        input.focus();
        const w = window as unknown as { __k299?: Record<string, number> };
        w.__k299 = { keydown: 0, keyup: 0, click: 0, change: 0 };
        for (const type of ["keydown", "keyup", "click", "change"] as const) {
          input.addEventListener(
            type,
            () => {
              (w.__k299 as Record<string, number>)[type] += 1;
            },
            { capture: true },
          );
        }
        const row = input.closest("label")!;
        const r = row.getBoundingClientRect();
        return {
          checked: input.checked,
          rect: { x: r.x, y: r.y, width: r.width, height: r.height },
          active: document.activeElement === input,
        };
      });
      if (!toggleState.active) {
        throw new Error("static: switch input did not take focus");
      }
      await browser.keys("Space");
      // Settings writes are persistence-gated (state commits after the queued
      // save resolves), so await the flip instead of sampling synchronously.
      await browser.waitUntil(
        async () =>
          (await browser.execute(
            () =>
              document.querySelector<HTMLInputElement>('input[role="switch"]')!
                .checked,
          )) !== toggleState.checked,
        {
          timeout: 3_000,
          timeoutMsg: "static: Space did not flip the switch row",
        },
      );
      flipped = true;
      preFlipChecked = toggleState.checked;
      const afterSpace = await browser.execute(() => {
        const input = document.querySelector<HTMLInputElement>(
          'input[role="switch"]',
        )!;
        const row = input.closest("label")!;
        const r = row.getBoundingClientRect();
        const transformedAncestors: string[] = [];
        let node: Element | null = row;
        while (node) {
          const t = getComputedStyle(node).transform;
          if (t && t !== "none") {
            transformedAncestors.push(
              `${node.tagName}.${node.className || "-"}:${t}`,
            );
          }
          node = node.parentElement;
        }
        return {
          checked: input.checked,
          rect: { x: r.x, y: r.y, width: r.width, height: r.height },
          transformedAncestors,
          counts: (window as unknown as { __k299?: Record<string, number> })
            .__k299,
        };
      });
      // Exactly once per Space: one keydown, one synthesized click, one
      // change event, and the checked state flipped once. A double-toggle
      // would surface as change: 2 (or a stuck checked state).
      expect(afterSpace.checked).toBe(!toggleState.checked);
      expect(afterSpace.counts).toEqual({
        keydown: 1,
        keyup: 1,
        click: 1,
        change: 1,
      });
      // The row kept its size and gained no transform. Viewport y is excluded on
      // purpose: this page settles asynchronous rows above the switch (the pill
      // loading indicator among them) while the save resolves, so content above
      // the row changes height and the row's viewport position moves with it. A
      // press scale or press shift is asserted in contract 2, where nothing else
      // on the page changes, and it shows up here as a width or height change.
      const snap = (r: { width: number; height: number }) =>
        [r.width, r.height].map((v) => Math.round(v * 10) / 10);
      expect(snap(afterSpace.rect)).toEqual(snap(toggleState.rect));
      expect(afterSpace.transformedAncestors).toEqual([]);
    } catch (error) {
      throw new Error(
        `static: ${error instanceof Error ? error.message : String(error)} | ${await stateSnapshot("#299")}`,
      );
    } finally {
      // Restore the setting so the profile is left as found — including when
      // an assertion after the flip fails. Skipping this on failure would
      // leak the flipped appearance setting into later runs.
      if (flipped) {
        await browser.keys("Space");
        await browser.waitUntil(
          async () =>
            (await browser.execute(
              () =>
                document.querySelector<HTMLInputElement>(
                  'input[role="switch"]',
                )!.checked,
            )) === preFlipChecked,
          {
            timeout: 3_000,
            timeoutMsg:
              "static: restore Space did not flip the switch row back",
          },
        );
      }
    }
  });

  it("m3.0.0.1 #300 routes the History tile to the history page with its empty state", async () => {
    try {
      await ensureOn("/dashboard");
      await resetPreviewScenario("empty");
      const historyTile = $(TILE_XPATH["/dashboard/transcriptions"]);
      await realClick(historyTile, "History");

      await browser.waitUntil(
        async () => {
          const href = await browser.execute(() => window.location.pathname);
          return href === "/dashboard/transcriptions";
        },
        {
          timeout: PAGE_LOAD,
          timeoutMsg:
            "static: History tile did not navigate to /dashboard/transcriptions",
        },
      );

      // Route-exclusive body text: the home page shares the
      // "No transcriptions yet." string, so assert the pathname plus the
      // history page's own supporting copy.
      await browser.waitUntil(
        async () =>
          await browser.execute(() =>
            document.body.innerText.includes(
              "Dictate something, or import an audio file to get started.",
            ),
          ),
        {
          timeout: PAGE_LOAD,
          timeoutMsg: "static: history page empty state did not render",
        },
      );

      const state = await browser.execute(() => ({
        href: window.location.pathname,
        empty: document.body.innerText.includes("No transcriptions yet."),
        count: document.querySelectorAll("audio").length,
      }));
      expect(state.href).toBe("/dashboard/transcriptions");
      expect(state.empty).toBe(true);
      expect(state.count).toBe(0);
    } catch (error) {
      throw new Error(
        `static: ${error instanceof Error ? error.message : String(error)} | ${await stateSnapshot("#300")}`,
      );
    }
  });

  it("v2.0.7.0 #307 keeps the sidebar version tag clear of the Settings tile", async () => {
    await ensureOn("/dashboard");
    const previous = await browser.getWindowSize();
    try {
      for (const [width, height] of [
        [1280, 800],
        [900, 720],
      ]) {
        await browser.setWindowSize(width, height);
        // The driver resizes the outer window. Do not measure the same webview
        // twice if the resize is ignored or its layout has not caught up.
        await browser.waitUntil(
          async () =>
            (await browser.execute(() => window.innerWidth <= 900)) ===
            (width === 900),
          {
            timeout: 5_000,
            timeoutMsg: `Viewport did not resize for ${width}`,
          },
        );
        await expectVersionBelowSettings();
      }
    } finally {
      await browser.setWindowSize(previous.width, previous.height);
    }
  });

  it("#437 opens the History Options menu, navigates it, and restores focus in native WebKit", async () => {
    await browser.url(
      "tauri://localhost/?scenario=populated&previewPopup=hidden",
    );
    await appReady();
    await settleRoute();
    await dismissFeatureDialog();
    await realClick($(TILE_XPATH["/dashboard/transcriptions"]), "History");
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => window.location.pathname)) ===
        "/dashboard/transcriptions",
      {
        timeout: PAGE_LOAD,
        timeoutMsg: "static: History did not open with populated fixture",
      },
    );

    const trigger = $('button[aria-label="Options"]');
    await trigger.waitForDisplayed({ timeout: PAGE_LOAD });
    await realClick(trigger, "History Options");
    await browser.waitUntil(
      async () => (await trigger.getAttribute("aria-expanded")) === "true",
      {
        timeout: 5_000,
        timeoutMsg: "static: History Options menu did not open",
      },
    );
    const menu = $('[role="menu"]');
    await menu.waitForDisplayed({ timeout: 5_000 });
    const menuName = await browser.execute(() => {
      const menu = document.querySelector('[role="menu"]');
      const labelledBy = menu?.getAttribute("aria-labelledby");
      const label = labelledBy ? document.getElementById(labelledBy) : null;
      return {
        labelledBy,
        label: label?.getAttribute("aria-label") ?? label?.textContent?.trim(),
      };
    });
    expect(menuName.labelledBy).toBeTruthy();
    expect(menuName.label).toBe("Options");
    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => document.activeElement?.getAttribute("role") === "menuitem",
        ),
      {
        timeout: 5_000,
        timeoutMsg: "static: initial menu focus did not enter an action",
      },
    );
    expect(
      await browser.execute(() => document.activeElement?.textContent?.trim()),
    ).toContain("Export");

    await browser.keys("\uE010"); // W3C WebDriver End
    expect(
      await browser.execute(() => document.activeElement?.textContent?.trim()),
    ).toContain("Delete");
    await browser.keys("\uE00C"); // W3C WebDriver Escape
    await browser.waitUntil(
      async () =>
        (await trigger.getAttribute("aria-expanded")) === "false" &&
        !(await browser.execute(() => document.querySelector('[role="menu"]'))),
      {
        timeout: 5_000,
        timeoutMsg: "static: History Options menu did not close on Escape",
      },
    );
    expect(
      await browser.execute(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe("Options");

    await browser.keys("\uE00D"); // W3C WebDriver Space activates the focused button
    await browser.waitUntil(
      async () => (await trigger.getAttribute("aria-expanded")) === "true",
      {
        timeout: 5_000,
        timeoutMsg: "static: Space did not open History Options",
      },
    );
    await browser.waitUntil(
      async () =>
        await browser.execute(
          () => document.activeElement?.getAttribute("role") === "menuitem",
        ),
      {
        timeout: 5_000,
        timeoutMsg: "static: keyboard-opened menu did not receive focus",
      },
    );
    await browser.keys("\uE00C"); // W3C WebDriver Escape
    await browser.waitUntil(
      async () =>
        (await trigger.getAttribute("aria-expanded")) === "false" &&
        !(await browser.execute(() => document.querySelector('[role="menu"]'))),
      {
        timeout: 5_000,
        timeoutMsg: "static: keyboard-opened History menu did not close",
      },
    );
    expect(
      await browser.execute(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe("Options");
  });

  it("#437 names the History row context menu and restores focus in native WebKit", async () => {
    await browser.url(
      "tauri://localhost/?scenario=populated&previewPopup=hidden",
    );
    await appReady();
    await settleRoute();
    await dismissFeatureDialog();
    await realClick($(TILE_XPATH["/dashboard/transcriptions"]), "History");
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => window.location.pathname)) ===
        "/dashboard/transcriptions",
      {
        timeout: PAGE_LOAD,
        timeoutMsg: "static: History did not open with populated fixture",
      },
    );

    const row = $("[data-transcription-row]");
    await row.waitForDisplayed({ timeout: PAGE_LOAD });
    const options = row.$('button[aria-label="Options"]');
    await options.waitForDisplayed({ timeout: PAGE_LOAD });
    await browser.execute(() => {
      document
        .querySelector<HTMLButtonElement>(
          '[data-transcription-row] button[aria-label="Options"]',
        )
        ?.focus();
    });

    await row.click({ button: "right" });
    const menu = $('[role="menu"]');
    await menu.waitForDisplayed({ timeout: 5_000 });
    expect(await menu.getAttribute("aria-label")).toBe("Context menu");
    expect(await menu.getComputedRole()).toBe("menu");
    expect(await menu.getComputedLabel()).toBe("Context menu");
    expect(
      await browser.execute(() => document.activeElement?.getAttribute("role")),
    ).toBe("menu");
    const geometry = await browser.execute(() => {
      const rect = document
        .querySelector<HTMLElement>('[role="menu"]')!
        .getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
    expect(geometry.width).toBeGreaterThan(0);
    expect(geometry.height).toBeGreaterThan(0);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight);

    await browser.keys("\uE010"); // W3C WebDriver End
    expect(
      await browser.execute(() => {
        const menu = document.querySelector<HTMLElement>('[role="menu"]');
        const activeId = menu?.getAttribute("aria-activedescendant");
        return activeId
          ? document.getElementById(activeId)?.textContent?.trim()
          : null;
      }),
    ).toContain("Delete");

    await browser.keys("\uE00C"); // W3C WebDriver Escape
    await browser.waitUntil(
      async () =>
        !(await browser.execute(() => document.querySelector('[role="menu"]'))),
      {
        timeout: 5_000,
        timeoutMsg: "static: History row context menu did not close on Escape",
      },
    );
    expect(
      await browser.execute(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe("Options");
  });

  it("#437 keeps the History copy action named while its hover tooltip is open in native WebKit", async () => {
    await browser.url(
      "tauri://localhost/?scenario=populated&previewPopup=hidden",
    );
    await appReady();
    await settleRoute();
    await dismissFeatureDialog();
    await realClick($(TILE_XPATH["/dashboard/transcriptions"]), "History");
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => window.location.pathname)) ===
        "/dashboard/transcriptions",
      {
        timeout: PAGE_LOAD,
        timeoutMsg: "static: History did not open for tooltip contract",
      },
    );

    const copyAction = $(
      '[data-transcription-row] button[aria-label="Copy text"]',
    );
    await copyAction.waitForDisplayed({ timeout: PAGE_LOAD });
    await copyAction.moveTo();
    const tooltip = $('[role="tooltip"]');
    await tooltip.waitForDisplayed({ timeout: 5_000 });
    expect(await tooltip.getText()).toBe("Copy text");
    expect(await tooltip.getComputedRole()).toBe("tooltip");
    expect(await copyAction.getComputedRole()).toBe("button");
    expect(await copyAction.getComputedLabel()).toBe("Copy text");

    // WCAG hoverability: the tooltip remains visible while the pointer crosses
    // from its trigger onto the popup itself.
    await tooltip.moveTo();
    await browser.waitUntil(async () => await tooltip.isDisplayed(), {
      timeout: 2_000,
      timeoutMsg: "static: History tooltip closed while pointer entered it",
    });
    await browser.keys("\uE00C"); // W3C WebDriver Escape
    await browser.waitUntil(
      async () =>
        await browser.execute(() => {
          const tooltip =
            document.querySelector<HTMLElement>('[role="tooltip"]');
          return !tooltip || Number(getComputedStyle(tooltip).opacity) === 0;
        }),
      {
        timeout: 5_000,
        timeoutMsg: "static: Escape did not dismiss the History tooltip",
      },
    );
    expect(await copyAction.getComputedLabel()).toBe("Copy text");
  });

  it("#437 exposes Getting started guidance as a description in native WebKit", async () => {
    await browser.url(
      "tauri://localhost/?scenario=populated&previewPopup=hidden",
    );
    await appReady();
    await settleRoute();
    await dismissFeatureDialog();

    const info = $(
      'button[aria-label="More information about Select a different writing style"]',
    );
    await info.waitForDisplayed({ timeout: PAGE_LOAD });
    await info.moveTo();
    const tooltip = $('[role="tooltip"]');
    await tooltip.waitForDisplayed({ timeout: 5_000 });
    expect(await info.getComputedRole()).toBe("button");
    expect(await info.getComputedLabel()).toBe(
      "More information about Select a different writing style",
    );
    expect(await tooltip.getComputedRole()).toBe("tooltip");
    expect(await tooltip.getText()).toBe(
      "Go to the Styles page and choose a writing style to change how your dictation sounds.",
    );
    const relation = await browser.execute(() => {
      const button = document.querySelector<HTMLButtonElement>(
        'button[aria-label="More information about Select a different writing style"]',
      );
      const describedBy = button?.getAttribute("aria-describedby");
      const tooltip = describedBy ? document.getElementById(describedBy) : null;
      return {
        buttonName: button?.getAttribute("aria-label"),
        describedBy,
        tooltipId: tooltip?.id,
        tooltipText: tooltip?.textContent?.trim(),
      };
    });
    expect(relation.buttonName).toBe(
      "More information about Select a different writing style",
    );
    expect(relation.describedBy).toBeTruthy();
    expect(relation.tooltipId).toBe(relation.describedBy);
    expect(relation.tooltipText).toContain(
      "Go to the Styles page and choose a writing style",
    );

    await tooltip.moveTo();
    await browser.keys("\uE00C"); // W3C WebDriver Escape
    await browser.waitUntil(
      async () =>
        await browser.execute(() => {
          const tooltip =
            document.querySelector<HTMLElement>('[role="tooltip"]');
          return !tooltip || Number(getComputedStyle(tooltip).opacity) === 0;
        }),
      {
        timeout: 5_000,
        timeoutMsg: "static: Escape did not dismiss Getting started help",
      },
    );

    // Reach the adjacent info button by actual WebDriver Tab input so WebKit
    // enters its keyboard-focus-visible modality, not programmatic focus alone.
    await browser.execute(() => {
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="More information about Use mausVoice in 3 different apps"]',
        )
        ?.focus();
    });
    await browser.keys("\uE004"); // W3C WebDriver Tab
    await browser.waitUntil(
      async () =>
        await browser.execute(
          () =>
            document.activeElement?.getAttribute("aria-label") ===
            "More information about Select a different writing style",
        ),
      {
        timeout: 2_000,
        timeoutMsg: "static: Tab did not focus the style-guidance button",
      },
    );
    await tooltip.waitForDisplayed({ timeout: 5_000 });
    expect(await info.getComputedLabel()).toBe(
      "More information about Select a different writing style",
    );
    expect(
      await browser.execute(() =>
        document
          .querySelector<HTMLButtonElement>(
            'button[aria-label="More information about Select a different writing style"]',
          )
          ?.getAttribute("aria-describedby"),
      ),
    ).toBeTruthy();
    await browser.keys("\uE00C"); // W3C WebDriver Escape from keyboard focus
    await browser.waitUntil(
      async () =>
        await browser.execute(() => {
          const tooltip =
            document.querySelector<HTMLElement>('[role="tooltip"]');
          return !tooltip || Number(getComputedStyle(tooltip).opacity) === 0;
        }),
      {
        timeout: 5_000,
        timeoutMsg: "static: Escape did not dismiss keyboard-focused help",
      },
    );
  });

  it("#437 exposes the live home speed metric help as a description in native WebKit", async () => {
    await browser.url(
      "tauri://localhost/?scenario=populated&previewPopup=hidden",
    );
    await appReady();
    await settleRoute();
    await dismissFeatureDialog();

    const speed = $('[data-home-grid-area="speed"] > div[tabindex="0"]');
    await speed.waitForDisplayed({ timeout: PAGE_LOAD });
    await speed.click();
    expect(
      await browser.execute(() =>
        document.activeElement?.matches(
          '[data-home-grid-area="speed"] > div[tabindex="0"]',
        ),
      ),
    ).toBe(true);
    const tooltip = $('[role="tooltip"]');
    await tooltip.waitForDisplayed({ timeout: 5_000 });
    expect(await tooltip.getComputedRole()).toBe("tooltip");
    const help = await tooltip.getText();
    expect(help).toMatch(
      /^(Average words per minute across your last \d+ dictations?\. Compared against a median typing speed of 40 WPM\.|Dictation speed needs text and a valid recording duration\.)$/,
    );
    const relation = await browser.execute(() => {
      const trigger = document.querySelector<HTMLElement>(
        '[data-home-grid-area="speed"] > div[tabindex="0"]',
      );
      const describedBy = trigger?.getAttribute("aria-describedby");
      const tooltip = describedBy ? document.getElementById(describedBy) : null;
      return {
        describedBy,
        tooltipId: tooltip?.id,
        tooltipText: tooltip?.textContent?.trim(),
      };
    });
    expect(relation.describedBy).toBeTruthy();
    expect(relation.tooltipId).toBe(relation.describedBy);
    expect(relation.tooltipText).toBe(help);

    await tooltip.moveTo();
    await browser.keys("\uE00C"); // W3C WebDriver Escape
    await browser.waitUntil(
      async () =>
        await browser.execute(() => {
          const tooltip =
            document.querySelector<HTMLElement>('[role="tooltip"]');
          return !tooltip || Number(getComputedStyle(tooltip).opacity) === 0;
        }),
      {
        timeout: 5_000,
        timeoutMsg: "static: Escape did not dismiss home speed help",
      },
    );
  });

  it("#437 opens the Audio overlay and commits keyboard values in native WebKit", async () => {
    await ensureOn("/dashboard/settings");
    const dictationPage = $('a[href="/dashboard/settings/dictation"]');
    await dictationPage.waitForDisplayed({ timeout: PAGE_LOAD });
    await dictationPage.click();
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => window.location.pathname)) ===
        "/dashboard/settings/dictation",
      {
        timeout: PAGE_LOAD,
        timeoutMsg: "static: Dictation settings route did not open",
      },
    );

    const audioOpener = $('[data-setting-key="audio"]');
    await audioOpener.waitForDisplayed({ timeout: PAGE_LOAD });
    await realClick(audioOpener, "Audio settings");
    const dialog = $('[role="dialog"]');
    await dialog.waitForDisplayed({ timeout: PAGE_LOAD });
    expect(await dialog.getComputedRole()).toBe("dialog");
    expect(await dialog.getComputedLabel()).toBe("Audio");

    const pillSlider = async () =>
      browser.execute(audioSliderSnapshot, "Pill click volume");
    const dimSlider = async () =>
      browser.execute(audioSliderSnapshot, "Dim audio while dictating");
    const pillInitial = await pillSlider();
    const dimInitial = await dimSlider();
    expect(pillInitial?.value).toBe("0.35");
    expect(dimInitial?.value).toBe("1");

    expect(await browser.execute(focusAudioSlider, "Pill click volume")).toBe(
      true,
    );
    await browser.keys("\uE014"); // W3C WebDriver ArrowRight
    await browser.waitUntil(
      async () => {
        const snapshot = await pillSlider();
        return (
          snapshot?.value === "0.4" &&
          snapshot.valueText === "40%" &&
          snapshot.readout === "40%"
        );
      },
      {
        timeout: 5_000,
        timeoutMsg:
          "static: Audio keyboard commit/readout did not settle at 40%",
      },
    );

    expect(
      await browser.execute(focusAudioSlider, "Dim audio while dictating"),
    ).toBe(true);
    await browser.keys("\uE012"); // W3C WebDriver ArrowLeft
    await browser.waitUntil(
      async () => {
        const snapshot = await dimSlider();
        return (
          snapshot?.value === "0.95" &&
          snapshot.valueText === "95%" &&
          snapshot.readout === "95%"
        );
      },
      {
        timeout: 5_000,
        timeoutMsg:
          "static: Audio keyboard commit/readout did not settle at 95%",
      },
    );

    await browser.keys("\uE00C"); // W3C WebDriver Escape
    await browser.waitUntil(
      async () =>
        !(await browser.execute(() =>
          document.querySelector('[role="dialog"]'),
        )),
      {
        timeout: 5_000,
        timeoutMsg: "static: Audio dialog did not close on Escape",
      },
    );
    expect(
      await browser.execute(() =>
        document.activeElement?.getAttribute("data-setting-key"),
      ),
    ).toBe("audio");
  });

  it("#437 exercises Add term replacement and discard focus in native WebKit", async () => {
    await ensureOn("/dashboard/dictionary");
    const addTrigger = $("button[data-dictionary-add]");
    await addTrigger.waitForDisplayed({ timeout: PAGE_LOAD });
    await realClick(addTrigger, "Add dictionary term");
    const dialog = $('[role="dialog"]');
    await dialog.waitForDisplayed({ timeout: PAGE_LOAD });

    const openingFocus = await browser.execute(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return Boolean(dialog?.contains(document.activeElement));
    });
    expect(openingFocus).toBe(true);

    expect(await browser.execute(focusReplacementSwitch)).toBe(true);
    await browser.keys("\uE00D"); // W3C WebDriver Space
    const original = $(
      '//div[@role="dialog"]//label[normalize-space(.)="Original term"]/following::input[1]',
    );
    const replacement = $(
      '//div[@role="dialog"]//label[normalize-space(.)="Replacement term"]/following::input[1]',
    );
    await original.waitForDisplayed({ timeout: 5_000 });
    await replacement.waitForDisplayed({ timeout: 5_000 });
    await original.setValue("maus voice");
    await replacement.setValue("mausvoice");
    expect(await original.getValue()).toBe("maus voice");
    expect(await replacement.getValue()).toBe("mausvoice");

    const addButton = $(
      '//div[@role="dialog"]//button[normalize-space(.)="Add"]',
    );
    const cancelButton = $(
      '//div[@role="dialog"]//button[normalize-space(.)="Cancel"]',
    );
    await addButton.waitForEnabled({ timeout: 5_000 });
    await cancelButton.click();
    const confirmation = $(
      '//div[@role="dialog"][.//*[normalize-space(.)="Discard changes?"]]',
    );
    await confirmation.waitForDisplayed({ timeout: 5_000 });
    await browser.keys("\uE00C"); // W3C WebDriver Escape cancels discard
    await confirmation.waitForDisplayed({ reverse: true, timeout: 5_000 });
    await browser.waitUntil(
      async () =>
        await browser.execute(() =>
          [
            ...document.querySelectorAll<HTMLButtonElement>(
              '[role="dialog"] button',
            ),
          ].some(
            (button) =>
              button.textContent?.trim() === "Cancel" &&
              button === document.activeElement,
          ),
        ),
      {
        timeout: 5_000,
        timeoutMsg:
          "static: canceling discard did not return focus to the Add term dialog",
      },
    );
    expect(await dialog.isDisplayed()).toBe(true);
    expect(await original.getValue()).toBe("maus voice");
    expect(await replacement.getValue()).toBe("mausvoice");

    await browser.keys("\uE00C"); // The retained draft prompts again.
    await confirmation.waitForDisplayed({ timeout: 5_000 });
    await $(
      '//div[@role="dialog"][.//*[normalize-space(.)="Discard changes?"]]//button[normalize-space(.)="Discard"]',
    ).click();
    await dialog.waitForDisplayed({ reverse: true, timeout: 5_000 });
    expect(
      await browser.execute(() =>
        document.activeElement?.matches("button[data-dictionary-add]"),
      ),
    ).toBe(true);
  });
});
