import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const archive = new URL(
  "../../docs/reviews/pr429-all-findings.md",
  import.meta.url,
);

// The archive uses fenced blocks and numbered level-three headings. Check those
// constructs directly, including the CommonMark rule that a closing fence must
// occupy its own line. This is not a general-purpose Markdown parser.
function hiddenFindings(markdown) {
  let fence = null;
  const hidden = [];
  for (const line of markdown.split("\n")) {
    const heading = /^### (\d+)\. /.exec(line);
    if (heading && fence) hidden.push(heading[1]);
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!marker) continue;
    if (!fence) {
      fence = marker[1];
    } else if (
      marker[1][0] === fence[0] &&
      marker[1].length >= fence.length &&
      /^\s*$/.test(marker[2])
    ) {
      fence = null;
    }
  }
  return { hidden, unclosed: fence !== null };
}

test("the historical review index renders each numbered finding as a heading", () => {
  const markdown = readFileSync(archive, "utf8");
  assert.deepEqual(hiddenFindings(markdown), { hidden: [], unclosed: false });

  const attachedFence = markdown.replace(
    " state.boundary.borrow().note_measured_origin();\n }\n```",
    " state.boundary.borrow().note_measured_origin();\n }```",
  );
  assert.notEqual(attachedFence, markdown);
  assert.ok(hiddenFindings(attachedFence).hidden.includes("4"));

  const unclosedSuggestion = markdown.replace(
    "/// negative width, because a negative size draws backwards on two backends.\n```",
    "/// negative width, because a negative size draws backwards on two backends.",
  );
  assert.notEqual(unclosedSuggestion, markdown);
  assert.ok(hiddenFindings(unclosedSuggestion).hidden.includes("85"));
});
