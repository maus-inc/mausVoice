import { browser, expect } from "@wdio/globals";
import { execFileSync } from "node:child_process";

/**
 * Native window chrome contract (webdriver).
 *
 * One window must carry exactly one set of window controls. Which set that is
 * depends on the platform, and the app decides it in `titleBarChrome`:
 *
 *   windows  three caption cells drawn by the renderer over an undecorated
 *            window, plus the transparent child that answers `HTMAXBUTTON`
 *   macos    no caption cells, traffic lights drawn by AppKit over an
 *            undecorated-content window, with the bar reserving their inset
 *   linux    no caption cells and no drag region, because the desktop
 *            environment owns the whole frame
 *
 * The assertions below read the real window: the rendered bar for the branch
 * the platform takes, and on Linux the X11 property the toolkit sets when a
 * window asks for no decorations. A renderer-only test cannot tell a doubled
 * frame from a correct one, which is why this runs against the built app.
 *
 * Run one spec per invocation: `tauri-driver` serves a single session at a
 * time (see `G39` in `engineering/sandbox-coverage-gaps.md`).
 */

const CAPTION_LABELS = ["Minimize", "Maximize", "Restore", "Close"];
const BAR_LOAD = 20_000;

type BarReport = {
  captions: number;
  dragRegions: number;
  leftPadding: number;
  rightPadding: number;
  trafficLightSpacer: number;
};

const readBar = (): Promise<BarReport> =>
  browser.execute((labels) => {
    const bar = document.querySelector("[data-focused]");
    if (!(bar instanceof HTMLElement)) {
      return {
        captions: -1,
        dragRegions: -1,
        leftPadding: -1,
        rightPadding: -1,
        trafficLightSpacer: -1,
      };
    }
    const captions = [...bar.querySelectorAll("button")].filter((cell) =>
      labels.includes(cell.getAttribute("aria-label") ?? ""),
    ).length;
    const style = getComputedStyle(bar);
    // The traffic-light spacer is the only `aria-hidden` box in the bar, and
    // its width is the inset `titleBarGeometry` mirrors from AppKit.
    const spacer = [...bar.querySelectorAll('[aria-hidden="true"]')].find(
      (node) =>
        node instanceof HTMLElement &&
        Number.parseFloat(getComputedStyle(node).width) > 40,
    );
    return {
      captions,
      dragRegions: bar.querySelectorAll("[data-tauri-drag-region]").length,
      leftPadding: Number.parseFloat(style.paddingLeft) || 0,
      rightPadding: Number.parseFloat(style.paddingRight) || 0,
      trafficLightSpacer: spacer
        ? Number.parseFloat(getComputedStyle(spacer).width)
        : 0,
    };
  }, CAPTION_LABELS);

/**
 * `_MOTIF_WM_HINTS` is the property GTK sets on a window that asked for no
 * decorations. Its absence on a Linux toplevel means the window manager is
 * expected to draw the frame.
 */
const motifHints = (): string | null => {
  let tree: string;
  try {
    tree = execFileSync("xwininfo", ["-root", "-tree"], {
      encoding: "utf8",
      timeout: 10_000,
    });
  } catch {
    return null;
  }
  const line = tree
    .split("\n")
    .find((row) => /mausvoice/i.test(row) && !/has no name/i.test(row));
  const id = line?.match(/(0x[0-9a-f]+)/i)?.[1];
  if (!id) return null;
  try {
    return execFileSync("xprop", ["-id", id, "_MOTIF_WM_HINTS"], {
      encoding: "utf8",
      timeout: 10_000,
    });
  } catch {
    return null;
  }
};

/** `MWM_HINTS_DECORATIONS` in the flags field of `_MOTIF_WM_HINTS`. */
const MOTIF_DECORATIONS_FLAG = 0x2;

/**
 * Whether the window asked the window manager to draw no frame.
 *
 * `xprop` prints five unsigned fields in the order flags, functions,
 * decorations, input mode, status, so the frame request is the decorations bit
 * in the flags field plus a decorations field. `MWM_DECOR_ALL` is itself a bit
 * and each remaining bit enables one decoration, so only a zero decorations
 * field asks for no frame at all. A property that is missing, or shorter than
 * those two fields, requests nothing.
 */
