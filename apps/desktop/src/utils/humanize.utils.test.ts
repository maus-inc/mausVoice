import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { HUMANIZE_SKILL_TEXT, humanizeScrub } from "./humanize.utils";

describe("HUMANIZE_SKILL_TEXT", () => {
  it("stays byte-for-byte synchronized with the standalone prompt artifact", () => {
    const promptArtifact = readFileSync(
      new URL("../../../../scripts/prompts/humanize.txt", import.meta.url),
      "utf8",
    );
    const startMarker = "## Runtime skill (verbatim)";
    const endMarker = "## Expanded guidance";
    const start = promptArtifact.indexOf(startMarker);
    const end = promptArtifact.indexOf(endMarker);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const standalonePrompt = promptArtifact
      .slice(start + startMarker.length, end)
      .trim();
    expect(standalonePrompt).toBe(HUMANIZE_SKILL_TEXT);
  });
});

describe("humanizeScrub", () => {
  it("replaces em-dashes with commas", () => {
    expect(humanizeScrub("foo — bar")).toBe("foo, bar");
  });

  it("replaces 'delve' with 'explore'", () => {
    expect(humanizeScrub("let's delve into")).toBe("let's explore into");
  });

  it("replaces 'seamless' with 'smooth'", () => {
    expect(humanizeScrub("a seamless experience")).toBe("a smooth experience");
  });

  it("replaces 'unlock' with 'enable'", () => {
    expect(humanizeScrub("unlock your potential")).toBe(
      "enable your potential",
    );
  });

  it("replaces 'leveraging' with 'using'", () => {
    expect(humanizeScrub("leveraging AI")).toBe("using AI");
  });

  it("replaces 'utilize' with 'use'", () => {
    expect(humanizeScrub("utilize the tool")).toBe("use the tool");
  });

  it("replaces 'in order to' with 'to'", () => {
    expect(humanizeScrub("in order to work")).toBe("to work");
  });

  it("replaces 'a wide range of' with 'many'", () => {
    expect(humanizeScrub("a wide range of options")).toBe("many options");
  });

  it("removes verbose hedges", () => {
    expect(humanizeScrub("it is important to note that this works")).toBe(
      "this works",
    );
  });

  it("handles null/undefined input", () => {
    expect(humanizeScrub(null)).toBe("");
    expect(humanizeScrub(undefined)).toBe("");
    expect(humanizeScrub("")).toBe("");
  });

  it("normalizes whitespace", () => {
    const result = humanizeScrub("hello   world");
    expect(result).toBe("hello world");
  });

  it("applies multiple replacements", () => {
    const input =
      "It is important to note that leveraging cutting-edge AI will unlock a seamless experience — truly.";
    const result = humanizeScrub(input);
    expect(result.toLowerCase()).not.toContain("it is important to note that");
    expect(result).not.toContain("leveraging");
    expect(result).not.toContain("cutting-edge");
    expect(result).not.toContain("unlock");
    expect(result).not.toContain("seamless");
    expect(result).not.toContain("—");
  });

  it("does not alter clean text", () => {
    const input = "Hello world. This is fine text.";
    expect(humanizeScrub(input)).toBe(input);
  });
});

