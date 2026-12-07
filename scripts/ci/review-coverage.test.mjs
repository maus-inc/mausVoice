import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, test } from "node:test";

import {
  coverage,
  openFindings,
  shouldFail,
  verdictOf,
} from "./review-coverage.mjs";

const me = "a-human";

/** One root comment by a bot, optionally with replies. */
function root(id, author, createdAt, extra = {}) {
  return {
    id,
    in_reply_to_id: null,
    user: { login: author },
    created_at: createdAt,
    body: extra.body ?? `finding ${id}`,
    path: extra.path ?? "src/thing.rs",
    line: extra.line ?? 10,
  };
}

function reply(id, answers, author, createdAt, body = "reply") {
  return {
    id,
    in_reply_to_id: answers,
    user: { login: author },
    created_at: createdAt,
    body,
    path: "src/thing.rs",
    line: 10,
  };
}

test("a root comment with no reply is open", () => {
  const report = coverage({
    comments: [root(1, "bot[bot]", "2026-01-01T00:00:00Z")],
    reviews: [],
    me,
  });
  assert.equal(report.unanswered.length, 1);
  assert.equal(report.unanswered[0].id, 1);
});

test("a root comment the other side answered is closed", () => {
  const report = coverage({
    comments: [
      root(1, "bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, me, "2026-01-02T00:00:00Z"),
    ],
    reviews: [],
    me,
  });
  assert.equal(report.unanswered.length, 0);
  assert.equal(report.pushback.length, 0);
});

test("the author's own root comment is not a finding", () => {
  const report = coverage({
    comments: [root(1, me, "2026-01-01T00:00:00Z")],
    reviews: [],
    me,
  });
  assert.equal(report.unanswered.length, 0);
});

test("a resolved thread whose last word is pushback is reported", () => {
  // The case a resolved-thread count misses entirely: the bot replied to the fix and the
  // thread was never reopened, so `isResolved` would still say true.
  const report = coverage({
    comments: [
      root(1, "bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, me, "2026-01-02T00:00:00Z", "fixed in abc123"),
      reply(
        3,
        1,
        "bot[bot]",
        "2026-01-03T00:00:00Z",
        "not marking as addressed",
      ),
    ],
    reviews: [],
    me,
  });
  assert.equal(report.unanswered.length, 0, "the finding was answered");
  assert.equal(
    report.pushback.length,
    1,
    "but the last word is a disagreement",
  );
  assert.equal(report.pushback[0].id, 3);
  assert.equal(report.pushback[0].answers, 1);
  // The verdict, not just the row. Without this the fixture passed while the
  // object-free "not marking as addressed" classified as `comment`, because the
  // rejection pattern required `this`, `the finding` or `it` between the two words.
  assert.equal(
    report.pushback[0].kind,
    "disagrees",
    "a rejection phrased without an object is still a rejection",
  );
});

test("a resolution hand-off does not neutralise an explicit disagreement", () => {
  // Both halves match: the writer disagrees *and* hands resolution off. Only the
  // ambiguous "I did not make the fix" is disarmed by a hand-off.
  const report = coverage({
    comments: [
      root(1, "bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, me, "2026-01-02T00:00:00Z", "fixed in abc123"),
      reply(
        3,
        1,
        "bot[bot]",
        "2026-01-03T00:00:00Z",
        "The finding remains. I will leave thread resolution to a maintainer.",
      ),
    ],
    reviews: [],
    me,
  });
  assert.equal(report.pushback.length, 1);
  assert.equal(
    report.pushback[0].kind,
    "disagrees",
    "handing off resolution is not agreeing with the fix",
  );
});

test("a neutral follow-up does not bury the disagreement before it", () => {
  // The rejection is not the last comment. Reading only `thread.at(-1)` returned
  // `comment` for the neutral one and the gate passed with it unanswered.
  const report = coverage({
    comments: [
      root(1, "bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, me, "2026-01-02T00:00:00Z", "fixed in abc123"),
      reply(3, 1, "bot[bot]", "2026-01-03T00:00:00Z", "The finding remains."),
      reply(
        4,
        1,
        "other-bot[bot]",
        "2026-01-04T00:00:00Z",
        "Additional analysis attached.",
      ),
    ],
    reviews: [],
    me,
  });
  assert.equal(report.pushback.length, 1);
  assert.equal(
    report.pushback[0].kind,
    "disagrees",
    "the disagreement stands until a human answers it again",
  );
});

test("the CLI runs when it is the entry point", () => {
  // The guard used to build `file://${process.argv[1]}`, which is not the module URL
  // on Windows (nor on POSIX for a path a URL encodes), so `main()` never ran: the
  // script exited 0 without fetching anything and `--max-open` passed on a PR with
  // every finding open. `node --test` imports this file, so a broken guard is silent
  // here unless it is asserted directly.
  const source = readFileSync(
    new URL("./review-coverage.mjs", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /if \(import\.meta\.url === pathToFileURL\(process\.argv\[1\]\)\.href\) main\(\);/,
  );
  assert.doesNotMatch(source, /file:\/\/\$\{process\.argv\[1\]\}/);
});

test("a later human answer closes an earlier disagreement", () => {
  // The other side of the slice: it starts *after* the latest human answer, so a
  // human who answers the pushback ends it.
  const report = coverage({
    comments: [
      root(1, "bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, me, "2026-01-02T00:00:00Z", "fixed in abc123"),
      reply(3, 1, "bot[bot]", "2026-01-03T00:00:00Z", "The finding remains."),
      reply(4, 1, me, "2026-01-04T00:00:00Z", "fixed properly in def456"),
    ],
    reviews: [],
    me,
  });
  assert.equal(report.pushback.length, 0, "the latest word is the human's");
});

test("pushback before the answer is not pushback", () => {
  // Order matters. A bot that replied first and was answered second is closed.
  const report = coverage({
    comments: [
      root(1, "bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, "bot[bot]", "2026-01-02T00:00:00Z", "more detail"),
      reply(3, 1, me, "2026-01-03T00:00:00Z", "fixed"),
    ],
    reviews: [],
    me,
  });
  assert.equal(report.pushback.length, 0);
});

test("a review body is a separate surface from the threads", () => {
  // A finding with no inline thread lives only here, which is how two nitpicks survived a
  // pass that reported everything closed.
  const report = coverage({
    comments: [],
    reviews: [
      {
        id: 9,
        user: { login: "bot[bot]" },
        submitted_at: "2026-01-04T00:00:00Z",
        body: "Bound the settle loop so a regression fails the test.\n\n<details><summary>Analysis chain</summary>reasoning</details>",
      },
      {
        id: 10,
        user: { login: me },
        submitted_at: "2026-01-04T00:00:00Z",
        body: "my reply",
      },
      {
        id: 11,
        user: { login: "bot[bot]" },
        submitted_at: "2026-01-04T00:00:00Z",
        body: "   ",
      },
    ],
    me,
  });
  assert.equal(
    report.reviewBodies.length,
    1,
    "only the non-empty review by somebody else",
  );
  assert.equal(report.reviewBodies[0].id, 9);
  assert.match(report.reviewBodies[0].excerpt, /Bound the settle loop/);
  // The fold holds the reasoning, so it must not be what the excerpt quotes.
  assert.doesNotMatch(
    report.reviewBodies[0].excerpt,
    /reasoning|Analysis chain/,
  );
});

test("a reply by the finding's own author does not count as an answer", () => {
  // A bot adding a note to its own finding is not a resolution. Only the login running the
  // loop owes an answer, so this finding stays open even though it has a reply.
  const report = coverage({
    comments: [
      root(1, "bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, "bot[bot]", "2026-01-02T00:00:00Z"),
    ],
    reviews: [],
    me,
  });
  assert.equal(
    report.unanswered.length,
    1,
    "a bot talking to itself does not close its own finding",
  );
  assert.equal(
    report.pushback.length,
    0,
    "nobody answered it, so there is nothing to push back on",
  );
});

test("another bot replying does not close a finding either", () => {
  const report = coverage({
    comments: [
      root(1, "one-bot[bot]", "2026-01-01T00:00:00Z"),
      reply(2, 1, "another-bot[bot]", "2026-01-02T00:00:00Z"),
    ],
    reviews: [],
    me,
  });
  assert.equal(report.unanswered.length, 1);
});

// The distinction this file exists for, in the form it actually arrived: reviewers who
// were satisfied wrote "I am leaving thread resolution to a maintainer", which reads as
// the last word and is not a disagreement. The first version counted all eight.
describe("verdictOf separates deference from disagreement", () => {
  it("does not read a resolution hand-off as pushback", () => {
    assert.equal(
      verdictOf(
        "Thanks. The current macOS code preserves click-only presses. Per repository guidance, I'm leaving thread resolution to the person who fixed it.",
      ),
      "comment",
    );
    assert.equal(
      verdictOf(
        "The code now skips corner-only candidates. I did not make the fix, so I will leave resolution to a maintainer.",
      ),
      "comment",
    );
  });

  it("still reads a correction as disagreement, even after thanks", () => {
    assert.equal(
      verdictOf(
        "Thanks. The reported change is present, but the finding remains.",
      ),
      "disagrees",
    );
    assert.equal(
      verdictOf(
        "You are right that the test covers the case. The finding therefore remains valid.",
      ),
      "disagrees",
    );
  });

  it("does not treat an absolute report as agreement", () => {
    // "verified" alone used to match, which read a reviewer's own check as a sign-off.
    assert.equal(
      verdictOf("I verified that the finding remains."),
      "disagrees",
    );
  });
});

describe("the exit-code decision", () => {
  // The live PR has nothing open, so a run against it cannot tell a working
  // `shouldFail` from one that always says no. These fixtures are the gate's
  // evidence; the live run is only its input.
  const report = (unanswered, kinds) => ({
    unanswered: Array.from({ length: unanswered }, () => ({})),
    pushback: kinds.map((kind) => ({ kind })),
  });

  it("counts unanswered roots and rejected answers, and nothing else", () => {
    assert.equal(openFindings(report(0, [])), 0);
    assert.equal(openFindings(report(2, [])), 2);
    // A disagreement is open even though it was answered: the answer was refused.
    assert.equal(openFindings(report(0, ["disagrees"])), 1);
    // Agreement and inconclusive are closed.
    assert.equal(openFindings(report(0, ["agrees", "comment"])), 0);
    assert.equal(
      openFindings(report(1, ["agrees", "disagrees", "comment"])),
      2,
    );
  });

  it("fails when an open finding exceeds the allowance, including zero", () => {
    assert.equal(shouldFail(report(0, []), 0), false, "nothing open must pass");
    assert.equal(shouldFail(report(1, []), 0), true, "one open must fail");
    assert.equal(shouldFail(report(0, ["disagrees"]), 0), true);
    assert.equal(
      shouldFail(report(3, []), 3),
      false,
      "equal to the cap passes",
    );
    assert.equal(shouldFail(report(4, []), 3), true);
  });
});

describe("counting threads whose parent a force push discarded", () => {
  it("does not count an orphaned reply as a finding", () => {
    // `in_reply_to_id` is null on a reply whose parent was discarded by a force
    // push. Both comments share the anchor, and the second opens like an answer.
    const comments = [
      {
        id: 1,
        body: "**WARNING:** the probe uses the probe point alone",
        user: { login: "codeant-ai[bot]" },
        path: "src/a.rs",
        line: 10,
      },
      {
        id: 2,
        body: "Thanks, that is fixed in 1234abc.",
        user: { login: "Owie6789" },
        path: "src/a.rs",
        line: 10,
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(report.roots, 1, "the orphan is a reply, not a finding");
    assert.equal(report.orphanReplies, 1, "the fold is reported, not silent");
    assert.equal(
      report.unanswered.length,
      1,
      "the root it answers is still a finding",
    );
  });

  it("keeps findings from different reviewers on one line", () => {
    // Two bots reporting unrelated problems against one line is normal on this
    // PR. Merging those would hide a finding, which is the failure this guard is
    // meant to prevent, so only reply-shaped text is folded.
    const comments = [
      {
        id: 3,
        body: "**SUGGESTION:** redundant shell rejection",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/a.rs",
        line: 20,
      },
      {
        id: 4,
        body: "**WARNING:** `WindowFromPoint` returns the pill's own window",
        user: { login: "codeant-ai[bot]" },
        path: "src/a.rs",
        line: 20,
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(report.roots, 2, "two findings stay two findings");
    assert.equal(report.unanswered.length, 2);
  });

  it("keeps a distinct finding that merely shares an opening", () => {
    // Same first forty characters, same line -- different findings. These used to be
    // folded by the prefix test, and the second one then had no answer while the
    // report still said zero open findings.
    const comments = [
      {
        id: 5,
        body: "**WARNING:** the clip region leaks a reference",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/b.rs",
        line: 30,
      },
      {
        id: 6,
        body: "**WARNING:** the clip region leaks a reference on the layer pop",
        user: { login: "cubic-dev-ai[bot]" },
        path: "src/b.rs",
        line: 30,
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(report.roots, 2, "two findings, so two roots");
    assert.equal(report.orphanReplies, 0, "neither is a reply");
    assert.equal(
      report.unanswered.length,
      2,
      "answering one must not close the other",
    );
  });

  it("folds a finding repeated word for word", () => {
    // The case the fold exists for: a re-post whose first line is the same report.
    const comments = [
      {
        id: 5,
        body: "**WARNING:** the clip region leaks a reference",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/b.rs",
        line: 30,
      },
      {
        id: 6,
        body: "**WARNING:** the clip region leaks a reference",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/b.rs",
        line: 30,
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(report.roots, 1, "the repeat is the same finding");
    assert.equal(report.orphanReplies, 1, "and the fold is reported");
  });

  it("takes the earliest comment as the head, not the first one listed", () => {
    // The API does not promise an order within an anchor. If a reply arrives
    // first in the payload it must not become the head, or the finding it answers
    // is folded into it and the finding disappears from the count.
    const comments = [
      {
        id: 7,
        body: "Thanks, that is fixed.",
        user: { login: "Owie6789" },
        path: "src/c.rs",
        line: 40,
        created_at: "2026-12-06T10:00:00Z",
      },
      {
        id: 8,
        body: "**WARNING:** the layer is never popped",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/c.rs",
        line: 40,
        created_at: "2026-12-05T09:00:00Z",
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(
      report.roots,
      1,
      "the finding is the root, the thanks is folded",
    );
    assert.equal(report.unanswered.length, 1, "and it still needs an answer");
    assert.equal(
      report.unanswered[0].id,
      8,
      "the root is the earlier comment, not the first in the list",
    );
  });

  it("gives each file-level comment its own anchor", () => {
    // Two comments with no line on the same file are not a thread. Sharing one
    // anchor - however it is spelled - lets the second be folded as a reply to the
    // first, which would hide it.
    const comments = [
      {
        id: 11,
        body: "**WARNING:** the module doc is stale",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/e.rs",
        line: null,
        original_line: null,
        created_at: "2026-12-05T08:00:00Z",
      },
      {
        // Reply-shaped, and it is the case that matters: with one shared anchor
        // this reads as an answer to `11` and disappears from the count.
        id: 12,
        body: "Thanks, that is fixed.",
        user: { login: "Owie6789" },
        path: "src/e.rs",
        line: null,
        original_line: null,
        created_at: "2026-12-06T08:00:00Z",
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(report.roots, 2, "neither is a reply to the other");
    assert.equal(report.orphanReplies, 0);
  });

  it("does not fold a finding that opens with a negation", () => {
    // "I did not" is how a reviewer says the fix is still wrong. Folding that as
    // an answer would close a finding on the strength of the word "I".
    const comments = [
      {
        id: 9,
        body: "**WARNING:** the probe uses the probe point alone",
        user: { login: "codeant-ai[bot]" },
        path: "src/d.rs",
        line: 50,
        created_at: "2026-12-05T08:00:00Z",
      },
      {
        id: 10,
        body: "I did not find the guard in the current tree.",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/d.rs",
        line: 50,
        created_at: "2026-12-06T08:00:00Z",
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(report.roots, 2, "the second comment is its own finding");
  });
});

test("coverage counts a finding posted as an issue comment", () => {
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 1,
        user: { login: "coderabbitai" },
        created_at: "2026-12-01T00:00:00Z",
        body: "## Review comments that did not fit the review summary\n\n1. Bad thing.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(report.issueComments.length, 1);
  assert.equal(report.unaddressedIssueComments.length, 1);
  assert.equal(openFindings(report), 1);
});

test("a later comment from me marks the issue comment followed up", () => {
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 1,
        user: { login: "codeant-ai" },
        created_at: "2026-12-01T00:00:00Z",
        body: "CodeAnt PR Risk: 3 items",
      },
      {
        id: 2,
        user: { login: "Owie6789" },
        created_at: "2026-12-01T01:00:00Z",
        body: "Checked all three.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(report.issueComments.length, 1);
  assert.equal(report.unaddressedIssueComments.length, 0);
  assert.equal(openFindings(report), 0);
});

test("status posts and rate-limit notices are not findings", () => {
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 1,
        user: { login: "codeant-ai" },
        created_at: "2026-12-01T00:00:00Z",
        body: "CodeAnt Quality Gate passed",
      },
      {
        id: 2,
        user: { login: "coderabbitai" },
        created_at: "2026-12-01T00:00:00Z",
        body: "Review rate limited",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(report.issueComments.length, 0);
  assert.equal(openFindings(report), 0);
});

test("the issue-comment surface is optional so old callers keep working", () => {
  const report = coverage({ comments: [], reviews: [], me: "Owie6789" });
  assert.equal(report.issueComments.length, 0);
  assert.equal(openFindings(report), 0);
});

test("a disagreement after an agreement still reports pushback", () => {
  // CodeRabbit found this in review comment `7474674201`. The verdict was the first
  // non-comment in the slice, so "Thanks for the fix." followed by "Still not fixed"
  // came back `agrees` and `openFindings` scored zero on a thread the reviewer had
  // just reopened.
  const report = coverage({
    comments: [
      {
        id: 1,
        user: { login: "bot" },
        created_at: "1",
        path: "a.rs",
        line: 10,
        body: "The clip leaks.",
      },
      {
        id: 2,
        user: { login: "Owie6789" },
        created_at: "2",
        in_reply_to_id: 1,
        body: "Fixed.",
      },
      {
        id: 3,
        user: { login: "bot" },
        created_at: "3",
        in_reply_to_id: 1,
        body: "Thanks for the fix.",
      },
      {
        id: 4,
        user: { login: "bot" },
        created_at: "4",
        in_reply_to_id: 1,
        body: "Still not fixed: it leaks when hidden.",
      },
    ],
    reviews: [],
    me: "Owie6789",
  });
  assert.equal(report.pushback[0].kind, "disagrees");
  assert.equal(openFindings(report), 1);
});

test("two findings sharing a 120-character opening stay separate", () => {
  // The other half of `7474674201`. `looksLikeReply` compared `firstLine`, which
  // truncates at 120 characters for display, so two findings on one anchor that began
  // alike folded into one and the second was reported answered.
  const shared =
    "WARNING: the clip region leaks a reference to the surface backing store when the pill is hidden and the compositor is idle";
  const report = coverage({
    comments: [
      {
        id: 1,
        user: { login: "bot" },
        created_at: "1",
        path: "a.rs",
        line: 10,
        body: `${shared} on layer A`,
      },
      {
        id: 2,
        user: { login: "bot" },
        created_at: "2",
        path: "a.rs",
        line: 10,
        body: `${shared} on layer B`,
      },
    ],
    reviews: [],
    me: "Owie6789",
  });
  assert.equal(report.roots, 2);
});

test("a repair reply is not counted as disagreement", () => {
  const report = coverage({
    comments: [
      {
        id: 1,
        user: { login: "bot" },
        created_at: "1",
        path: "a.rs",
        line: 10,
        body: "The clip leaks.",
      },
      {
        id: 2,
        user: { login: "Owie6789" },
        created_at: "2",
        in_reply_to_id: 1,
        body: "Fixed.",
      },
      {
        id: 3,
        user: { login: "bot" },
        created_at: "3",
        in_reply_to_id: 1,
        // The shape that needs the check: a repair reply that also says it is not
        // marking the finding addressed. Without `deflecting` the disagreement regex
        // matches "not marking ... as addressed" and the gate claims an open finding
        // the author was never told how to close.
        body: "What would you like me to do with comment `4820272478`? I'm not marking the finding as addressed based on the code I read.",
      },
    ],
    reviews: [],
    me: "Owie6789",
  });
  assert.equal(report.pushback[0].kind, "comment");
  assert.equal(openFindings(report), 0);
});
