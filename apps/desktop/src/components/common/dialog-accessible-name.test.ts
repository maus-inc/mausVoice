import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Every dialog has to resolve to an accessible name, by one of three routes.
 *
 * This suite exists because a first pass over the tree got the mechanism wrong
 * and nearly "fixed" twenty dialogs that were never broken. That pass searched
 * for `aria-labelledby` in the source and reported every dialog without it as
 * unnamed. It is not: MUI's `Dialog` puts a generated id in context and
 * `DialogTitle` reads it back (`Dialog.js` builds `{ titleId }`,
 * `DialogTitle.js` defaults `id` to it). A bare `<Dialog><DialogTitle>` already
 * names itself, which is what a rendered check against this version confirms:
 * the role element comes back with `aria-labelledby` and the id resolves to the
 * title's text.
 *
 * So the defect is not "no `aria-labelledby` in the source". It is a dialog
 * where none of the three routes applies:
 *
 * 1. a `DialogTitle` or `DialogTitleWithClose` child, which MUI wires itself;
 * 2. `aria-labelledby` on the `Dialog`, for a dialog whose title lives outside
 *    a `DialogTitle` (and who is then responsible for that id existing);
 * 3. `aria-label`, for a dialog with no visible heading.
 *
 * A dialog that renders a form and no title has none of them and announces as
 * unnamed; `SignInAccountStep`'s email dialog was exactly that.
 */

const REPO_ROOT = new URL("../../../../../", import.meta.url);

const COMPONENTS_DIR = "apps/desktop/src/components";

/**
 * Every component source under `components/`, found rather than listed.
 *
 * A hand-written list is the failure mode this suite exists to prevent: a new
 * dialog joins the tree, nobody adds its path, and the audit reports a clean
 * result while the newest surface is broken.
 */
const overlaySources = (): string[] => {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".tsx")) continue;
      if (/\.(test|spec|stories)\.tsx$/.test(entry.name)) continue;
      const source = readFileSync(full, "utf8");
      if (!/<Dialog\b/.test(source)) continue;
      found.push(full);
    }
  };
  walk(fileURLToPath(new URL(COMPONENTS_DIR, REPO_ROOT)));
  return found;
};

/**
 * The opening tag of every `<Dialog>`, gathered by brace/bracket depth.
 *
 * A naive `/<Dialog\b[^>]*>/` stops at the first `>` it sees, which lands inside
 * `sx={(theme) => ({ ... })}` and reports a correctly-labelled dialog as
 * unlabelled. The depth counter is what makes this check trustworthy.
 */
const dialogOpeningTags = (source: string): string[] => {
  const tags: string[] = [];
  const opener = /<Dialog(?=[\s>])/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(source)) !== null) {
    let depth = 0;
    let quote: string | null = null;
    for (let i = match.index; i < source.length; i += 1) {
      const char = source[i];
      if (quote) {
        if (char === "\\") {
          i += 1;
        } else if (char === quote) {
          quote = null;
        }
        continue;
      }
      if (char === '"' || char === "'" || char === "`") {
        quote = char;
      } else if (char === "{" || char === "(" || char === "[") {
        depth += 1;
      } else if (char === "}" || char === ")" || char === "]") {
        depth -= 1;
      } else if (char === ">" && depth === 0) {
        tags.push(source.slice(match.index, i + 1));
        break;
      }
    }
  }
  return tags;
};

/**
 * The source after each `<Dialog>` opening tag, up to the next one.
 *
 * A `DialogTitle` names the dialog it is a child of, nothing else, so "does
 * this file contain a title" is the wrong question: a file with one titled
 * dialog and a second, untitled one passed the earlier file-wide check. The
 * segment lets each dialog be asked about its own children instead.
 */
const dialogBodies = (source: string): string[] => {
  const starts: number[] = [];
  const opener = /<Dialog(?=[\s>])/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(source)) !== null) starts.push(match.index);
  return starts.map((start, index) =>
    source.slice(start, starts[index + 1] ?? source.length),
  );
};

/**
 * The element that carries `role="dialog"`, which is the one that needs the
 * name. MUI forwards `slotProps.paper` onto it; measured against a rendered
 * dialog rather than assumed, the role element came back with the label set.
 * A label on `slotProps.root` would not count.
 */
const namesItselfThroughPaperSlot = (tag: string): boolean =>
  /slotProps=\{\{[\s\S]*?paper:\s*\{[\s\S]*?aria-label/.test(tag);

describe("dialog accessible names", () => {
  it("gives every Dialog a name by one of the three routes", () => {
    const unnamed: string[] = [];
    for (const file of overlaySources()) {
      const source = readFileSync(file, "utf8");
      // Route 1 is a child, so it is scoped to the dialog that contains it. A
      // file-wide match would exempt every dialog in the file, so adding an
      // untitled second dialog to a file that already had a titled one passed
      // this test; the body slice keeps the check on the right dialog.
      const tags = dialogOpeningTags(source);
      const bodies = dialogBodies(source);
      tags.forEach((tag, index) => {
        const rendersTitle = /<DialogTitle(?:WithClose)?[\s>]/.test(
          bodies[index] ?? "",
        );
        if (/aria-labelledby=/.test(tag)) return; // route 2
        if (/aria-label=/.test(tag)) return; // route 3
        if (namesItselfThroughPaperSlot(tag)) return; // route 3, forwarded
        if (rendersTitle) return; // route 1, MUI wires it
        unnamed.push(
          `${relative(fileURLToPath(REPO_ROOT), file)} #${index + 1}`,
        );
      });
    }
    expect(unnamed).toEqual([]);
  });

  it("points every aria-labelledby at an id rendered inside the file", () => {
    // A dangling `aria-labelledby` is worse than none: the name resolves to an
    // empty string and the dialog announces as unnamed anyway, while the source
    // reads as if it were handled.
    const dangling: string[] = [];
    for (const file of overlaySources()) {
      const source = readFileSync(file, "utf8");
      for (const tag of dialogOpeningTags(source)) {
        const ref = /aria-labelledby=\{(\w+)\}/.exec(tag)?.[1];
        if (!ref) continue;
        // The id is assigned either to a literal element (`id={ref}`) or
        // threaded into a child component (`titleId={ref}`).
        const rendered = new RegExp(`(?:id|titleId)=\\{${ref}\\}`).test(source);
        if (!rendered) {
          dangling.push(`${relative(fileURLToPath(REPO_ROOT), file)} → ${ref}`);
        }
      }
    }
    expect(dangling).toEqual([]);
  });

  it("finds the dialogs it is meant to police", () => {
    // Guards against the walk silently matching nothing, which would make both
    // assertions above vacuously true.
    expect(overlaySources().length).toBeGreaterThan(25);
  });
});