describe("humanizeScrub structure preservation", () => {
  it("leaves fenced code blocks byte-for-byte intact", () => {
    const code = [
      "```ts",
      "// unlock the mutex",
      "const ok = lock.unlock();  // keep  double   spaces",
      "",
      'const data = { "unlock": true };',
      "```",
    ].join("\n");
    const input = `Here is the fix:\n\n${code}\n\nDone.`;
    const result = humanizeScrub(input);
    expect(result).toContain(code);
    // Prose around the fence is still scrubbed.
    expect(result).not.toContain("\n\n\n");
  });

  it("leaves inline code spans intact while scrubbing surrounding prose", () => {
    const result = humanizeScrub(
      "Call `lock.unlock()` to unlock the semaphore — carefully.",
    );
    expect(result).toContain("`lock.unlock()`");
    expect(result).not.toContain("—");
    expect(result).toContain("to enable the semaphore");
  });

  it("preserves indentation and blank lines in fenced JSON", () => {
    const json = '{\n  "delve": 1,\n\n  "nested": {\n    "a": 2\n  }\n}';
    const result = humanizeScrub(`Response:\n\n\`\`\`json\n${json}\n\`\`\``);
    expect(result).toContain(json);
  });

  it("keeps standalone JSON byte-for-byte intact", () => {
    const json = '{\n  "unlock": "delve",\n  "spacing": "keep   this"\n}\n';
    expect(humanizeScrub(json)).toBe(json);
  });

  it("keeps GitHub-Flavored Markdown tables intact while scrubbing prose", () => {
    const table = [
      "| Status | Detail |",
      "| :--- | ---: |",
      "| unlock | delve   unchanged |",
    ].join("\n");
    const result = humanizeScrub(
      `Please utilize this table:\n\n${table}\n\nDone.`,
    );

    expect(result).toContain(table);
    expect(result).toContain("Please use this table:");
  });

  it("keeps paragraph breaks in plain prose", () => {
    const result = humanizeScrub("First paragraph.\n\nSecond paragraph.");
    expect(result).toBe("First paragraph.\n\nSecond paragraph.");
  });

  it("collapses horizontal runs but never newlines", () => {
    expect(humanizeScrub("hello   world\n\nnext   line")).toBe(
      "hello world\n\nnext line",
    );
  });

  it("preserves an unterminated fence as code to end of text", () => {
    const input = "Intro sentence.\n\n```\nunlock everything — as-is\n";
    expect(humanizeScrub(input)).toContain("unlock everything — as-is");
  });

  it("keeps fence-looking lines with info strings protected inside a block", () => {
    // A line like ```python inside an open fence is content, not a closing
    // fence: closing fences cannot carry info strings (CommonMark), and
    // splitting there would scrub the block interior as prose.
    const block = [
      "```",
      "An example fence starts with an info string:",
      "```python",
      "lock.unlock()    # keep   spacing",
      "```",
    ].join("\n");
    const input = `Use this:\n\n${block}\n\nDone.`;
    expect(humanizeScrub(input)).toBe(input);
  });

  it("keeps byte-identical structure across alternating prose and fences", () => {
    const input = [
      "First delve into prose.",
      "",
      "```ts",
      "const seamless = true;  // stay untouched",
      "```",
      "",
      "Then utilize this.",
    ].join("\n");
    expect(humanizeScrub(input)).toBe(
      [
        "First explore into prose.",
        "",
        "```ts",
        "const seamless = true;  // stay untouched",
        "```",
        "",
        "Then use this.",
      ].join("\n"),
    );
  });

  it("keeps prose punctuation structure across fence boundaries", () => {
    const input =
      "a seamless thing\n```\ncode — stays\n```\nanother delve plan";
    expect(humanizeScrub(input)).toBe(
      "a smooth thing\n```\ncode — stays\n```\nanother explore plan",
    );
  });

  it("closes fenced blocks under CRLF line endings", () => {
    const prose = "delve into this";
    const input = `Intro.\r\n\r\n\`\`\`ts\r\nconst a = 1;\r\n\`\`\`\r\n\r\n${prose}`;
    const result = humanizeScrub(input);
    // Post-fence prose must still be scrubbed, and the structure must not
    // collapse from fail-closed protection of the whole document.
    expect(result).toContain("const a = 1;");
    expect(result.endsWith("explore into this")).toBe(true);
  });

  it("preserves leading indentation (indented code blocks survive)", () => {
    expect(humanizeScrub("Intro:\n    indented code or list item")).toBe(
      "Intro:\n    indented code or list item",
    );
  });

  it("never merges prose across a newline through the em-dash rule", () => {
    expect(humanizeScrub("Intro —\n- bullet")).toBe("Intro,\n- bullet");
  });

  it("scrubs prose on both sides of a fenced block", () => {
    const input = "delve in\n\n```\ncode — stays\n```\n\nutilize this";
    const result = humanizeScrub(input);
    expect(result.startsWith("explore in")).toBe(true);
    expect(result).toContain("code — stays");
    expect(result.endsWith("use this")).toBe(true);
  });
});

describe("humanizeScrub slop-word variants", () => {
  it("handles 'utilize' inflections case-insensitively", () => {
    expect(humanizeScrub("Utilizes the tool")).toBe("uses the tool");
    expect(humanizeScrub("UTILIZED the tool")).toBe("used the tool");
    expect(humanizeScrub("utilizing the tool")).toBe("using the tool");
    expect(humanizeScrub("Utilize the tool")).toBe("use the tool");
  });

  it("leaves banned words inside indented code blocks untouched", () => {
    const input =
      "Here is Python code:\n\n    def test():\n        unlock = delve_into()\n        return unlock\n\nDone.";
    const result = humanizeScrub(input);
    expect(result).toContain(
      "    def test():\n        unlock = delve_into()\n        return unlock",
    );
  });

  it("leaves en-dashes (range separators) untouched", () => {
    // En-dash (U+2013) is a legitimate range/compound separator, not AI slop.
    expect(humanizeScrub("1–3 sentences")).toBe("1–3 sentences");
  });
});

