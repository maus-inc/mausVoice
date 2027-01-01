import { describe, expect, it } from "vitest";
import {
  findProhibitedProductionDash,
  scanLocaleCatalog,
  scanSourceDashes,
  scanSourceText,
} from "./ui-lint.mjs";

describe("ui-lint production dash guardrails", () => {
  it("flags em dashes, horizontal bars, HTML dash entities, and non-range en dashes", () => {
    expect(
      findProhibitedProductionDash(
        "Imported from Voquill \u2014 action needed",
      ),
    ).toBe("\u2014");
    expect(findProhibitedProductionDash("Status \u2015 failed")).toBe("\u2015");
    expect(findProhibitedProductionDash("Copy &mdash; now")).toBe("&mdash;");
    expect(findProhibitedProductionDash("Copy &ndash; now")).toBe("&ndash;");
    expect(findProhibitedProductionDash("Copy &#8212; now")).toBe("&#8212;");
    expect(findProhibitedProductionDash("Copy &#x2014; now")).toBe("&#x2014;");
    expect(findProhibitedProductionDash("Clause \u2013 separator")).toBe(
      "\u2013",
    );
    expect(findProhibitedProductionDash("\u2013 leading en dash")).toBe(
      "\u2013",
    );
  });

  it("allows standard hyphens and compact numeric ranges", () => {
    expect(findProhibitedProductionDash("1\u20133 sentences")).toBeNull();
    expect(findProhibitedProductionDash("Re-enter API key")).toBeNull();
    expect(
      findProhibitedProductionDash("Imported from Voquill. Action needed."),
    ).toBeNull();
  });

  it("catches prohibited dashes in string literals, unicode escapes, template literals, and JSX text", () => {
    const tsx = `
      export const Demo = ({ name }: { name: string }) => (
        <div>
          <FormattedMessage defaultMessage="Imported \u2014 skipped" />
          <FormattedMessage defaultMessage={"Escaped \\u2014 dash"} />
          <FormattedMessage defaultMessage="Entity &mdash; dash" />
          <span>{\`Status \u2013 \${name}\`}</span>
          <p>Inline &mdash; entity</p>
        </div>
      );
    `;
    const issues = scanSourceDashes("components/Demo.tsx", tsx);
    expect(issues).toHaveLength(5);
    for (const issue of issues) {
      expect(issue).toContain("prohibited dash");
    }
  });

  it("ignores comments, regex literals, and FormattedMessage translator descriptions", () => {
    const tsx = `
      // Comment with an em dash \u2014 allowed
      /* Block comment \u2014 allowed */
      export const clean = (s: string) => s.replace(/[-\u2013\u2014]+/g, "");
      export const View = () => (
        <div>
          {/* JSX comment \u2014 allowed */}
          <FormattedMessage
            defaultMessage="1\u20133 sentences"
            description="Translator note \u2014 never rendered"
          />
          <FormattedMessage
            defaultMessage="Expression description"
            description={"Translator \u2014 expression note"}
          />
          <FormattedMessage
            defaultMessage="Template description"
            description={\`Translator \u2014 template note\`}
          />
        </div>
      );
    `;
    expect(scanSourceDashes("components/Clean.tsx", tsx)).toEqual([]);
  });

  it("catches prohibited dashes in locale catalog messages", () => {
    const issues = scanLocaleCatalog("i18n/locales/en.json", {
      ok_range: "1\u20133 sentences",
      bad_em: "Imported \u2014 action needed",
      bad_en: "Dangerous \u2013 commands run as you",
    });
    expect(issues).toHaveLength(2);
    expect(issues[0]).toContain("bad_em");
    expect(issues[1]).toContain("bad_en");
  });
});

