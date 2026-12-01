import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The ui-capture overlay draws the simulated mouse and the click ring/ripple.
 * A click indicator used to snap to the top-left corner of the window for the
 * whole animation instead of staying on the clicked control.
 *
 * Root cause: the ring and ripple were positioned by an inline
 * `transform: translate(x, y)` on the SAME node that ran the scale keyframes.
 * A CSS animation replaces the entire transform of the node it runs on, so the
 * `transform: scale(...)` keyframe dropped the positioning translate and drew
 * the indicator at the fixed `top:0; left:0` origin. The ripple was worse: it
 * was never positioned at all.
 *
 * The fix puts the translate on a 0x0 marker wrapper and the scale on a child,
 * so the animation can never displace the indicator. These tests run the real
 * overlay.js in a minimal DOM stub and assert that invariant. They are static
 * and dependency-free on purpose: the CI job that runs them installs no
 * browser and no workspace packages, and importing the overlay for real would
 * need a layout engine. The stub models the one thing that matters here, which
 * is that a node's rendered position is the sum of the translates on it and its
 * ancestors, and that a running animation overrides the node's OWN transform.
 */

const SCRIPTS_DIR = fileURLToPath(
  new URL("../../.agents/skills/ui-capture/scripts/", import.meta.url),
);
const OVERLAY_PATH = join(SCRIPTS_DIR, "overlay.js");
const OVERLAY_SOURCE = readFileSync(OVERLAY_PATH, "utf8");

// Every stage of the pipeline must at least parse. These scripts are run by
// hand against a live app, so nothing else in CI loads them; a syntax error
// would otherwise only surface mid-recording. `node --check` is the same guard
// verify-scripts-load.test.mjs applies to scripts/verify.
for (const name of ["overlay.js", "capture.mjs", "encode.mjs", "validate.mjs"]) {
  test(`ui-capture ${name} parses`, () => {
    execFileSync(process.execPath, ["--check", join(SCRIPTS_DIR, name)], { stdio: "pipe" });
  });
}

/* ------------------------------------------------------------------ *
 * Minimal DOM stub
 * ------------------------------------------------------------------ */

const translateOf = (transform) => {
  if (typeof transform !== "string") return { x: 0, y: 0 };
  const m = transform.match(/translate\(\s*(-?[\d.]+)px\s*,\s*(-?[\d.]+)px\s*\)/);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : { x: 0, y: 0 };
};

const allElements = [];

class StubElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.parent = null;
    this.style = {};
    this.attributes = {};
    this.textContent = "";
    this.innerHTML = "";
    this._classes = new Set();
    this.shadowRoot = null;
    allElements.push(this);
  }
  get className() {
    return [...this._classes].join(" ");
  }
  set className(value) {
    this._classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  get classList() {
    const set = this._classes;
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      contains: (n) => set.has(n),
      toggle: (n, force) => {
        const want = force === undefined ? !set.has(n) : Boolean(force);
        if (want) set.add(n);
        else set.delete(n);
        return want;
      },
    };
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  }
  attachShadow() {
    const root = new StubElement("#shadow-root");
    root.parent = this;
    this.shadowRoot = root;
    return root;
  }
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  get isConnected() {
    let node = this;
    while (node) {
      if (node === document.documentElement) return true;
      node = node.parent;
    }
    return false;
  }
  get offsetWidth() {
    return 0;
  }
  addEventListener() {}
  // Sum the inline translates from this node up through its ancestors. Each
  // indicator is centered on its anchor by negative half-size margins, so the
  // static offset is zero and the center is just the accumulated translate.
  getBoundingClientRect() {
    let x = 0;
    let y = 0;
    let node = this;
    while (node) {
      const t = translateOf(node.style.transform);
      x += t.x;
      y += t.y;
      node = node.parent;
    }
    const size = this._classes.has("ring") ? 34 : this._classes.has("ripple") ? 18 : 22;
    return { left: x - size / 2, top: y - size / 2, width: size, height: size, right: x + size / 2, bottom: y + size / 2 };
  }
}

const document = {
  documentElement: new StubElement("html"),
  createElement: (tag) => new StubElement(tag),
  addEventListener: () => {},
};
const window = { innerWidth: 1280, innerHeight: 800 };

const loadOverlay = () => {
  // Reset the registry and window so each load mounts a fresh overlay.
  allElements.length = 0;
  document.documentElement = new StubElement("html");
  delete window.__uicap;
  // The overlay is an IIFE reading the free variables `window` and `document`.
  new Function("window", "document", OVERLAY_SOURCE)(window, document);
  return window.__uicap;
};

/**
 * The full body of a CSS block, found by counting braces from its header.
 * A non-greedy `([\s\S]*?)}` stops at the first inner closing brace, which for
 * `@keyframes` is the end of the `0%` step: a translate added to a later step
 * would then go unseen, which is the exact regression this suite exists to
 * catch. Counting braces reads every step.
 */