const motifClearsDecorations = (hints: string): boolean => {
  const listed = hints.match(/=([\s\S]*)$/)?.[1];
  if (!listed) return false;
  const fields = listed
    .split(",")
    .map((field) => Number.parseInt(field.trim(), 16))
    .filter((field) => Number.isFinite(field));
  if (fields.length < 3) return false;
  const [flags, , decorations] = fields;
  if ((flags & MOTIF_DECORATIONS_FLAG) === 0) return false;
  // Motif reads the field two ways and both agree on zero. With
  // `MWM_DECOR_ALL` set every decoration is on and the rest of the field is
  // ignored, so a nonzero field with that bit never asks for no frame. Without
  // it each set bit enables one decoration, so a field of zero leaves nothing.
  // Mutter checks `decorations == 0` and Openbox only reaches its undecorated
  // branch with `MWM_DECOR_ALL` clear and no handle or title bit.
  return decorations === 0;
};

/**
 * The dialog tests need the profile trigger, which only renders for a profile
 * that has finished onboarding. The Windows job seeds one, so a missing
 * trigger there means the seed or the app is wrong, not that the test should
 * step aside. A local run against a fresh install opts out with
 * `WDIO_ALLOW_UNONBOARDED=1`.
 */
const profileTrigger = async (context: Mocha.Context) => {
  const trigger = await browser.$("button*=Edit profile");
  if (await trigger.isExisting()) return trigger;
  // The skip is the documented local opt-out and the only path that takes it,
  // so the audit's added-skip rule is answered here rather than by dropping it.
  // fallow-ignore-next-line weakened-tests
  if (process.env.WDIO_ALLOW_UNONBOARDED === "1") context.skip();
  throw new Error(
    "the Edit profile trigger is absent, so this profile has not finished onboarding. " +
      "The Windows job seeds one with apps/desktop/webdriver/seed-profile.mjs. " +
      "Set WDIO_ALLOW_UNONBOARDED=1 to skip on a fresh local install.",
  );
};

/**
 * Walks an already-open modal to its last page and dismisses it.
 *
 * A fresh profile opens a feature tour on first launch. That modal has no
 * backdrop close and its backdrop swallows the trigger click the dialog tests
 * need, so a run starting there would fail for the wrong reason. The text goes
 * to the log, because an unexpected modal is worth naming rather than stepping
 * around silently.
 */
const isDialogOpen = (): Promise<boolean> =>
  browser.execute(() => document.querySelector('[role="dialog"]') !== null);

const dialogText = (): Promise<string | null> =>
  browser.execute(
    () =>
      document.querySelector('[role="dialog"]')?.textContent?.slice(0, 120) ??
      null,
  );

const waitForNoDialog = (timeoutMsg: string): Promise<unknown> =>
  browser.waitUntil(async () => !(await isDialogOpen()), {
    timeout: 5_000,
    timeoutMsg,
  });

/** Walks the tour to its last page. A dialog with no tour control is left to
 * the caller, which dismisses it the way the product does. */
const advanceTour = async (
  dialog: ReturnType<typeof browser.$>,
): Promise<void> => {
  for (let page = 0; page < 6; page += 1) {
    const done = await dialog.$("button*=Got it");
    if (await done.isExisting()) {
      await done.click();
      return;
    }
    const next = await dialog.$("button*=Next");
    if (!(await next.isExisting())) return;
    await next.click();
    await browser.pause(300);
  }
};

const dismissOpenDialog = async (): Promise<void> => {
  const text = await dialogText();
  if (text === null) return;
  console.log(
    `dismissing a dialog that was already open: ${JSON.stringify(text)}`,
  );
  await advanceTour(await browser.$('[role="dialog"]'));
  // A dialog with neither tour control is one this suite opened, and Escape is
  // its dismissal path. Pressing it after the tour is gone costs nothing.
  await browser.keys(["Escape"]);
  await waitForNoDialog("the dialog that was already open did not close");
};

/**
 * Opens the profile dialog from the bar unless one is already up. The dialog
 * is the surface every test below measures against, so the trigger, the wait
 * and its timeout live here rather than in each test.
 */
