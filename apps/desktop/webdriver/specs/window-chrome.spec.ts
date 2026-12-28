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

describe("native window chrome", () => {
  before(async () => {
    await browser.waitUntil(async () => (await readBar()).captions >= 0, {
      timeout: BAR_LOAD,
      timeoutMsg: "the title bar did not render",
    });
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

  it("asks the Linux window manager for a frame instead of drawing one", async () => {
    if (process.platform !== "linux") {
      // Windows and macOS run the undecorated branch by config, which the
      // caption-cell assertion above already distinguishes.
      return;
    }
    const hints = motifHints();
    expect(hints).not.toBeNull();
    if (hints === null) return;
    // Absent, or present without the decorations bit cleared, both mean the
    // window manager is expected to draw the frame.
    const clearsDecorations = /decorations\s+state=0x2/i.test(hints);
    expect(clearsDecorations).toBe(false);
  });
});