describe("ui-lint overlay layer guardrails", () => {
  it("flags a raw layer that can land on the wrong side of the title bar", () => {
    expect(
      scanSourceText("components/demo.tsx", "sx={{ zIndex: 9999 }}"),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 9999, name a rung in styles/layers.ts",
    ]);
    expect(scanSourceText("styles/demo.css", "z-index: 1400;")).toEqual([
      "styles/demo.css: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
  });

  it("ignores a raw layer named in a comment", () => {
    expect(
      scanSourceText("components/demo.tsx", "// zIndex: 1400 stays a comment"),
    ).toEqual([]);
    expect(
      scanSourceText(
        "components/demo.tsx",
        "/* z-index: 1400 */\nconst demo = 1;",
      ),
    ).toEqual([]);
    expect(
      scanSourceText(
        "components/demo.tsx",
        "// zIndex: 1400 stays a comment\nsx={{ zIndex: 1400 }}",
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
  });

  it("keeps code that only looks like a comment", () => {
    // A regex literal holding a block-comment opener must not swallow the file.
    expect(
      scanSourceText(
        "components/demo.tsx",
        "const opener = /\\/\\*x/; sx={{ zIndex: 1400 }}",
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    // `//` is not a comment in CSS, so an unquoted URL keeps its text and a
    // layer after it is still read.
    expect(
      scanSourceText("styles/demo.css", ".a { background: url(//cdn/x.png) }"),
    ).toEqual([]);
    expect(
      scanSourceText(
        "styles/demo.css",
        ".a { background: url(//cdn/x.png); z-index: 1400 }",
      ),
    ).toEqual([
      "styles/demo.css: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    // A quote holding a comment opener is a value, not the start of a comment.
    expect(
      scanSourceText("styles/demo.css", '.a { content: "/*"; z-index: 1400 }'),
    ).toEqual([
      "styles/demo.css: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    expect(
      scanSourceText(
        "styles/demo.css",
        "/* z-index: 1400 */ .a { color: red }",
      ),
    ).toEqual([]);
  });

  it("flags a raw layer however its key and value are quoted", () => {
    for (const source of [
      'sx={{ zIndex: "1400" }}',
      'sx={{ "zIndex": 1400 }}',
      "sx={{ 'zIndex': '1400' }}",
      'style={{ "z-index": "1400" }}',
    ]) {
      expect(scanSourceText("components/demo.tsx", source)).toEqual([
        "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
      ]);
    }
  });

  it("reads a layer at its value, not as a run of digits", () => {
    expect(scanSourceText("components/demo.tsx", "zIndex: 1_400")).toEqual([
      "components/demo.tsx: raw overlay layer 1_400, name a rung in styles/layers.ts",
    ]);
    expect(scanSourceText("components/demo.tsx", "zIndex: 1e3")).toEqual([
      "components/demo.tsx: raw overlay layer 1e3, name a rung in styles/layers.ts",
    ]);
    expect(scanSourceText("components/demo.tsx", "zIndex: 999")).toEqual([]);
    expect(scanSourceText("components/demo.tsx", "zIndex: 1000")).toEqual([
      "components/demo.tsx: raw overlay layer 1000, name a rung in styles/layers.ts",
    ]);
    expect(
      scanSourceText("components/demo.tsx", "zIndex: LAYERS.popover"),
    ).toEqual([]);
  });

  it("reads every numeric form JavaScript accepts", () => {
    for (const [source, literal] of [
      ["zIndex: 0x3e8", "0x3e8"],
      ["zIndex: 0b1111101000", "0b1111101000"],
      ["zIndex: 0o1750", "0o1750"],
      ["zIndex: .5e4", ".5e4"],
      ["zIndex: 5_000", "5_000"],
    ]) {
      expect(scanSourceText("components/demo.tsx", source)).toEqual([
        `components/demo.tsx: raw overlay layer ${literal}, name a rung in styles/layers.ts`,
      ]);
    }
    expect(scanSourceText("components/demo.tsx", "zIndex: 0x3e7")).toEqual([]);
  });

  it("flags a layer assigned through the style object", () => {
    expect(
      scanSourceText("components/demo.tsx", "el.style.zIndex = 1400"),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    expect(
      scanSourceText("components/demo.tsx", 'el.style.zIndex = "1400"'),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    expect(
      scanSourceText("components/demo.tsx", "el.style.zIndex = LAYERS.popover"),
    ).toEqual([]);
    expect(
      scanSourceText("components/demo.tsx", "if (a.zIndex === 1400) return"),
    ).toEqual([]);
  });

  it("ignores a layer spelled out inside a string", () => {
    expect(
      scanSourceText("components/demo.tsx", 'const example = "zIndex: 1400";'),
    ).toEqual([]);
    expect(
      scanSourceText("components/demo.tsx", "const example = `z-index: 1400`;"),
    ).toEqual([]);
    expect(
      scanSourceText(
        "components/demo.tsx",
        'const example = "zIndex: 1400"; sx={{ zIndex: 1400 }}',
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
  });

  it("scans a layer that reaches the DOM through a string", () => {
    // The literal chunks of a template are inert, but a substitution is code.
    expect(
      scanSourceText(
        "components/demo.tsx",
        "const example = `zIndex: ${{ zIndex: 1400 }}`;",
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    expect(
      scanSourceText(
        "components/demo.tsx",
        'el.style.cssText = "z-index: 1400";',
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    expect(
      scanSourceText(
        "components/demo.tsx",
        'el.setAttribute("style", "z-index: 1400");',
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    // Parentheses and assertions do not change where the string lands.
    expect(
      scanSourceText(
        "components/demo.tsx",
        'el.style.cssText = ("z-index: 1400");',
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    expect(
      scanSourceText(
        "components/demo.tsx",
        'el.style.cssText = ("z-index: 1400" as string);',
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    // A template handed to the DOM is all style text, so a layer inside one of
    // its substitutions is read too.
    expect(
      scanSourceText(
        "components/demo.tsx",
        'el.style.cssText = `${"z-index: 1400"}`;',
      ),
    ).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
    // A string that is not handed to the DOM stays inert.
    expect(
      scanSourceText(
        "components/demo.tsx",
        'const example = "z-index: 1400"; el.title = example;',
      ),
    ).toEqual([]);
  });

  it("reads a property name, not a suffix that ends in one", () => {
    expect(scanSourceText("components/demo.tsx", "maxZIndex: 1400")).toEqual(
      [],
    );
    expect(scanSourceText("components/demo.tsx", "minZIndex: 1400")).toEqual(
      [],
    );
    expect(scanSourceText("components/demo.tsx", "{ zIndex: 1400 }")).toEqual([
      "components/demo.tsx: raw overlay layer 1400, name a rung in styles/layers.ts",
    ]);
  });

  it("leaves in-page stacking and named rungs alone", () => {
    expect(scanSourceText("components/demo.tsx", "sx={{ zIndex: 3 }}")).toEqual(
      [],
    );
    expect(
      scanSourceText("components/demo.tsx", "zIndex: LAYERS.popover"),
    ).toEqual([]);
    expect(scanSourceText("styles/layers.ts", "titleBar: 1310,")).toEqual([]);
  });

  it("exempts the overlay that has to outlive a broken stylesheet", () => {
    expect(
      scanSourceText(
        "utils/global-error-overlay.utils.ts",
        "zIndex: 2147483647",
      ),
    ).toEqual([]);
  });
});
