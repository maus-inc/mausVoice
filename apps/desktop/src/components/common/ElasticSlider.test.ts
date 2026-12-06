import { describe, expect, it } from "vitest";
import { theme } from "../../theme";
import {
  ELASTIC_THUMB_SIZE,
  THUMB_CENTER_TRANSFORM,
  buildElasticSliderSx,
  buildElasticSliderValueLabelSx,
  elasticSliderAccent,
  elasticSliderHalo,
  elasticSliderThumbFill,
} from "./ElasticSlider";

// The style builders take resolved values; the component supplies them from the
// palette. A test passes its own so an expectation never depends on the theme.
const TEST_HALO = {
  hover: "rgba(0, 0, 0, 0.16)",
  active: "rgba(0, 0, 0, 0.22)",
  focus: "rgba(0, 0, 0, 0.45)",
};

// MUI centers the horizontal thumb with `translate(-50%, -50%)`. The hover and
// active states scale the thumb about its center; if that centering translate
// is dropped, the thumb's top-left re-anchors on the track and it sinks
// down-right on hover/drag. These assertions pin the actual `sx` object the
// component renders, not a re-derived value.
type ThumbSx = {
  "& .MuiSlider-thumb": {
    "&:hover"?: { transform?: string };
    "&.Mui-active"?: { transform?: string };
  };
};

describe("ElasticSlider thumb centering", () => {
  const sx = buildElasticSliderSx(
    "#166bbf",
    "#e8e7e4",
    "#fdfbf8",
    TEST_HALO,
  ) as ThumbSx;
  const thumb = sx["& .MuiSlider-thumb"];

  it("re-composes the centering translate into the hover transform", () => {
    expect(thumb["&:hover"]?.transform).toBe(
      `${THUMB_CENTER_TRANSFORM} scale(1.15)`,
    );
  });

  it("re-composes the centering translate into the active (drag) transform", () => {
    expect(thumb["&.Mui-active"]?.transform).toBe(
      `${THUMB_CENTER_TRANSFORM} scale(1.25)`,
    );
  });

  it("never applies a vertical-only translation to the thumb", () => {
    const hover = thumb["&:hover"]?.transform ?? "";
    const active = thumb["&.Mui-active"]?.transform ?? "";
    expect(hover).toContain("translate(-50%, -50%)");
    expect(active).toContain("translate(-50%, -50%)");
    expect(hover).not.toMatch(/translateY\(/);
    expect(active).not.toMatch(/translateY\(/);
  });
});

describe("ElasticSlider thumb contrast", () => {
  it("draws the thumb ring with the chrome accent, not the white thumb colour", () => {
    // Asserted against the app's own theme, not MUI's default, because the
    // finding is specific to this palette: the thumb is `#FFFFFF` in both
    // schemes, and `primary.main` is white in dark mode too, so a `primary.main`
    // ring was white-on-white and the slider lost its silver accent.
    const schemes = theme.colorSchemes ?? {};
    for (const scheme of ["light", "dark"] as const) {
      const palette = schemes[scheme]?.palette;
      if (!palette) continue;
      const resolved = palette as unknown as {
        chrome: string;
        primary: { main: string };
      };
      expect(elasticSliderAccent({ palette: resolved })).toBe(resolved.chrome);
      // The thumb is hard-coded white, so the ring must never be white.
      expect(resolved.chrome.toLowerCase()).not.toBe("#ffffff");
      if (scheme === "dark") {
        // The premise of the finding: primary.main really is white in dark.
        expect(resolved.primary.main.toLowerCase()).toBe("#ffffff");
      }
    }
  });

  it("prefers the CSS-variable chrome value when the theme exposes vars", () => {
    expect(
      elasticSliderAccent({
        vars: { palette: { chrome: "var(--app-chrome)" } },
        palette: { chrome: "#fallback" },
      }),
    ).toBe("var(--app-chrome)");
  });
});

describe("ElasticSlider halo", () => {
  it("builds every ring from rgba(), never color-mix()", () => {
    // WebKitGTK drops a `box-shadow` whose colour is `color-mix()`, which is
    // why the hover, drag, and focus rings were invisible on Linux.
    const halo = elasticSliderHalo("var(--app-palette-chromeRgb)");
    for (const value of Object.values(halo)) {
      expect(value.startsWith("rgba(")).toBe(true);
      expect(value).not.toContain("color-mix");
    }
  });

  it("gives focus the strongest ring and hover the weakest", () => {
    const halo = elasticSliderHalo("var(--app-palette-chromeRgb)");
    const alpha = (value: string) =>
      Number(value.slice(value.lastIndexOf(",") + 1, -1));
    expect(alpha(halo.focus)).toBeGreaterThan(alpha(halo.active));
    expect(alpha(halo.active)).toBeGreaterThan(alpha(halo.hover));
  });
});

describe("ElasticSlider thumb fill", () => {
  it("is never pure white in either scheme", () => {
    // The old rule hard-coded `#FFFFFF`: in dark it swallowed the rail, and in
    // light it was a white dot on cream paper.
    for (const scheme of ["light", "dark"] as const) {
      const fill = elasticSliderThumbFill({
        palette: {
          mode: scheme,
          level1: "#f0ede8",
          background: { paper: "#fdfbf8" },
        },
      } as never);
      expect(fill.toLowerCase()).not.toBe("#ffffff");
      expect(fill.length).toBeGreaterThan(0);
    }
  });
});

describe("ElasticSlider state sizing", () => {
  const sx = buildElasticSliderSx(
    "#166bbf",
    "#e8e7e4",
    "#fdfbf8",
    TEST_HALO,
  ) as {
    "& .MuiSlider-root"?: Record<string, unknown>;
    "& .MuiSlider-thumb": Record<string, unknown>;
    "& .Mui-disabled"?: Record<string, unknown>;
    "& .Mui-focusVisible"?: Record<string, unknown>;
  };

  it("keeps the thumb's resting diameter on the token, not a literal", () => {
    expect(ELASTIC_THUMB_SIZE).toBe(16);
  });

  it("renders a real focus ring rather than relying on hover", () => {
    const ring = JSON.stringify(sx);
    expect(ring).toContain("Mui-focusVisible");
  });

  it("states the disabled treatment explicitly", () => {
    expect(JSON.stringify(sx)).toContain("Mui-disabled");
  });
});

describe("ElasticSlider value label", () => {
  const sx = buildElasticSliderValueLabelSx("#1a1712", "#fdfbf8") as {
    "& .MuiSlider-valueLabel": Record<string, unknown> & {
      "&::before": Record<string, unknown>;
    };
  };
  const label = sx["& .MuiSlider-valueLabel"];

  it("takes its colours from the caller, not MUI's #757575 default", () => {
    expect(label.backgroundColor).toBe("#1a1712");
    expect(label.color).toBe("#fdfbf8");
    expect(JSON.stringify(label)).not.toContain("#757575");
  });

  it("does not restyle transform outside the open state", () => {
    // A bare `transform` here replaces MUI's positioning/rotation of the
    // pointer and the rounded bubble renders as a blob.
    expect(label.transform).toBeUndefined();
    expect(JSON.stringify(label["&::before"])).not.toContain("transform");
  });

  it("matches the pointer to the bubble", () => {
    expect(label["&::before"].backgroundColor).toBe(label.backgroundColor);
  });
});