describe("a single-column table", () => {
  it("is preserved verbatim instead of being scrubbed as prose", () => {
    const table = ["| Word |", "| --- |", "| utilize |"].join("\n");
    const result = humanizeScrub(`Before.\n\n${table}\n\nAfter.`);
    expect(result).toContain(table);
  });

  it("is not read from a lone pipe, which GFM rejects as a header", () => {
    // `|` alone carries no cell, so the block is not a table and the prose below
    // it is scrubbed like any other text.
    const result = humanizeScrub(["|", "| --- |", "| utilize |"].join("\n"));
    expect(result).toContain("use");
    expect(result).not.toContain("utilize");
  });

  it("keeps `||` as one explicitly empty cell", () => {
    const table = ["||", "| --- |", "| utilize |"].join("\n");
    expect(humanizeScrub(table)).toContain(table);
  });
});

describe("indented code that looks like a quoted table", () => {
  it("keeps the whole code block, including the line below the rows", () => {
    // A four-space indent is code before it is a table, so the block stays whole and
    // the line after the pipe rows is never scrubbed.
    const code = [
      "    > | A | B |",
      "    > | --- | --- |",
      "    unlock()",
    ].join("\n");
    const result = humanizeScrub(code);
    expect(result).not.toContain("enable()");
    expect(result).toContain("    > | --- | --- |\n    unlock()");
  });
});

describe("a header and delimiter in different containers", () => {
  it("is scrubbed, because the delimiter opens a blockquote of its own", () => {
    const notATable = ["| utilize | Detail |", "> | --- | --- |"].join("\n");
    const result = humanizeScrub(notATable);
    expect(result).toContain("use");
    expect(result).not.toContain("utilize");
  });
});

describe("a heading that holds a pipe", () => {
  it("is scrubbed, because a heading cannot open a table", () => {
    const notATable = ["# utilize | Detail", "| --- | --- |"].join("\n");
    const result = humanizeScrub(notATable);
    expect(result).toContain("use | Detail");
    expect(result).not.toContain("utilize");
  });

  it("is scrubbed inside a blockquote too", () => {
    const notATable = ["> # utilize | Detail", "> | --- | --- |"].join("\n");
    const result = humanizeScrub(notATable);
    expect(result).toContain("use | Detail");
  });

  it("leaves a real table under the heading intact", () => {
    const table = ["| utilize | Detail |", "| --- | --- |"].join("\n");
    expect(humanizeScrub(`# Title\n\n${table}`)).toContain(table);
  });
});

describe("a delimiter indented four spaces", () => {
  it("is scrubbed, because four spaces open an indented code block", () => {
    const notATable = ["| utilize |", "    | --- |"].join("\n");
    const result = humanizeScrub(notATable);
    expect(result).toContain("| use |");
    expect(result).not.toContain("utilize");
  });

  it("keeps a table whose delimiter is indented three spaces", () => {
    const table = ["| utilize |", "   | --- |"].join("\n");
    expect(humanizeScrub(table)).toContain(table);
  });

  it("is scrubbed inside a blockquote too", () => {
    // The quote marker is not indentation, so the delimiter sits four columns past the
    // header inside the quote, where GFM draws an indented code block instead of a table.
    const notATable = ["> | utilize |", ">     | --- |"].join("\n");
    const result = humanizeScrub(notATable);
    expect(result).toContain("| use |");
    expect(result).not.toContain("utilize");
  });

  it("keeps a table indented as a list item continuation", () => {
    const table = ["- item", "    | utilize |", "    | --- |"].join("\n");
    expect(humanizeScrub(table)).toContain(table);
  });

  it("keeps a table a list item opens, with an indented delimiter", () => {
    // The list marker sets the content column, so the delimiter two columns past it
    // continues the same block even though its raw indent is four.
    const table = ["- | utilize |", "    | --- |"].join("\n");
    expect(humanizeScrub(table)).toContain(table);
  });
});

describe("a table body row that opens a list", () => {
  it("ends the table, because a cell cannot hold a list", () => {
    const result = humanizeScrub(
      ["> | Word | Detail |", "> | --- | --- |", "> - utilize | this"].join(
        "\n",
      ),
    );
    expect(result).toContain("> | Word | Detail |");
    expect(result).toContain("> - use | this");
  });
});