const cssBlock = (css, headerPattern) => {
  const header = css.match(headerPattern);
  if (!header) return null;
  const open = css.indexOf("{", header.index);
  if (open === -1) return null;
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
  }
  return null;
};

const byClass = (name) => allElements.filter((el) => el._classes.has(name));
const one = (name) => {
  const found = byClass(name);
  assert.equal(found.length, 1, `expected exactly one .${name}, found ${found.length}`);
  return found[0];
};

/**
 * The rendered center of a node WHILE its scale animation runs. A running
 * animation overrides the node's own transform, so its own inline translate
 * does not count; only ancestor translates position it. This is exactly the
 * condition that produced the top-left bug, so it is the heart of the test.
 */
const centerDuringAnimation = (node) => {
  let x = 0;
  let y = 0;
  let ancestor = node.parent;
  while (ancestor) {
    const t = translateOf(ancestor.style.transform);
    x += t.x;
    y += t.y;
    ancestor = ancestor.parent;
  }
  return { x, y };
};

/* ------------------------------------------------------------------ *
 * Tests
 * ------------------------------------------------------------------ */

test("overlay mounts and exposes the driver API", () => {
  const api = loadOverlay();
  assert.ok(api, "window.__uicap should be set");
  for (const method of ["set", "move", "down", "up", "setSubtitle", "setBadge", "hide", "destroy", "rects"]) {
    assert.equal(typeof api[method], "function", `api.${method} should be a function`);
  }
  assert.ok(api.point, "api.point should exist");
});

test("the click ring and ripple each live in a positioned marker wrapper", () => {
  loadOverlay();
  const ring = one("ring");
  const ripple = one("ripple");
  // The visible node must be a child of a .marker anchor, not positioned itself.
  assert.ok(ring.parent && ring.parent._classes.has("marker"), "ring should sit inside a .marker wrapper");
  assert.ok(ripple.parent && ripple.parent._classes.has("marker"), "ripple should sit inside a .marker wrapper");
});

/**
 * The geometry stub above centers each indicator on its anchor, which is only
 * true because the CSS gives it a negative half-size margin. That is an
 * assumption about `overlay.js`, not something the stub can observe, so assert
 * the declarations themselves. Without this, deleting a centering margin would
 * shift the real indicator by half its size while every geometry assertion here
 * still passed.
 */
test("the CSS really centers each indicator on its marker, as the stub assumes", () => {
  loadOverlay();
  const style = allElements.find((el) => el.tagName === "style");
  assert.ok(style, "overlay should install a style node");
  const css = style.textContent;
  const rule = (selector) => {
    const block = cssBlock(css, new RegExp(`\\.${selector}\\s*{`));
    assert.ok(block, `.${selector} rule should exist`);
    return block;
  };
  const px = (decl, prop) => {
    const found = decl.match(new RegExp(`${prop}\\s*:\\s*(-?[\\d.]+)px`));
    assert.ok(found, `expected a px value for ${prop} in ${decl}`);
    return Number(found[1]);
  };

  for (const [name, size] of [["ring", 34], ["ripple", 18]]) {
    const decl = rule(name);
    assert.equal(px(decl, "width"), size, `.${name} width changed; update the stub`);
    assert.equal(px(decl, "height"), size, `.${name} height changed; update the stub`);
    // margin: -half 0 0 -half pulls the box back so its center sits on the anchor.
    const margin = decl.match(/margin\s*:\s*(-?[\d.]+)px\s+0\s+0\s+(-?[\d.]+)px/);
    assert.ok(margin, `.${name} must keep a negative half-size top/left margin`);
    assert.equal(Number(margin[1]), -size / 2, `.${name} top margin must be half its height`);
    assert.equal(Number(margin[2]), -size / 2, `.${name} left margin must be half its width`);
    // The child must be positioned against the marker, not the viewport.
    assert.match(decl, /position\s*:\s*absolute/, `.${name} must be absolute inside its marker`);
  }

  // A zero-size fixed anchor is what makes the marker's translate the point.
  // Zero is written without a unit, so accept both spellings here.
  const marker = rule("marker");
  assert.match(marker, /position\s*:\s*fixed/, ".marker must be fixed to the viewport");
  for (const prop of ["width", "height"]) {
    const found = marker.match(new RegExp(`${prop}\\s*:\\s*(-?[\\d.]+)(?:px)?\\s*;`));
    assert.ok(found, `.marker must declare ${prop}`);
    assert.equal(Number(found[1]), 0, `.marker must be zero ${prop}`);
  }
});

