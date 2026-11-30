import { readFileSync, readdirSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The motion language depends on one source of timing.
 *
 * #406 §2 says motion values must come from the shared system rather than
 * arbitrary component-level timings, and #311's acceptance criteria ask for
 * shared tokens that define consistent timing/easing. The drift this suite
 * exists to catch is quiet: a surface writes `transition: "opacity 150ms ease"`
 * inline, the value looks close enough to a token that nobody flags it, and a
 * year later forty surfaces each acknowledge at their own speed with their own
 * curve. A behavioural test cannot see a hardcoded string, so this reads the
 * sources the same way `settings-row-icon-coverage.test.ts` does: every CSS
 * `transition` in a product component has to build its duration and easing from
 * `styles/motion` (via `cssTransition`), not a literal.
 *
 * Scope is deliberately the CSS `transition` string, which is where the drift
 * lived. Framer `transition={{ duration: … }}` objects are a separate surface
 * (the onboarding celebration entrances use longer staggered timings on
 * purpose) and are not audited here.
 */

const REPO_ROOT = new URL("../../../../", import.meta.url);
const COMPONENTS_DIR = new URL("apps/desktop/src/components/", REPO_ROOT);
const STYLES_DIR = new URL("apps/desktop/src/styles/", REPO_ROOT);

/**
 * Surfaces allowed to keep a hardcoded CSS transition time, each with the
 * reason it is an exception rather than drift. Empty today: the #406 pass
 * routed every product surface through the tokens. A new entry here is a
 * sentence someone has to justify, exactly like the icon-coverage exception
 * list — it is not a place to silence the guard for convenience.
 */
const EXCEPTIONS: Record<string, string> = {
  "components/root/TitleBar.tsx":
    "CaptionButton uses CSS custom property --duration-fast so prefers-reduced-motion collapses it to 1ms via tokens.css (guarded by TitleBar.test.tsx).",
  "components/transcriptions/AudioWaveformBars.tsx":
    "Audio playback veil tracks linear playback progress with duration.fast and linear easing (guarded by AudioWaveformBars.test.tsx).",
};

/**
 * Every non-test component and style source, found rather than listed. Style
 * `.ts` files are included because a `*.styles.ts` module can hardcode a
 * transition just as easily as a `.tsx` component (the first pass missed one
 * that way). `motion.ts` itself is the token source and is exempt: it defines
 * the durations and the `cssTransition` builder the guard enforces.
 */
const discoverSources = (dir: URL): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) {
      out.push(...discoverSources(full));
    } else if (
      (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts")) &&
      !entry.name.includes(".test.") &&
      entry.name !== "motion.ts"
    ) {
      out.push(fileURLToPath(full));
    }
  }
  return out;
};

const allSources = (): string[] => [
  ...discoverSources(COMPONENTS_DIR),
  ...discoverSources(STYLES_DIR),
];

/**
 * A hardcoded time literal inside a CSS `transition` value.
 *
 * Matches the `transition:` key followed by a quoted string or template literal
 * (including across line breaks when Prettier wraps long declarations) whose
 * text contains a number with an `ms`/`s` unit. A value built from
 * `cssTransition(...)` is a call, not a literal, and a template that interpolates
 * `${cssTransition(...)}` carries no digit-with-unit, so both pass. The unit
 * requirement is what keeps framer's unitless `duration: 0.2` out of scope.
 */
const TRANSITION_LITERAL =
  /(?:["']?transition["']?):\s*(["'`])((?:(?!\1)[\s\S])*?(?:\b\d+(?:\.\d+)?(?:ms|s)\b|\b(?:ease|ease-in|ease-out|ease-in-out|linear|cubic-bezier)\b)(?:(?!\1)[\s\S])*?)\1/g;

const MUI_TRANSITION_BUILDER = /\btransitions\.create\s*\(/g;

type Violation = { file: string; line: number; text: string };

const findViolationsInSource = (rel: string, source: string): Violation[] => {
  const violations: Violation[] = [];
  TRANSITION_LITERAL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TRANSITION_LITERAL.exec(source)) !== null) {
    const line = source.slice(0, match.index).split("\n").length;
    violations.push({
      file: rel,
      line,
      text: match[2].replace(/\s+/g, " ").trim(),
    });
  }
  MUI_TRANSITION_BUILDER.lastIndex = 0;
  while ((match = MUI_TRANSITION_BUILDER.exec(source)) !== null) {
    const line = source.slice(0, match.index).split("\n").length;
    violations.push({
      file: rel,
      line,
      text: "theme.transitions.create(...)",
    });
  }
  return violations;
};

const findViolations = (path: string): Violation[] => {
  const rel = relative(fileURLToPath(REPO_ROOT), path).replace(/\\/g, "/");
  const source = readFileSync(path, "utf8");
  return findViolationsInSource(rel, source);
};

describe("motion token coverage", () => {
  it("builds every product CSS transition from the shared tokens", () => {
    const sources = allSources();
    expect(sources.length).toBeGreaterThan(0);

    const violations = sources.flatMap(findViolations).filter((v) => {
      const key = v.file.replace("apps/desktop/src/", "");
      return !(key in EXCEPTIONS);
    });

    const report = violations
      .map((v) => `${v.file}:${v.line}  transition: "${v.text}"`)
      .join("\n");
    expect(
      violations,
      `Hardcoded CSS transition timings found:\n${report}`,
    ).toEqual([]);
  });

  it("keeps the exception list honest", () => {
    // An exception that no longer matches a real violation is dead weight and
    // hides the next drift, so every named exception must still be load-bearing.
    const sources = allSources();
    const all = sources.flatMap(findViolations);
    for (const key of Object.keys(EXCEPTIONS)) {
      const stillViolates = all.some(
        (v) => v.file.replace("apps/desktop/src/", "") === key,
      );
      expect(
        stillViolates,
        `Exception ${key} no longer matches a violation`,
      ).toBe(true);
    }
  });

  it("detects multiline, quoted-key, and MUI transitions.create violations", () => {
    const sample = [
      'const a = { transition:\n  "opacity 150ms ease" };',
      'const b = { "transition": "transform 200ms cubic-bezier(0.2, 0, 0, 1)" };',
      "const c = { transition: theme.transitions.create('background-color') };",
      'const ok = { transition: cssTransition("opacity") };',
    ].join("\n");

    const violations = findViolationsInSource("sample.tsx", sample);
    expect(violations).toEqual([
      {
        file: "sample.tsx",
        line: 1,
        text: "opacity 150ms ease",
      },
      {
        file: "sample.tsx",
        line: 3,
        text: "transform 200ms cubic-bezier(0.2, 0, 0, 1)",
      },
      {
        file: "sample.tsx",
        line: 4,
        text: "theme.transitions.create(...)",
      },
    ]);
  });
});