const openProfileDialog = async (context: Mocha.Context): Promise<void> => {
  if (await isDialogOpen()) return;
  const trigger = await profileTrigger(context);
  await trigger.click();
  await browser.waitUntil(isDialogOpen, {
    timeout: BAR_LOAD,
    timeoutMsg: "the profile dialog did not open",
  });
};

/**
 * Presses a caption cell through a pointer action at its own centre. The cell
 * is drawn by the renderer over an undecorated window, so a DOM click would
 * pass even if the native hit test no longer reached it.
 */
const clickCaptionCell = async (label: string): Promise<void> => {
  const cell = await browser.$(`button[aria-label="${label}"]`);
  await cell.waitForDisplayed({ timeout: BAR_LOAD });
  const { x, y } = await cell.getLocation();
  const { width, height } = await cell.getSize();
  await browser
    .action("pointer")
    .move({
      x: Math.round(x + width / 2),
      y: Math.round(y + height / 2),
    })
    .down()
    .up()
    .perform();
};

type DialogGeometry = {
  barHeight: number;
  rootPointerEvents: string | null;
  paperPointerEvents: string | null;
  backdropTop: number | null;
  probes: boolean[];
};

/** Reads the bar, the dimming and the modal surface out of the live window. */
const readDialogGeometry = (): Promise<DialogGeometry | null> =>
  browser.execute(() => {
    const bar = document.querySelector("[data-focused]");
    if (!(bar instanceof HTMLElement)) return null;
    const barRect = bar.getBoundingClientRect();
    const probeY = Math.round(barRect.top + barRect.height / 2);
    const probes = [0.1, 0.3, 0.5, 0.7, 0.9].map((fraction) => {
      const hit = document.elementFromPoint(
        Math.round(barRect.left + barRect.width * fraction),
        probeY,
      );
      return hit !== null && bar.contains(hit);
    });
    const pointerEvents = (selector: string): string | null => {
      const node = document.querySelector(selector);
      return node === null ? null : getComputedStyle(node).pointerEvents;
    };
    const top = (selector: string): number | null => {
      const node = document.querySelector(selector);
      return node === null
        ? null
        : Math.round(node.getBoundingClientRect().top);
    };
    return {
      barHeight: Math.round(barRect.height),
      rootPointerEvents: pointerEvents(".MuiDialog-root"),
      paperPointerEvents: pointerEvents(".MuiDialog-paper"),
      backdropTop: top(".MuiBackdrop-root"),
      probes,
    };
  });