describe("a header whose first cell starts with a non-breaking space", () => {
  it("keeps three cells, because the character is content and not indent", () => {
    const table = [
      "\u00a0| utilize | Detail |",
      "| --- | --- | --- |",
      "| value | x | y |",
    ].join("\n");
    const result = humanizeScrub(`Before.\n\n${table}\n\nAfter.`);
    expect(result).toContain(table);
  });

  it("drops the table for an ASCII space, which is spacing and not a cell", () => {
    const table = [
      " | utilize | Detail |",
      "| --- | --- | --- |",
      "| value | x | y |",
    ].join("\n");
    const result = humanizeScrub(`Before.\n\n${table}\n\nAfter.`);
    expect(result).toContain("use");
    expect(result).not.toContain("utilize");
  });
});

describe("a delimiter cell that starts with a non-breaking space", () => {
  it("is scrubbed, because GFM does not accept the character as spacing", () => {
    const notATable = ["| utilize |", "| \u00a0--- |"].join("\n");
    const result = humanizeScrub(notATable);
    expect(result).not.toContain(notATable);
    expect(result).toContain("use");
  });

  it("still accepts the same delimiter surrounded by ASCII spaces", () => {
    const table = ["| utilize |", "|  ---  |"].join("\n");
    expect(humanizeScrub(table)).toContain(table);
  });
});

describe("a table row with a long internal run of spaces", () => {
  it("parses in linear time rather than backtracking on every offset", () => {
    const row = `|${" ".repeat(40000)}| utilize |`;
    const table = [row, "| --- | --- |", "| value | x |"].join("\n");
    const started = Date.now();
    expect(humanizeScrub(table)).toContain(table);
    // The anchored end trim this replaces took about 310 ms per call at 16,000
    // spaces and quadrupled with each doubling, so the old code needs seconds
    // here while the index walk needs under a millisecond.
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("a header and delimiter with different cell counts", () => {
  it("is scrubbed as prose, because GFM does not draw it as a table", () => {
    const notATable = ["Use | utilize", "| --- |"].join("\n");
    const result = humanizeScrub(notATable);
    expect(result).not.toContain(notATable);
    expect(result).toContain("Use | use");
  });
});

describe("a table whose cell holds an escaped pipe", () => {
  it("is preserved verbatim, because the escaped pipe is not a separator", () => {
    const table = ["| a \\| b | c |", "| --- | --- |", "| utilize | x |"].join(
      "\n",
    );
    const result = humanizeScrub(`Before.\n\n${table}\n\nAfter.`);
    expect(result).toContain(table);
  });
});

describe("a table inside another block", () => {
  it("is preserved in a list item, where the marker is not a cell", () => {
    const table = [
      "- | utilize | Detail |",
      "  | --- | --- |",
      "  | value | x |",
    ].join("\n");
    const result = humanizeScrub(`Before.\n\n${table}\n\nAfter.`);
    expect(result).toContain(table);
  });

  it("is preserved in a blockquote", () => {
    const table = [
      "> | utilize | Detail |",
      "> | --- | --- |",
      "> | value | x |",
    ].join("\n");
    const result = humanizeScrub(`Before.\n\n${table}\n\nAfter.`);
    expect(result).toContain(table);
  });

  it("is not protected past the end of the blockquote", () => {
    // GFM ends a quoted table at the first line that drops the marker, so an unquoted
    // line is prose even when it holds a pipe.
    const result = humanizeScrub(
      "> | Word | Detail |\n> | --- | --- |\nutilize | this",
    );
    expect(result).toContain("> | Word | Detail |");
    expect(result).toContain("use | this");
  });

  it("is not protected when the delimiter opens the next list item", () => {
    // Two list items are not a table. The delimiter row carries its own marker, so it
    // cannot continue the header's item, and the prose in both rows is scrubbed.
    const result = humanizeScrub("- utilize | Detail\n- --- | ---");
    expect(result).toContain("- use | Detail");
    expect(result).toContain("- --- | ---");
  });

  it("is preserved when a quote and a list item both prefix the rows", () => {
    const table = [
      "> - | utilize | Detail |",
      ">   | --- | --- |",
      ">   | value | x |",
    ].join("\n");
    const result = humanizeScrub(`Before.\n\n${table}\n\nAfter.`);
    expect(result).toContain(table);
  });
});
