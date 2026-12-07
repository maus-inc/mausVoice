import { describe, expect, it } from "vitest";
import type { Theme } from "@mui/material/styles";
import { theme } from "../../theme";
import { OVERLAY_RADIUS } from "../../styles/overlay";
import {
  DISABLED_RAIL_OPACITY,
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
const TEST_SHADOW = {
  light: "0 1px 3px rgba(26, 23, 18, 0.25)",
  dark: "0 1px 3px rgba(0, 0, 0, 0.45)",
};

/**
 * The smallest stand-in for `theme.applyStyles`. The real one returns a rule
 * keyed by the generated dark-scheme selector; what the assertions below read is
 * that both declarations were emitted, so the key only has to be identifiable.
 */
const TEST_THEME = {
  applyStyles: (scheme: string, styles: Record<string, unknown>) => ({
    [`[data-mui-color-scheme="${scheme}"] &`]: styles,
  }),
} as unknown as Pick<Theme, "applyStyles">;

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
    TEST_SHADOW,
    TEST_THEME,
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
  it("takes the surface token in each real scheme", () => {
    // The old rule hard-coded `#FFFFFF`: in dark it swallowed the rail, and in
    // light it was a white dot on cream paper. Both real palettes are checked,
    // and each is compared to its own `level1`, which is the token the rule is
    // supposed to read. A previous version fed the same fixture to both
    // iterations, so a dark-only regression passed.
    const light = theme.colorSchemes.light?.palette;
    const dark = theme.colorSchemes.dark?.palette;
    expect(light?.level1).toBeTruthy();
    expect(dark?.level1).toBeTruthy();
    expect(light?.level1).not.toBe(dark?.level1);

    for (const palette of [light!, dark!]) {
      expect(elasticSliderThumbFill({ palette })).toBe(palette.level1);
      expect(palette.level1.toLowerCase()).not.toBe("#ffffff");
    }
  });
});

describe("ElasticSlider thumb shadow follows the active scheme", () => {
  /**
   * This theme declares colours through CSS `colorSchemes`, so `theme.palette` is
   * always the default (light) palette and only `theme.vars` follows the active
   * scheme. A shadow picked with `theme.palette.mode` therefore selected the
   * light value in dark mode too, and the rendered thumbs in both schemes came
   * back with the same `rgba(26, 23, 18, 0.25)`.
   *
   * The shadows are plain literals with no var() to resolve per scheme, so both
   * have to be emitted and the dark one has to carry the scheme selector.
   */
  const sx = buildElasticSliderSx(
    "#166bbf",
    "#e8e7e4",
    "#fdfbf8",
    TEST_HALO,
    TEST_SHADOW,
    TEST_THEME,
  ) as Record<string, any>;
  const thumb = sx["& .MuiSlider-thumb"] as Record<string, any>;

  it("emits the light shadow as the base declaration", () => {
    expect(thumb.boxShadow).toBe(TEST_SHADOW.light);
  });

  it("emits the dark shadow under the dark-scheme selector", () => {
    const darkRule = thumb['[data-mui-color-scheme="dark"] &'] as {
      boxShadow?: string;
    };
    expect(darkRule?.boxShadow).toBe(TEST_SHADOW.dark);
  });

  it("re-emits the dark base under each halo so hover does not fall back", () => {
    // A hover halo is `shadow, ring`. If the dark override only covered the base
    // declaration, hovering a disabled-dark thumb would snap back to the light
    // shadow.
    for (const [state, size] of [
      ["&:hover", "6px"],
      ["&.Mui-active", "8px"],
      ["&.Mui-focusVisible", "3px"],
    ] as const) {
      const rule = thumb[state] as Record<string, any>;
      expect(rule.boxShadow).toContain(TEST_SHADOW.light);
      expect(rule['[data-mui-color-scheme="dark"] &'].boxShadow).toContain(
        TEST_SHADOW.dark,
      );
      expect(rule['[data-mui-color-scheme="dark"] &'].boxShadow).toContain(
        size,
      );
    }
  });
});

describe("ElasticSlider state sizing", () => {
  const sx = buildElasticSliderSx(
    "#166bbf",
    "#e8e7e4",
    "#fdfbf8",
    TEST_HALO,
    TEST_SHADOW,
    TEST_THEME,
  ) as Record<string, any>;

  it("gives the built thumb the token's diameter, not a literal", () => {
    // Asserting the constant alone would pass if the builder stopped using it.
    expect(ELASTIC_THUMB_SIZE).toBe(16);
    const thumb = sx["& .MuiSlider-thumb"] as {
      width?: unknown;
      height?: unknown;
    };
    expect(thumb.width).toBe(ELASTIC_THUMB_SIZE);
    expect(thumb.height).toBe(ELASTIC_THUMB_SIZE);
  });

  it("draws a real focus ring, with a visible box-shadow", () => {
    // The selector name alone proves nothing: an empty rule keeps it and loses
    // the treatment. The declaration is what a keyboard user sees.
    const thumb = sx["& .MuiSlider-thumb"] as Record<string, any>;
    const focusShadow = String(thumb["&.Mui-focusVisible"]?.boxShadow ?? "");
    expect(focusShadow).toContain("0 0 0 3px");
    expect(focusShadow).toContain(TEST_HALO.focus);
  });

  it("recedes the disabled control instead of leaving it at full strength", () => {
    const thumb = sx["& .MuiSlider-thumb"] as Record<string, any>;
    // No halo when inert, and the thumb itself dimmed rather than just the rail.
    expect(thumb["&.Mui-disabled"]?.boxShadow).toBe("none");
    // The rail can blend into the paper, so the disabled ring keeps the
    // accent rather than inheriting the nearly invisible rail colour.
    expect(thumb["&.Mui-disabled"]?.borderColor).toBe("#166bbf");
    // The thumb dims, but only as far as the rail: it is the one element that
    // still has to be findable on an inert control. Asserting the exact
    // relationship (rather than "less than 1") is what makes this test
    // discriminate the intent the component's comment states.
    expect(Number(thumb["&.Mui-disabled"]?.opacity)).toBe(
      DISABLED_RAIL_OPACITY,
    );

    const rail = sx["&.Mui-disabled .MuiSlider-rail"] as Record<
      string,
      unknown
    >;
    const track = sx["&.Mui-disabled .MuiSlider-track"] as Record<
      string,
      unknown
    >;
    expect(Number(rail.opacity)).toBeLessThan(1);
    expect(Number(track.opacity)).toBeLessThan(Number(rail.opacity));
    // Hover must not re-inflate a control that cannot move.
    const disabledHover = sx as Record<string, any>;
    const disabledHoverRule =
      disabledHover[
        "&.Mui-disabled:hover .MuiSlider-rail, &.Mui-disabled:hover .MuiSlider-track"
      ];
    const resting = sx["& .MuiSlider-rail"] as Record<string, unknown>;
    expect(disabledHoverRule.height).toBe(resting.height);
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

  it("takes the tooltip rung of the overlay ladder, not MUI's default", () => {
    // The bubble is a floating surface and the ladder puts it beside tooltips.
    // This was the one overlay corner in the app outside the ladder: the
    // builder set colours and the open-state transform and left the radius to
    // MUI, so the keybinding and keep-ready sliders kept a default corner while
    // every neighbouring surface moved to 10.
    expect(OVERLAY_RADIUS.tooltip).toBe("10px");
    expect(label.borderRadius).toBe(OVERLAY_RADIUS.tooltip);
  });
});