describe("native window chrome", () => {
  before(async function (this: Mocha.Context) {
    try {
      await browser.waitUntil(async () => (await readBar()).captions >= 0, {
        timeout: BAR_LOAD,
        timeoutMsg: "the title bar did not render",
      });
    } catch (error) {
      // A window with no bar is loading, on onboarding, or pointed at a dev
      // server that is not running. Name which, so the log says where to look
      // instead of only that the wait expired.
      const url = await browser.getUrl().catch(() => "unreadable");
      const text = await browser
        .execute(() => document.body?.innerText.slice(0, 200) ?? "")
        .catch(() => "unreadable");
      // The documented local opt-out has to reach the hook, because the hook
      // fails before any test can skip.
      if (process.env.WDIO_ALLOW_UNONBOARDED === "1") {
        console.log(
          `no title bar and WDIO_ALLOW_UNONBOARDED=1: url=${url} text=${JSON.stringify(text)}`,
        );
        this.skip();
      }
      throw new Error(
        `${(error as Error).message}: url=${url} text=${JSON.stringify(text)}`,
      );
    }
  });

  afterEach(async () => {
    await dismissOpenDialog();
  });

  it("draws one set of window controls, owned by the platform", async () => {
    const bar = await readBar();
    if (process.platform === "win32") {
      expect(bar.captions).toBe(3);
      expect(bar.dragRegions).toBeGreaterThan(0);
      expect(bar.rightPadding).toBe(0);
      return;
    }
    expect(bar.captions).toBe(0);
    if (process.platform === "darwin") {
      // AppKit owns the traffic lights. The bar keeps no left padding and
      // instead opens with an 84px spacer that the traffic lights sit over.
      expect(bar.dragRegions).toBeGreaterThan(0);
      expect(bar.leftPadding).toBe(0);
      expect(bar.trafficLightSpacer).toBeGreaterThan(80);
      return;
    }
    // Linux: the desktop environment draws the frame and its buttons, so the
    // bar has no drag region, no traffic-light spacer and even padding.
    expect(bar.dragRegions).toBe(0);
    expect(bar.trafficLightSpacer).toBe(0);
    expect(bar.leftPadding).toBeGreaterThan(0);
    expect(bar.rightPadding).toBe(bar.leftPadding);
  });

  /**
   * The dialog contract from issue 594: a modal dims the page below the bar,
   * the bar stays above the dimming and stays hit-testable, and a click on the
   * bar is not a click on the backdrop, which would close the dialog.
   *
   * A fresh profile lands on onboarding, which has no bar and no profile
   * dialog, so this skips there instead of reporting a pass it did not earn.
   * Run it on a profile that has completed onboarding.
   */
  it("keeps the bar above an open dialog and takes its clicks", async function (this: Mocha.Context) {
    await dismissOpenDialog();
    await openProfileDialog(this);

    const geometry = await readDialogGeometry();
    expect(geometry).not.toBeNull();
    if (geometry === null) return;

    // Every probe along the bar belongs to the bar, so the backdrop is not
    // covering it and the bar is what a click at that height reaches.
    expect(geometry.probes).toEqual([true, true, true, true, true]);
    // The dimming starts where the bar ends, so the bar is never dimmed.
    expect(geometry.backdropTop).toBe(geometry.barHeight);
    // The bar keeps its own low layer and the modal surface stops taking
    // pointers instead, so the bar is reachable without being lifted over the
    // menus that open from it.
    expect(geometry.rootPointerEvents).toBe("none");
    expect(geometry.paperPointerEvents).toBe("auto");

    const bar = await browser.$("[data-focused]");
    await bar.click();
    // MUI runs a 225ms exit transition, so reading the DOM straight after the
    // click would still find a dialog that had started to close. Wait past the
    // transition, or this assertion passes on the bug it exists to catch.
    await browser.pause(600);
    // A click on the bar that reaches the backdrop closes the dialog. This is
    // the bug the issue reports, asserted against the native window.
    expect(await isDialogOpen()).toBe(true);

    // The same wait proves the check can see a real close: the backdrop below
    // the bar is still the close affordance, and the dialog leaves the DOM. The
    // pointer aims below the bar and left of the paper, so the window's own hit
    // test decides where the click lands rather than a dispatched DOM click.
    const point = await browser.execute(() => {
      const bar = document.querySelector("[data-focused]");
      const paper = document.querySelector(".MuiDialog-paper");
      if (!(bar instanceof HTMLElement) || !(paper instanceof HTMLElement)) {
        return null;
      }
      const barRect = bar.getBoundingClientRect();
      const paperRect = paper.getBoundingClientRect();
      return {
        x: Math.round(Math.min(paperRect.left, 40) / 2),
        y: Math.round(
          barRect.bottom + Math.max((paperRect.top - barRect.bottom) / 2, 4),
        ),
      };
    });
    expect(point).not.toBeNull();
    if (point === null) return;
    await browser
      .action("pointer")
      .move({ x: point.x, y: point.y })
      .down()
      .up()
      .perform();
    await browser.waitUntil(async () => !(await isDialogOpen()), {
      timeout: 5_000,
      timeoutMsg: "the backdrop click did not close the dialog",
    });
  });

  /**
   * The contract has to hold at more than one window size, because the bar
   * height is what the backdrop inset and the probes are measured against. A
   * smaller window is where a hard-coded height would show up.
   */
  it("keeps the inset correct at a smaller window size", async function (this: Mocha.Context) {
    await dismissOpenDialog();
    await openProfileDialog(this);
    const original = await browser.getWindowRect();
    const small = {
      width: Math.max(Math.round(original.width * 0.7), 900),
      height: Math.max(Math.round(original.height * 0.7), 600),
    };
    try {
      await browser.setWindowRect(
        original.x,
        original.y,
        small.width,
        small.height,
      );
      await browser.pause(400);
      const geometry = await readDialogGeometry();
      expect(geometry).not.toBeNull();
      if (geometry === null) return;
      expect(geometry.probes).toEqual([true, true, true, true, true]);
      expect(geometry.backdropTop).toBe(geometry.barHeight);
    } finally {
      await browser.setWindowRect(
        original.x,
        original.y,
        original.width,
        original.height,
      );
    }
  });

  /**
   * Dismissal and focus are part of the contract in issue 594. Escape has to
   * close the dialog, and the trigger that opened it has to take focus back, or
   * a keyboard user is dropped at the top of the document.
   */
  it("closes on Escape and returns focus to the trigger", async function (this: Mocha.Context) {
    await dismissOpenDialog();
    await openProfileDialog(this);
    // The dialog registers its key handler in an effect, so give the mount a
    // frame before the key arrives.
    await browser.pause(300);

    await browser.keys(["Escape"]);
    await browser.waitUntil(async () => !(await isDialogOpen()), {
      timeout: 5_000,
      timeoutMsg: "Escape did not close the dialog",
    });

    const focused = await browser.execute(() => {
      const active = document.activeElement;
      return active instanceof HTMLElement
        ? (active.getAttribute("aria-label") ??
            active.textContent?.trim().slice(0, 40) ??
            null)
        : null;
    });
    expect(focused).toContain("Edit profile");
  });

  /**
   * The issue asks for the window commands to keep working while a dialog is
   * open, not just for the bar to stay clickable. On Windows the bar draws the
   * caption cells, so this drives the real window and reads the native rect
   * back instead of trusting the renderer's own state.
   *
   * Minimize and close are not driven here. A minimized window has no rect to
   * read back, and closing ends the session the assertions live in, so neither
   * has an observable postcondition in this run. `TitleBar.test.tsx` asserts
   * that both cells call the window API with a dialog open. This case proves
   * the pointer path a modal could block, on the one cell whose effect the
   * driver can read back.
   */
  it("maximizes and restores from the bar while a dialog is open", async function (this: Mocha.Context) {
    if (process.platform !== "win32") {
      this.skip();
    }

    await openProfileDialog(this);

    const restore = await browser.$('button[aria-label="Restore"]');
    if (await restore.isExisting()) {
      // A previous run left the window maximized. Start from the restored
      // state so the assertion below measures the transition.
      await clickCaptionCell("Restore");
      await browser.pause(500);
    }

    const before = await browser.getWindowRect();
    // A pointer action at the cell's own coordinates, not a DOM click, so the
    // window's hit test decides where the press lands. A transparent caption
    // child that stopped answering would fail here and pass a DOM click.
    await clickCaptionCell("Maximize");

    await browser.waitUntil(
      async () => {
        const rect = await browser.getWindowRect();
        return rect.width > before.width || rect.height > before.height;
      },
      {
        timeout: 10_000,
        timeoutMsg: "the window did not grow when Maximize was clicked",
      },
    );

    const maximized = await browser.getWindowRect();
    const labelFlipped = await browser.execute(
      () => document.querySelector('button[aria-label="Restore"]') !== null,
    );
    const survivedMaximize = await isDialogOpen();

    await clickCaptionCell("Restore");
    await browser.waitUntil(
      async () => {
        const rect = await browser.getWindowRect();
        return rect.width === before.width && rect.height === before.height;
      },
      {
        timeout: 10_000,
        timeoutMsg: "the window did not return to its size after Restore",
      },
    );

    expect(labelFlipped).toBe(true);
    expect(survivedMaximize).toBe(true);
    expect(await isDialogOpen()).toBe(true);
    // Maximize grows whichever dimension the screen leaves room in, so assert
    // the same predicate the wait used rather than width alone.
    expect(
      maximized.width > before.width || maximized.height > before.height,
    ).toBe(true);
  });

  it("asks the Linux window manager for a frame instead of drawing one", () => {
    if (process.platform !== "linux") {
      // Windows and macOS run the undecorated branch by config, which the
      // caption-cell assertion above already distinguishes.
      return;
    }
    const hints = motifHints();
    expect(hints).not.toBeNull();
    if (hints === null) return;
    // A property that asks for decorations, or that is absent, both mean the
    // window manager is expected to draw the frame.
    expect(motifClearsDecorations(hints)).toBe(false);
  });
});