test("the scale keyframes never carry a translate that could move the indicator", () => {
  loadOverlay();
  const style = allElements.find((el) => el.tagName === "style");
  assert.ok(style, "overlay should install a style node");
  const css = style.textContent;
  for (const name of ["uicap-pulse", "uicap-burst"]) {
    const block = cssBlock(css, new RegExp(`@keyframes\\s+${name}\\s*{`));
    assert.ok(block, `@keyframes ${name} should exist`);
    // Every step must be read, not just the first: prove the last one is present.
    assert.match(block, /100%\s*{/, `${name} should still have its final step in scope`);
    assert.ok(/scale\(/.test(block), `${name} should animate scale`);
    assert.ok(!/translate/.test(block), `${name} must not animate translate; position belongs to the marker`);
  }
});

test("set() positions the cursor and BOTH indicator markers at the point", () => {
  const api = loadOverlay();
  api.set(300, 200);
  const cursor = one("cursor");
  const markers = byClass("marker");
  assert.equal(markers.length, 2, "there should be a marker for the ring and one for the ripple");
  assert.equal(cursor.style.transform, "translate(300px, 200px)");
  for (const marker of markers) {
    assert.equal(marker.style.transform, "translate(300px, 200px)");
  }
});

test("the animated ring/ripple nodes carry no positioning translate of their own", () => {
  const api = loadOverlay();
  api.set(300, 200);
  api.down();
  api.up();
  const ring = one("ring");
  const ripple = one("ripple");
  // Position must come from the marker, never from the animated node itself.
  assert.ok(!/translate/.test(ring.style.transform ?? ""), "ring must not hold its own positioning translate");
  assert.ok(!/translate/.test(ripple.style.transform ?? ""), "ripple must not hold its own positioning translate");
  assert.ok(ring._classes.has("pulse"), "down() should start the ring pulse");
  assert.ok(ripple._classes.has("burst"), "up() should start the ripple burst");
});

test("during the animation the ring and ripple stay centered on the click point", () => {
  const api = loadOverlay();
  // A point far from the origin: the old bug rendered both indicators at (0,0).
  api.set(640, 360);
  api.down();
  api.up();
  const ring = one("ring");
  const ripple = one("ripple");
  assert.deepEqual(centerDuringAnimation(ring), { x: 640, y: 360 }, "ring must stay on the click point while pulsing");
  assert.deepEqual(centerDuringAnimation(ripple), { x: 640, y: 360 }, "ripple must stay on the click point while bursting");
});

test("the ripple is positioned at all (it was never positioned before the fix)", () => {
  const api = loadOverlay();
  api.set(500, 420);
  const ripple = one("ripple");
  assert.deepEqual(centerDuringAnimation(ripple), { x: 500, y: 420 }, "ripple must be positioned, not left at the origin");
});

test("move() then a click re-centers both indicators on the new point", () => {
  const api = loadOverlay();
  api.set(100, 100);
  api.move(820, 540, 0);
  api.down();
  api.up();
  const ring = one("ring");
  const ripple = one("ripple");
  assert.deepEqual(centerDuringAnimation(ring), { x: 820, y: 540 });
  assert.deepEqual(centerDuringAnimation(ripple), { x: 820, y: 540 });
  assert.deepEqual(api.point, { x: 820, y: 540 });
});

test("a second click at a different point moves the indicators again", () => {
  const api = loadOverlay();
  api.set(200, 150);
  api.down();
  api.up();
  api.move(900, 600, 0);
  api.down();
  api.up();
  const ring = one("ring");
  const ripple = one("ripple");
  assert.deepEqual(centerDuringAnimation(ring), { x: 900, y: 600 });
  assert.deepEqual(centerDuringAnimation(ripple), { x: 900, y: 600 });
});

test("rects() reports the rendered ring and ripple centers on the click point", () => {
  const api = loadOverlay();
  api.set(410, 275);
  api.down();
  api.up();
  const rects = api.rects();
  assert.ok(rects.ring && rects.ripple && rects.cursor, "rects() should report cursor, ring and ripple");
  assert.equal(rects.ring.x, 410);
  assert.equal(rects.ring.y, 275);
  assert.equal(rects.ripple.x, 410);
  assert.equal(rects.ripple.y, 275);
});

test("hide() hides the cursor and both markers, destroy() tears the overlay down", () => {
  const api = loadOverlay();
  api.hide();
  assert.equal(one("cursor").style.display, "none");
  for (const marker of byClass("marker")) assert.equal(marker.style.display, "none");
  api.destroy();
  assert.equal(window.__uicap, undefined, "destroy() should remove window.__uicap");
});

test("subtitle and badge toggle their show class", () => {
  const api = loadOverlay();
  api.setSubtitle("Home totals before the dictation");
  const subtitle = one("subtitle");
  assert.ok(subtitle._classes.has("show"));
  assert.equal(subtitle.textContent, "Home totals before the dictation");
  api.setSubtitle("");
  assert.ok(!subtitle._classes.has("show"));
  api.setBadge("home-odometer");
  const badge = one("badge");
  assert.ok(badge._classes.has("show"));
  assert.equal(badge.textContent, "home-odometer");
});
