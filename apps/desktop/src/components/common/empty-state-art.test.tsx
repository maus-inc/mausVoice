// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import {
  ensureUiHarness,
  setMatchMedia,
} from "../../../test/helpers/jsdom-ui-harness";
import {
  EMPTY_STATE_ART_TIMING,
  EmptyStateArt,
  type EmptyStateArtVariant,
} from "./empty-state-art";

ensureUiHarness();

// The figure with the most parts bounds the stagger, so the timing check does
// not have to guess at a count the component owns.
const MAX_PARTS = 12;

const VARIANTS: EmptyStateArtVariant[] = [
  "history",
  "dictionary",
  "styles",
  "apps",
  "keys",
  "chat",
];

const mount = (element: React.ReactElement) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
};

describe("EmptyStateArt", () => {
  it("stays out of the accessibility tree and names no surface in the copy", () => {
    const { host, unmount } = mount(<EmptyStateArt variant="history" />);
    try {
      const svg = host.querySelector("svg");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      expect(svg?.getAttribute("focusable")).toBe("false");
      expect(svg?.getAttribute("data-empty-art")).toBe("history");
      expect(host.textContent).toBe("");
    } finally {
      unmount();
    }
  });

  it("draws every part with the one dash technique", () => {
    for (const variant of VARIANTS) {
      const { host, unmount } = mount(<EmptyStateArt variant={variant} />);
      try {
        const parts = [...host.querySelectorAll("path")];
        expect(parts.length).toBeGreaterThan(4);
        for (const part of parts) {
          expect(part.getAttribute("pathLength")).toBe("1");
          expect(part.getAttribute("d")).toBeTruthy();
        }
      } finally {
        unmount();
      }
    }
  });

  it("gives each surface its own figure", () => {
    const shapes = VARIANTS.map((variant) => {
      const { host, unmount } = mount(<EmptyStateArt variant={variant} />);
      const drawn = [...host.querySelectorAll("path")]
        .map((part) => part.getAttribute("d"))
        .join("|");
      unmount();
      return drawn;
    });
    expect(new Set(shapes).size).toBe(VARIANTS.length);
  });

  it("plays once and finishes well inside the five second budget", () => {
    const { staggerMs, drawMs, settleMs, iterations } = EMPTY_STATE_ART_TIMING;
    expect(iterations).toBe(1);
    const longest = Math.max(
      ...VARIANTS.map((variant) => {
        const { host, unmount } = mount(<EmptyStateArt variant={variant} />);
        const parts = host.querySelectorAll("path").length;
        unmount();
        return parts;
      }),
    );
    // The frame fade starts with the first stroke rather than after the last,
    // so the sequence ends at whichever finishes later.
    const drawnOut = staggerMs * (longest - 1) + drawMs;
    expect(Math.max(drawnOut, settleMs)).toBeLessThan(5000);
  });

  it("renders already drawn when the person prefers reduced motion", () => {
    setMatchMedia((query) => query.includes("prefers-reduced-motion"));
    const { host, unmount } = mount(<EmptyStateArt variant="keys" />);
    try {
      const svg = host.querySelector("svg");
      expect(svg?.getAttribute("data-motion")).toBe("reduced");
      for (const part of host.querySelectorAll("path")) {
        expect((part as SVGPathElement).style.animationDelay).toBe("");
      }
    } finally {
      unmount();
      setMatchMedia(false);
    }
  });

  it("staggers the parts when motion is allowed", () => {
    setMatchMedia(false);
    const { host, unmount } = mount(<EmptyStateArt variant="keys" />);
    try {
      expect(host.querySelector("svg")?.getAttribute("data-motion")).toBe(
        "draw",
      );
      const delays = [...host.querySelectorAll("path")].map(
        (part) => (part as SVGPathElement).style.animationDelay,
      );
      expect(delays[1]).toBe(`${EMPTY_STATE_ART_TIMING.staggerMs}ms`);
      expect(delays[2]).not.toBe(delays[1]);
    } finally {
      unmount();
    }
  });
});
