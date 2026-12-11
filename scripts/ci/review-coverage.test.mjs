import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, test } from "node:test";

import {
  coverage,
  findingsInReviewBody,
  formatFinding,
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
  // And the *gate*, not just the verdict. Asserting the verdict alone left the failure
  // mode open in the other direction: `openFindings` excludes anything that is not a
  // disagreement, so a classifier that returned `comment` here would leave the row present
  // and the gate passing. The synthetic-report tests elsewhere do not cover this path.
  assert.equal(
    openFindings(report),
    1,
    "an unanswered rejection keeps the gate open",
  );
  assert.equal(shouldFail(report, 0), true, "and `--max-open 0` must fail");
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
  assert.equal(report.pushback[0].id, 3);
  assert.equal(report.pushback[0].author, "bot[bot]");
  assert.match(report.pushback[0].excerpt, /finding remains/);
});

test("the CLI runs when it is the entry point, through a symlink", () => {
  // The guard has been wrong twice. It first built `file://${process.argv[1]}`, which is
  // not the module URL on Windows nor on POSIX for a path a URL encodes. It then compared
  // two URLs as strings, which still fails when one side is a symlink: `import.meta.url`
  // is the real path while `process.argv[1]` keeps the path as typed. Both times `main()`
  // never ran, the script exited 0 without fetching, and `--max-open` passed on a PR with
  // every finding open.
  //
  // The previous version of this test asserted the *text* of the expression, which could
  // not see either bug. This one runs the script through a symlinked directory and
  // requires the usage line that only `main()` prints. `--max-open` without a PR is the
  // cheapest input that proves `main()` was reached and did nothing else.
  const source = new URL("./review-coverage.mjs", import.meta.url);
  const dir = mkdtempSync(join(tmpdir(), "review-coverage-link-"));
  try {
    const linked = join(dir, "scripts");
    symlinkSync(fileURLToPath(new URL(".", source)), linked, "dir");
    const script = join(linked, "review-coverage.mjs");
    // The usage line goes to stderr and the exit is non-zero, which is itself the
    // evidence: nothing at all was printed when the guard rejected the symlink.
    const run = spawnSync(process.execPath, [script], { encoding: "utf8" });
    assert.match(
      `${run.stdout}${run.stderr}`,
      /a pull request number is required/,
      "main() ran despite the symlinked path",
    );
    assert.notEqual(
      run.status,
      0,
      "and it failed for the missing argument, not silently",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
    // The fold no longer loses the answer. It used to: the orphan was correctly not a
    // finding, and the link that showed it *answered* the root went with it, so the
    // root was reported unanswered while the reply that answered it was invisible.
    assert.equal(
      report.unanswered.length,
      0,
      "the orphan answered the root, so the root is not open",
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

  it("keeps a second finding that opens with an acknowledgement word", () => {
    // "Verified: another path leaks" is a finding, not an answer to the one above
    // it. Folding it removed it from the open count, so a reviewer could answer
    // the first note and the report said nothing was left.
    const comments = [
      {
        id: 11,
        body: "**WARNING:** the probe uses the probe point alone",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/d.rs",
        line: 12,
      },
      {
        id: 12,
        body: "Verified: another path leaks the same reference",
        user: { login: "kilo-code-bot[bot]" },
        path: "src/d.rs",
        line: 12,
      },
    ];
    const report = coverage({ comments, reviews: [], me: "Owie6789" });
    assert.equal(report.roots, 2, "the second finding is not a reply");
    assert.equal(report.orphanReplies, 0, "nothing was folded");
    assert.equal(
      report.unanswered.length,
      2,
      "both findings still need an answer",
    );
  });

  it("keeps each finding in an issue-comment digest open on its own", () => {
    // A digest posted as an issue comment is several findings, not one. Answering
    // one of them used to mark the whole comment answered, so the other two
    // disappeared from the open count and the gate passed on unread work.
    const digest = [
      "<li><div><strong>Drops the clip region on the pop</strong></div><div>src/a.rs, 10</div><div>alpha</div>",
      "<li><div><strong>Leaks the reference through the cache</strong></div><div>src/a.rs, 20</div><div>beta</div>",
      "<li><div><strong>Reads the column before the migration</strong></div><div>src/a.rs, 30</div><div>gamma</div>",
    ].join("");
    const issueComments = [
      {
        id: 900,
        body: digest,
        user: { login: "kilo-code-bot[bot]" },
        created_at: "2026-12-10T08:00:00Z",
      },
      {
        id: 901,
        body: "Fixed: Drops the clip region on the pop.",
        user: { login: "Owie6789" },
        created_at: "2026-12-10T09:00:00Z",
      },
    ];
    const report = coverage({
      comments: [],
      reviews: [],
      issueComments,
      me: "Owie6789",
    });
    // The answer cites the first finding's title, so exactly that one closes.
    const open = report.unaddressedIssueComments;
    assert.equal(open.length, 2, "the two findings nobody answered stay open");
    assert.ok(
      open.every(
        (item) => !/Drops the clip region on the pop/.test(item.excerpt),
      ),
      "the answered entry is the one that closed",
    );
    assert.ok(openFindings(report) >= 2, "the gate must see them");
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
    // The thanks answers it, and now the fold keeps that association instead of
    // dropping it along with the orphan.
    assert.equal(
      report.unanswered.length,
      0,
      "the thanks answered the finding",
    );
    // The head is still the earlier comment -- id 8, the finding, not id 7, the thanks
    // that happened to be listed first. That is what makes the thanks a reply to it.
    // Asserted through `inferred`, which is where the fold now records the pairing.
    const folded = [...report.replyPairs].map(([rootId]) => rootId);
    assert.deepEqual(
      folded,
      [8],
      "the finding is the head and the thanks is its reply",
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

test("a later comment that names the note marks it followed up", () => {
  // The association has to be explicit. This fixture used to answer with "Checked all
  // three.", which names nothing -- and under the old "any later comment from me"
  // rule that was enough to close it.
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 1,
        user: { login: "codeant-ai" },
        created_at: "2026-12-01T00:00:00Z",
        body: "CodeAnt PR Risk: the settle loop has no bound",
      },
      {
        id: 2,
        user: { login: "Owie6789" },
        created_at: "2026-12-01T01:00:00Z",
        body: "Answered at #1: the settle loop is bounded at 12 frames now.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(report.issueComments.length, 1);
  assert.equal(report.unaddressedIssueComments.length, 0);
  assert.equal(openFindings(report), 0);
});

test("an edited issue comment requires an answer to the current revision", () => {
  const author = { login: "review-bot" };
  const human = { login: "Owie6789" };
  const created = "2026-12-01T00:00:00Z";
  const answered = "2026-12-01T01:00:00Z";
  const edited = "2026-12-01T02:00:00Z";
  const afterEdit = "2026-12-01T03:00:00Z";
  const bodies = [
    { body: "Finding: the probe uses a stale monitor", id: "900" },
    {
      body: [
        "<li><div><strong>Drops the clip region on the pop</strong></div><div>src/a.rs, 10</div><div>alpha</div>",
        "<li><div><strong>Leaks the reference through the cache</strong></div><div>src/a.rs, 20</div><div>beta</div>",
      ].join(""),
      id: "900-0",
    },
  ];
  for (const { body, id } of bodies) {
    const note = {
      id: 900,
      user: author,
      created_at: created,
      updated_at: edited,
      body,
    };
    const answer = {
      id: 901,
      user: human,
      created_at: answered,
      body: `Fixed #${id}.`,
    };
    const report = (issueComments) =>
      coverage({ comments: [], reviews: [], issueComments, me: "Owie6789" });
    const prior = report([note, answer]);
    assert.ok(
      prior.unaddressedIssueComments.some(
        (finding) => String(finding.id) === id,
      ),
      `an answer before the edit cannot close ${id}`,
    );
    assert.ok(openFindings(prior) > 0, "the gate sees the edited finding");
    const current = report([
      note,
      answer,
      { ...answer, id: 902, created_at: afterEdit },
    ]);
    assert.ok(
      !current.unaddressedIssueComments.some(
        (finding) => String(finding.id) === id,
      ),
      `an answer after the edit can close ${id}`,
    );
    const unedited = report([{ ...note, updated_at: undefined }, answer]);
    assert.ok(
      !unedited.unaddressedIssueComments.some(
        (finding) => String(finding.id) === id,
      ),
      `creation time still works when updated_at is absent for ${id}`,
    );
  }
});

test("one answer does not close every note that preceded it", () => {
  // Two findings arrive, one human comment answers the first. "Any later comment
  // from me" marked both answered and `unaddressedIssueComments` came back empty
  // while the second had no answer at all.
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 10,
        user: { login: "codeant-ai" },
        created_at: "2026-12-01T00:00:00Z",
        body: "Finding: the probe uses the point alone",
      },
      {
        id: 11,
        user: { login: "kilo-code-bot" },
        created_at: "2026-12-01T00:05:00Z",
        body: "Finding: the clip region leaks on the pop layer",
      },
      {
        id: 12,
        user: { login: "Owie6789" },
        created_at: "2026-12-01T01:00:00Z",
        body: "Fixed the probe at #10.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(report.issueComments.length, 2, "both are findings");
  assert.equal(
    report.unaddressedIssueComments.length,
    1,
    "the note nobody named is still open",
  );
  assert.match(
    report.unaddressedIssueComments[0].excerpt,
    /clip region leaks/,
    "the open one is the unanswered one",
  );
  assert.equal(openFindings(report), 1);
});

test("a bare acknowledgement does not close a note", () => {
  // The old rule's failure in one fixture: a comment that answers nothing specific.
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 20,
        user: { login: "codeant-ai" },
        created_at: "2026-12-01T00:00:00Z",
        body: "Finding: the settle loop has no bound",
      },
      {
        id: 21,
        user: { login: "Owie6789" },
        created_at: "2026-12-01T01:00:00Z",
        body: "Thanks, noted.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.unaddressedIssueComments.length,
    1,
    "a thank-you is not an answer to a specific finding",
  );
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

test("a finding collapsed into a details block is still a finding", () => {
  // The status-post filter used to strip every `<details>` block, not just the
  // analysis ones. Bots collapse finding text into a `<details>`, so a comment whose
  // whole body was one reduced to the empty string, was classified as a status post,
  // was discarded -- and the CLI exited 0 with the finding never read.
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 30,
        user: { login: "coderabbitai[bot]" },
        created_at: "2026-12-01T00:00:00Z",
        body: "<details><summary>Finding</summary>The clip leaks past the pop layer.</details>",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.issueComments.length,
    1,
    "a collapsed finding is a finding, not a status post",
  );
  assert.match(report.issueComments[0].excerpt, /clip leaks/);
});

test("the analysis section is still stripped from a status post", () => {
  // The other half: narrowing the strip must not stop the analysis fold from being
  // removed, or the opening becomes the analysis chain and the template misses.
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 31,
        user: { login: "coderabbitai[bot]" },
        created_at: "2026-12-01T00:00:00Z",
        body: "<details><summary>Analysis chain</summary>git rev-parse HEAD ...</details>\n\n## Reviews paused\n\nBudget exhausted.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.issueComments.length,
    0,
    "the analysis block must not keep a status post visible",
  );
});

test("a rejection followed by an offer of help is still a rejection", () => {
  // The offer of help matched `deflecting`, which returned "comment" before the
  // rejection check ran, so the finding counted as closed.
  const report = coverage({
    comments: [
      {
        id: 40,
        user: { login: "bot" },
        created_at: "1",
        path: "a.rs",
        line: 10,
        body: "The clip leaks.",
      },
      {
        id: 41,
        user: { login: "Owie6789" },
        created_at: "2",
        in_reply_to_id: 40,
        body: "Fixed in abc123.",
      },
      {
        id: 42,
        user: { login: "bot" },
        created_at: "3",
        in_reply_to_id: 40,
        body: "Still not fixed. Let me know if you want more detail.",
      },
    ],
    reviews: [],
    me: "Owie6789",
  });
  assert.equal(
    openFindings(report),
    1,
    "an offer of help must not swallow the rejection that precedes it",
  );
});

test("a finding written into a review body counts and is reported", () => {
  // `coverage` collected review bodies from the start and nothing read the collection:
  // they were left out of `openFindings` and out of `printReport`, so the gate exited 0
  // with the finding unread. This is the fixture from the review at lines 207-246,
  // which asserted the collection and never asserted the count.
  const report = coverage({
    comments: [],
    reviews: [
      {
        id: 9,
        user: { login: "sourcery-ai[bot]" },
        submitted_at: "2026-12-01T00:00:00Z",
        body: "Bound the settle loop so a dropped frame cannot run it forever.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(report.reviewBodies.length, 1);
  assert.equal(
    report.unaddressedReviewBodies.length,
    1,
    "nobody answered it, so it is open",
  );
  assert.equal(
    openFindings(report),
    1,
    "an unanswered review-body finding must fail the gate",
  );
});

test("a digest review body counts once per finding it lists", () => {
  // The bug this pins: one CodeRabbit review summarising thirty findings was counted as
  // one. On this PR the report said "9 review-body findings" while the bodies named 168,
  // so the gate read far better than the PR was.
  const digest = [
    "<li><div><strong>First.</strong></div>",
    "<div><code>a.rs</code>, lines <code>1</code></div>",
    "<div>One thing is wrong.</div></li>",
    "<li><div><strong>Second.</strong></div>",
    "<div><code>b.rs</code>, lines <code>2</code></div>",
    "<div>Another thing is wrong.</div></li>",
    "<li><div><strong>Third.</strong></div>",
    "<div><code>c.rs</code>, lines <code>3</code></div>",
    "<div>A third thing is wrong.</div></li>",
  ].join("\n");
  const report = coverage({
    comments: [],
    reviews: [
      {
        id: 77,
        user: { login: "coderabbitai[bot]" },
        submitted_at: "2026-12-08T00:00:00Z",
        body: digest,
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.unaddressedReviewBodies.length,
    3,
    "three findings in the body, so three open items",
  );
  assert.equal(openFindings(report), 3);
  assert.deepEqual(
    report.unaddressedReviewBodies.map((item) => item.excerpt),
    ["First.", "Second.", "Third."],
    "each is reportable by name so it can be triaged on its own",
  );
});

test("an answer that names the review body closes it", () => {
  const report = coverage({
    comments: [
      {
        id: 50,
        user: { login: "Owie6789" },
        created_at: "2026-12-02T00:00:00Z",
        body: "Bounded at #9 -- the settle loop now stops at twelve frames.",
      },
    ],
    reviews: [
      {
        id: 9,
        user: { login: "sourcery-ai[bot]" },
        submitted_at: "2026-12-01T00:00:00Z",
        body: "Bound the settle loop so a dropped frame cannot run it forever.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(report.unaddressedReviewBodies.length, 0);
});

test("an approval body is not a finding", () => {
  // The other direction: counting every review body would report "Reviews completed"
  // as an open finding and make the list unreadable.
  const report = coverage({
    comments: [],
    reviews: [
      {
        id: 11,
        user: { login: "coderabbitai[bot]" },
        submitted_at: "2026-12-01T00:00:00Z",
        body: "**Action performed**: reviewed 12 files.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.reviewBodies.length,
    0,
    "a status template is not a review-body finding",
  );
  assert.equal(openFindings(report), 0);
});

test("a review that opens with an announcement still carries its finding", () => {
  // The other way to lose a finding: a body whose *first line* is a status template and
  // whose remainder is the finding. The status filter used to match the opening and
  // discard the whole review, so the gate passed with the finding unread. Stripping the
  // announcement is the fix; discarding the body was the bug.
  const report = coverage({
    comments: [],
    reviews: [
      {
        id: 21,
        user: { login: "coderabbitai[bot]" },
        state: "CHANGES_REQUESTED",
        submitted_at: "2026-12-01T00:00:00Z",
        body: "Review completed. The parser still drops the tail when the last line is blank.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.reviewBodies.length,
    1,
    "the finding under the announcement is still a finding",
  );
  assert.equal(
    report.unaddressedReviewBodies.length,
    1,
    "and nothing has answered it",
  );
  assert.match(
    report.reviewBodies[0].excerpt,
    /^The parser still drops the tail/,
    "the excerpt is the finding, not the announcement in front of it",
  );
});

test("an approval with nothing in it is not a finding", () => {
  // `LGTM` on an APPROVED review is not something anyone owes an answer to. Counting it
  // failed the gate over a clean approval, which teaches the reader to ignore the count
  // just as effectively as missing a finding does.
  const report = coverage({
    comments: [],
    reviews: [
      {
        id: 22,
        user: { login: "a-human-reviewer" },
        state: "APPROVED",
        submitted_at: "2026-12-01T00:00:00Z",
        body: "LGTM",
      },
      {
        id: 23,
        user: { login: "a-human-reviewer" },
        state: "APPROVED",
        submitted_at: "2026-12-01T00:00:00Z",
        body: "",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.unaddressedReviewBodies.length,
    0,
    "an approval asks for no answer",
  );
});

test("an approval that also raises something keeps its finding", () => {
  // The state cannot decide this on its own, which is why the body has to be empty of
  // substance as well. Discarding every APPROVED review would be exactly the false
  // negative this file exists to prevent.
  const bodies = [
    "LGTM apart from the leak in `drag.rs`.",
    "Approve, but the panic on teardown should be fixed first.",
  ];
  for (const body of bodies) {
    const report = coverage({
      comments: [],
      reviews: [
        {
          id: 24,
          user: { login: "a-human-reviewer" },
          state: "APPROVED",
          submitted_at: "2026-12-01T00:00:00Z",
          body,
        },
      ],
      me: "Owie6789",
    });
    assert.equal(
      report.unaddressedReviewBodies.length,
      1,
      `an approval carrying a finding stays: ${body}`,
    );
  }
});

test("the numbered round heading is not part of the finding", () => {
  // `## Actionable comments 4 Keep redraws for...` is CodeRabbit's per-round body: the
  // heading, then the round's numbering, then the finding. The excerpt is what a reader
  // sees in the report, so it has to open with the finding. The first attempt used `\b`
  // after the optional `(6)` and failed on `posted (6) Due` -- `)` and a space are both
  // non-word characters, so there is no boundary between them, and the strip took
  // `comments ` and left `posted (6)`. A negative lookahead is the right test.
  const cases = [
    [
      "## Actionable comments 4 Keep redraws for state changes",
      "4 Keep redraws",
    ],
    [
      "## Actionable comments posted (6) Due to the large number",
      "Due to the large number",
    ],
  ];
  for (const [body, expected] of cases) {
    const report = coverage({
      comments: [],
      reviews: [
        {
          id: 31,
          user: { login: "coderabbitai[bot]" },
          state: "COMMENTED",
          submitted_at: "2026-12-01T00:00:00Z",
          body,
        },
      ],
      me: "Owie6789",
    });
    assert.equal(
      report.reviewBodies.length,
      1,
      "the round body still carries its finding",
    );
    assert.ok(
      report.reviewBodies[0].excerpt.startsWith(expected),
      `excerpt opens with the finding: ${report.reviewBodies[0].excerpt}`,
    );
  }
});

test("the status templates are listed once each", () => {
  // A duplicate pattern changes nothing about the result, which is exactly why it is
  // worth a test: it is invisible to every behavioural fixture, and it tells the next
  // reader that one of the two entries is load-bearing in a way it is not. Two were
  // introduced by an edit that re-listed patterns already present above, and the only
  // thing that noticed was a reviewer reading the array.
  const source = readFileSync(
    new URL("./review-coverage.mjs", import.meta.url),
    "utf8",
  );
  const start = source.indexOf("const templates = [");
  const end = source.indexOf("];", start);
  assert.ok(start >= 0 && end > start, "the templates array is findable");
  const patterns = [
    ...source.slice(start, end).matchAll(/^\s*(\/.*\/[gimsuy]*),\s*$/gm),
  ].map((match) => match[1]);
  assert.ok(
    patterns.length > 10,
    `the array was parsed, not skipped: ${patterns.length}`,
  );
  assert.deepEqual(
    patterns,
    [...new Set(patterns)],
    "no pattern appears twice",
  );
});

test("an offer of help does not disarm a defect report", () => {
  // A bare `still return` used to match, which made this a rejection. "It still returns
  // zero." is a result; "Let me know if you want more detail." is the offer of help that
  // should have decided it. The result has to be a verb form -- still returns, still
  // drops, still panics -- not the base form, which also matches "still returns" as a
  // prefix and so catches far more than it should.
  const cases = [
    [
      "It still returns zero. Let me know if you want more detail.",
      "disagrees",
    ],
    [
      "It still drops the trailing byte. Let me know if you want more detail.",
      "disagrees",
    ],
    ["Still not fixed. Let me know if you want more detail.", "disagrees"],
    // The stall formula is unchanged: a question and a hedge on the button.
    [
      "What would you like me to do with comment `4`? I'm not marking the finding as addressed.",
      "comment",
    ],
  ];
  for (const [body, expected] of cases) {
    assert.equal(verdictOf(body), expected, body);
  }
});

test("naming one note does not answer another that opens the same way", () => {
  // `namesTheNote`'s comment said "the author plus a shorter excerpt" and the code did
  // neither: it matched a bare 24-character prefix with no author test. Two findings that
  // share an opening were one answer away from both counting as closed, and the second
  // finding would go unread -- the exact failure the association rule was added to stop.
  const report = coverage({
    comments: [],
    reviews: [],
    issueComments: [
      {
        id: 1,
        user: { login: "coderabbitai[bot]" },
        created_at: "2026-12-01T00:00:00Z",
        body: "The controller index is out of range on teardown.",
      },
      {
        id: 2,
        user: { login: "coderabbitai[bot]" },
        created_at: "2026-12-01T00:00:01Z",
        body: "The controller index is out of sync after resize.",
      },
      {
        // Names the author and quotes the opening both notes share, then answers only
        // the first. Under the old bare-24-character test this marked *both* answered.
        id: 3,
        user: { login: "Owie6789" },
        created_at: "2026-12-02T00:00:00Z",
        body: "@coderabbitai[bot] The controller index is in range now. See #1.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.unaddressedIssueComments.length,
    1,
    "the note that was not named is still open",
  );
  assert.equal(
    report.unaddressedIssueComments[0].id,
    2,
    "and it is the second one",
  );
});

test("an approval that asks for work is still a finding", () => {
  // Short, no path, no severity word: this survived every test in `isBareApproval` and was
  // discarded. An approval that also asks for something is exactly the case where the
  // state is most misleading, so a request has to count as substance.
  const report = coverage({
    comments: [],
    reviews: [
      {
        id: 41,
        user: { login: "a-human-reviewer" },
        state: "APPROVED",
        submitted_at: "2026-12-01T00:00:00Z",
        body: "LGTM, but please add retry coverage.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    report.unaddressedReviewBodies.length,
    1,
    "the request survives the approval",
  );

  // Without the `please`: the request words are the only signal left, so this is the case
  // that fails if the list is trimmed to the politeness words it started with.
  const implied = coverage({
    comments: [],
    reviews: [
      {
        id: 43,
        user: { login: "a-human-reviewer" },
        state: "APPROVED",
        submitted_at: "2026-12-01T00:00:00Z",
        body: "LGTM, though I would cover the resize path.",
      },
    ],
    me: "Owie6789",
  });
  assert.equal(
    implied.unaddressedReviewBodies.length,
    1,
    "a request without a politeness word is still a request",
  );

  // And the bare approvals it was written for still drop out.
  for (const body of ["LGTM", "Ship it.", "Looks good to me."]) {
    const bare = coverage({
      comments: [],
      reviews: [
        {
          id: 42,
          user: { login: "a-human-reviewer" },
          state: "APPROVED",
          submitted_at: "2026-12-01T00:00:00Z",
          body,
        },
      ],
      me: "Owie6789",
    });
    assert.equal(
      bare.unaddressedReviewBodies.length,
      0,
      `a bare approval is not a finding: ${body}`,
    );
  }
});

test("an approval-only allowlist keeps a finding that names no keyword", () => {
  // The filter used to be open the other way -- short, no path, no severity word, no
  // request word -- and each keyword caught one example while missing the next. "LGTM,
  // but this can hang forever." names no severity word and asks for nothing, so it was
  // discarded and the finding went unread. A closed list of approval-only phrases cannot
  // fail that way: anything not on it is read, which is the side to err on.
  const findings = [
    "LGTM, but this can hang forever.",
    "LGTM, but please add retry coverage.",
    "LGTM apart from the leak in `drag.rs`.",
    "Nice work, one thing: the panic on teardown.",
  ];
  for (const body of findings) {
    const report = coverage({
      comments: [],
      reviews: [
        {
          id: 51,
          user: { login: "a-human-reviewer" },
          state: "APPROVED",
          submitted_at: "2026-12-01T00:00:00Z",
          body,
        },
      ],
      me: "Owie6789",
    });
    assert.equal(
      report.unaddressedReviewBodies.length,
      1,
      `kept as a finding: ${body}`,
    );
  }

  // And the phrases the allowlist exists for still drop out.
  for (const body of [
    "LGTM",
    "LGTM.",
    "Ship it.",
    "Looks good to me.",
    "Approve.",
    "+1",
  ]) {
    const report = coverage({
      comments: [],
      reviews: [
        {
          id: 52,
          user: { login: "a-human-reviewer" },
          state: "APPROVED",
          submitted_at: "2026-12-01T00:00:00Z",
          body,
        },
      ],
      me: "Owie6789",
    });
    assert.equal(
      report.unaddressedReviewBodies.length,
      0,
      `approval only: ${body}`,
    );
  }
});

test("an answer that fits two same-author notes associates with neither", () => {
  // Naming the author and quoting a shared run was still ambiguous: the answer names one
  // note and quotes what both say, so both were marked answered and the second went
  // unread. The association has to be unique, or it is a guess.
  //
  // Two cases, because there are two guards and each has to be pinned on its own. An
  // earlier version of this fixture used notes that diverged inside the 80-character
  // opening, which meant the quote path never matched at all and only the id did the
  // work -- removing the quote guard left the test passing.
  const shared =
    "The resize handler reads the stale width after the frame tick is scheduled and then writes it back to the layout cache";
  const cases = [
    // Both notes share the whole 80-character opening, so the answer's quote fits both.
    {
      notes: [`${shared} on the first pass.`, `${shared} on the retry.`],
      answer: `@coderabbitai[bot] ${shared} on the first pass. See #1.`,
      why: "a quote that fits both notes names neither",
    },
    // The author path: the answer quotes a 40-character run and names the author, which
    // is the weaker form and must be refused for the same reason.
    {
      notes: [`${shared} on the first pass.`, `${shared} on the retry.`],
      answer: `@coderabbitai[bot] ${shared.slice(0, 44)}... fixed. See #1.`,
      why: "the author plus a shared run names neither either",
    },
  ];
  for (const { notes, answer, why } of cases) {
    const report = coverage({
      comments: [],
      reviews: [],
      issueComments: [
        {
          id: 1,
          user: { login: "coderabbitai[bot]" },
          created_at: "2026-12-01T00:00:00Z",
          body: notes[0],
        },
        {
          id: 2,
          user: { login: "coderabbitai[bot]" },
          created_at: "2026-12-01T00:00:01Z",
          body: notes[1],
        },
        {
          id: 3,
          user: { login: "Owie6789" },
          created_at: "2026-12-02T00:00:00Z",
          body: answer,
        },
      ],
      me: "Owie6789",
    });
    // `#1` is unambiguous and closes note 1. Note 2 shares the quoted run, so the quote
    // answers neither and it stays open.
    assert.equal(
      report.unaddressedIssueComments.length,
      1,
      `one note is still open: ${why}`,
    );
    assert.equal(
      report.unaddressedIssueComments[0].id,
      2,
      `the unnamed sibling: ${why}`,
    );
  }
});

test("a hand-off disarms only the ambiguous phrase, not every rejection", () => {
  // The hand-off was a blanket exception over everything in `disagree`, so any rejection
  // the writer also deferred the *button* on read as a neutral comment. That is a
  // deferral of who resolves the thread, not of whether the finding is real: "still
  // appears to return zero; please make this correction" states a defect and asks for a
  // fix, and the gate passed over it.
  const cases = [
    [
      "The function still appears to return zero; please make this correction. I will leave thread resolution to a maintainer.",
      "disagrees",
    ],
    [
      "still appears to be wrong. I will leave thread resolution to a maintainer.",
      "disagrees",
    ],
    // The one phrase the hand-off is meant to disarm: on its own it reads as "I did not
    // write a fix", which is deference, and the hand-off makes that reading plausible.
    [
      "I did not make the fix. I will leave thread resolution to a maintainer.",
      "comment",
    ],
  ];
  for (const [body, expected] of cases) {
    assert.equal(verdictOf(body), expected, body);
  }
});

describe("findings inside a review body", () => {
  it("counts every finding a digest lists, not the digest", () => {
    // CodeRabbit posts one review whose body summarises all its findings. Counting that
    // as a single "review body" reported 9 findings on a PR that had 168, which is the
    // direction this file must never be wrong in.
    const body = [
      "<details><summary>Minor 2</summary>",
      "<li><div><strong>First thing.</strong></div>",
      "<div><code>a.rs</code>, lines <code>1</code> · Quick win</div>",
      "<div>The first thing is wrong.</div></li>",
      "<li><div><strong>Second thing.</strong></div>",
      "<div><code>b.rs</code>, lines <code>2</code> · Heavy lift</div>",
      "<div>The second thing is wrong.</div></li>",
      "</details>",
    ].join("\n");
    const found = findingsInReviewBody(body);
    assert.equal(found.length, 2);
    assert.equal(found[0].title, "First thing.");
    assert.equal(found[1].title, "Second thing.");
    assert.match(found[1].where, /b\.rs/);
    assert.match(found[1].detail, /second thing is wrong/);
  });

  it("does not miscount an apostrophe or an ampersand as markup", () => {
    // The bodies are HTML, and the summariser escapes its prose. A title that reads
    // `window's` must survive as text rather than be truncated at the entity.
    const found = findingsInReviewBody(
      "<li><div><strong>Fix the window&apos;s edge.</strong></div><div><code>a.rs</code></div><div>It&apos;s wrong &amp; it stays wrong.</div></li>",
    );
    assert.equal(found[0].title, "Fix the window's edge.");
    assert.match(found[0].detail, /It's wrong & it stays wrong\./);
  });

  it("leaves a prose review as a single finding", () => {
    // A human writes one note; it must stay one note. The conservative direction is
    // never to count a review as fewer items than it names.
    assert.deepEqual(findingsInReviewBody("This leaks a handle on exit."), []);
    assert.deepEqual(findingsInReviewBody(""), []);
    assert.deepEqual(findingsInReviewBody(null), []);
  });

  it("marks the link-only entries as already counted inline", () => {
    // The "Actionable comments" list repeats findings that were also posted inline. They
    // are worth reporting by name, but adding them to the total would double-count.
    const found = findingsInReviewBody(
      '<li><a href="https://x/pull/1#discussion_r9">Name it.</a> (<a href="https://x/blob/abc/a.rs#L1"><code>a.rs:1</code></a>)</li>',
    );
    assert.equal(found.length, 1);
    assert.equal(found[0].inline, true);
    assert.equal(found[0].title, "Name it.");
  });
});

test("a full 80-character opening distinguishes findings sharing only the first 40", () => {
  const shared = "The resize handler reads the stale width after the frame ";
  const first = `${shared}on the initial render and then records a stale value.`;
  const second = `${shared}on a later retry and then records a stale value.`;
  const report = coverage({
    comments: [],
    reviews: [],
    me,
    issueComments: [
      {
        id: 501,
        user: { login: "bot[bot]" },
        created_at: "2026-01-01T00:00:00Z",
        body: first,
      },
      {
        id: 502,
        user: { login: "bot[bot]" },
        created_at: "2026-01-01T00:00:01Z",
        body: second,
      },
      {
        id: 503,
        user: { login: me },
        created_at: "2026-01-02T00:00:00Z",
        body: `Fixed: ${first.slice(0, 80)}`,
      },
    ],
  });
  assert.deepEqual(
    report.unaddressedIssueComments.map((item) => item.id),
    [502],
  );
});

test("the text report identifies a digest finding and its location", () => {
  const text = formatFinding({
    kind: "review-body-finding",
    id: "123-4",
    author: "reviewer",
    where: "src/pill.rs, lines 9–10",
    excerpt: "Check the release.",
  });
  assert.match(
    text,
    /NOT FOLLOWED UP #123-4 reviewer src\/pill\.rs, lines 9–10/,
  );
  assert.match(text, /Check the release/);
  assert.doesNotMatch(text, /undefined/);
});

test("collapsed overflow entries remain independent findings", () => {
  const body = `<details><summary>src/pill.rs: 2</summary>
\`10-12\`: **<picture><img src="icon"></picture> Minor** · **Correctness** · **Quick win**

**Keep the accepted mapping.**

A rejected frame must not replace the mapping.
<!-- ai-agent-prompt:start -->
\`80-81\`: **Minor** · **Correctness**

**Repeated prompt is not another finding.**
<!-- ai-agent-prompt:end -->
<!-- cr-comment:v1:abc -->
---
\`20-20\`: **<picture><img src="icon"></picture> Minor** · **Correctness** · **Quick win**

**Keep the live cursor.**

The cursor must match the accepted frame.
<!-- cr-comment:v1:def -->
</details>`;
  const report = coverage({
    comments: [],
    reviews: [],
    me,
    issueComments: [
      {
        id: 501,
        user: { login: "bot[bot]" },
        created_at: "2026-01-01T00:00:00Z",
        body,
      },
      {
        id: 502,
        user: { login: me },
        created_at: "2026-01-02T00:00:00Z",
        body: "Fixed #501-0: accepted mapping.",
      },
    ],
  });
  assert.deepEqual(
    report.issueComments.map((item) => item.id),
    ["501-0", "501-1"],
  );
  assert.deepEqual(
    report.unaddressedIssueComments.map((item) => item.id),
    ["501-1"],
  );
  assert.match(
    formatFinding(report.unaddressedIssueComments[0]),
    /NOT FOLLOWED UP #501-1 bot\[bot\] src\/pill\.rs, lines 20-20/,
  );
  assert.match(report.unaddressedIssueComments[0].body, /cursor must match/);
});

test("explicit replies to a folded root remain in the surviving thread", () => {
  const same = "The event handler drops a required release";
  const comments = [
    root(1, "bot[bot]", "2026-01-01T00:00:00Z", { body: same }),
    reply(2, 1, me, "2026-01-01T00:01:00Z", "Fixed the release."),
    root(3, "bot[bot]", "2026-01-01T00:02:00Z", { body: same }),
    reply(4, 3, "bot[bot]", "2026-01-01T00:03:00Z", "Still not fixed."),
  ];
  const report = coverage({ comments, reviews: [], me });
  assert.equal(report.roots, 1);
  assert.equal(report.pushback.length, 1);
  assert.equal(report.pushback[0].id, 4);
  assert.equal(report.pushback[0].kind, "disagrees");
});

test("collapsed substantive disagreement is not discarded as analysis", () => {
  assert.equal(
    verdictOf("<details><summary>Finding</summary>Still not fixed.</details>"),
    "disagrees",
  );
  assert.equal(
    verdictOf(
      "<details><summary>Analysis chain</summary>Still not fixed.</details>Thanks for the fix.",
    ),
    "agrees",
  );
});

test("a review digest title answers only the named finding", () => {
  const digest = [
    "<li><div><strong>Drops the clip region on the pop</strong></div><div>src/a.rs, 10</div><div>alpha</div>",
    "<li><div><strong>Leaks the reference through the cache</strong></div><div>src/a.rs, 20</div><div>beta</div>",
    "<li><div><strong>Reads the column before the migration</strong></div><div>src/a.rs, 30</div><div>gamma</div>",
  ].join("");
  const reviews = [
    {
      id: 900,
      body: digest,
      user: { login: "bot[bot]" },
      state: "COMMENTED",
      submitted_at: "2026-12-10T08:00:00Z",
    },
  ];
  const issueComments = [
    {
      id: 901,
      body: "Fixed: Drops the clip region on the pop.",
      user: { login: me },
      created_at: "2026-12-10T09:00:00Z",
    },
  ];
  const report = coverage({ comments: [], reviews, issueComments, me });
  assert.equal(report.unaddressedReviewBodies.length, 2);
  assert.ok(
    report.unaddressedReviewBodies.every(
      (entry) => !entry.excerpt.includes("Drops the clip"),
    ),
  );
});
