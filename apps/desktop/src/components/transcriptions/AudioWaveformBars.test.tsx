import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ink } from "../../styles/palette";

const styles = vi.hoisted(() => [] as unknown[]);
vi.mock("@mui/material", () => ({
  Box: ({ sx, children }: { sx: unknown; children?: React.ReactNode }) => {
    styles.push(sx);
    return createElement("div", null, children);
  },
}));
import { AudioWaveformBars } from "./AudioWaveformBars";

type FakeTheme = {
  vars: { palette: { primary: { main: string } } };
  applyStyles: (scheme: string, dark: Record<string, unknown>) => unknown;
};

const lightTheme: FakeTheme = {
  vars: { palette: { primary: { main: "blue" } } },
  applyStyles: () => ({}),
};

const darkTheme: FakeTheme = {
  vars: { palette: { primary: { main: "blue" } } },
  applyStyles: (_scheme, dark) => dark,
};

const resolvedSx = (theme: FakeTheme) =>
  styles
    .filter(
      (sx): sx is (input: FakeTheme) => Record<string, unknown> =>
        typeof sx === "function",
    )
    .map((sx) => sx(theme));

it("colours the played prefix with the theme primary and the rest with quiet ink", () => {
  styles.length = 0;
  renderToStaticMarkup(
    createElement(AudioWaveformBars, {
      values: [0.1, 0.5, 0.9, 0.5, 0.2],
      barWidth: 3,
      progressPercent: 60,
    }),
  );
  const resolved = resolvedSx(lightTheme);
  expect(resolved).toHaveLength(5);
  expect(resolved.slice(0, 3).map((sx) => sx.backgroundColor)).toEqual([
    "blue",
    "blue",
    "blue",
  ]);
  expect(resolved.slice(3).map((sx) => sx.backgroundColor)).toEqual([
    ink(0.28),
    ink(0.28),
  ]);
});

it("keeps unplayed bars quiet in the dark scheme", () => {
  styles.length = 0;
  renderToStaticMarkup(
    createElement(AudioWaveformBars, {
      values: [0.4, 0.4, 0.4, 0.4],
      barWidth: 3,
      progressPercent: 0,
    }),
  );
  const resolved = resolvedSx(darkTheme);
  for (const sx of resolved) {
    expect(sx.backgroundColor).toBe("rgba(242, 241, 238, 0.32)");
  }
});
