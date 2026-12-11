#!/usr/bin/env node
/**
 * Review coverage check.
 *
 * A resolved review thread is not an answered finding. Resolving is a state a person or an
 * agent sets, and it says nothing about whether the finding was read. Two gaps follow, and
 * both are invisible to a count of unresolved threads:
 *
 *   - a root inline comment that never received a reply, sitting in a thread somebody
 *     resolved on the strength of an "addressed in <sha>" line nobody verified;
 *   - a bot that replied to your resolution with a correction. The thread stays resolved,
 *     and its last word is the disagreement.
 *
 * This check measures the comments, not the thread state. It reads pull request data and
 * prints one line per open finding. It fixes nothing and judges nothing: it answers "which
 * findings have no answer from a human on this PR", so the answer is a measurement rather
 * than a recollection.
 *
 * Usage:
 *   node scripts/ci/review-coverage.mjs 429
 *   node scripts/ci/review-coverage.mjs --json 429 > coverage.json
 *
 * Options:
 *   --json            emit the report as JSON instead of text
 *   --max-open <n>    exit 1 when more than n findings are open (default 0)
 *
 * Exit codes: 0 nothing open, 1 findings open, 2 usage, unauthenticated or unreadable.
 *
 * Requires an authenticated `gh` with repository read access. Nothing here needs a token
 * with write scope, and the check never posts anything.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const USAGE = `Usage: node scripts/ci/review-coverage.mjs [--json] [--max-open <n>] <pr>`;

function fail(code, message) {
  process.stderr.write(`review-coverage: ${message}\n`);
  process.exit(code);
}

/** Run one `gh api` request and decode its JSON body. */
function ghJson(args) {
  let out;
  try {
    out = execFileSync("gh", ["api", ...args], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = String(error.stderr ?? "");
    if (/auth|credential|gh auth login/i.test(stderr)) {
      fail(
        2,
        `gh is not authenticated for this repository. Run \`gh auth status\`.`,
      );
    }
    fail(
      2,
      `gh api ${args.join(" ")} failed: ${stderr.trim().split("\n")[0] || error.message}`,
    );
  }
  return JSON.parse(out);
}

/**
 * Every item of a paginated collection, one request per page.
 *
 * `gh api --paginate` prints the pages concatenated with no separator, so decoding
 * it needs a scanner for where one JSON value ends. This used to carry one, and the
 * audit gate was right to call it out: a hand-written JSON scanner whose bugs would
 * be silent - a page boundary inside a string, a `}` inside a comment body - was
 * standing between the counter and its input. Asking for `page=N` explicitly makes
 * each response a single array that `JSON.parse` can read, and the last page is the
 * one that comes back short.
 */
function ghCollection(path) {
  const perPage = 100;
  const separator = path.includes("?") ? "&" : "?";
  const items = [];
  for (let page = 1; page <= 500; page += 1) {
    const batch = ghJson([
      `${path}${separator}per_page=${perPage}&page=${page}`,
    ]);
    if (!Array.isArray(batch)) {
      fail(2, `gh api ${path} page ${page} did not return a list`);
    }
    items.push(...batch);
    if (batch.length < perPage) return items;
  }
  fail(2, `gh api ${path} did not finish within 500 pages`);
}

/** Reply threads keyed by the comment they answer. */
function repliesByParent(comments) {
  const map = new Map();
  for (const comment of comments) {
    if (!comment.in_reply_to_id) continue;
    const list = map.get(comment.in_reply_to_id) ?? [];
    list.push(comment);
    map.set(comment.in_reply_to_id, list);
  }
  return map;
}

/**
 * Build the report.
 *
 * `me` is the login whose replies count as an answer. Root comments authored by that login
 * are not findings, because the author asking a question is not a review.
 */
/**
 * The root of every thread, including the ones GitHub no longer links.
 *
 * `in_reply_to_id` is null on a reply when its parent was discarded by a force
 * push. Those orphans look exactly like findings, and counting them as roots
 * inflated this PR's finding count: 265 "roots" for 616 comments, where 21 of them
 * are replies to 19 threads that each already had a root. Treating each as a
 * finding both over-counts and reports as "unanswered" a reply that a bot wrote.
 *
 * The parent is inferred from what is left: same file, same line, and text that
 * starts like the other comments sharing that anchor. A group with no reply-shaped
 * member keeps every comment as its own root, so a genuinely re-reported finding on
 * one line is not swallowed.
 */
/**
 * Where a comment sits, for grouping answered and answering comments together.
 *
 * A comment with no line at all has nothing to anchor to, so it anchors to itself.
 * A shared sentinel - `path:no-line`, or the empty string it replaced - would put
 * every file-level comment on that file in one group, where the later ones become
 * candidates for the reply fold. That is the collision to avoid, not a fix for it.
 */
function anchorOf(comment) {
  const line = comment.line ?? comment.original_line;
  if (line === undefined || line === null)
    return `${comment.path ?? ""}:id:${comment.id}`;
  return `${comment.path ?? ""}:${line}`;
}

function threadRoots(comments) {
  const roots = comments.filter((comment) => !comment.in_reply_to_id);
  const byAnchor = new Map();
  for (const comment of roots) {
    const anchor = anchorOf(comment);
    if (!byAnchor.has(anchor)) byAnchor.set(anchor, []);
    byAnchor.get(anchor).push(comment);
  }
  // One pass, two products: the ids to fold out of the roots, and the root -> replies
  // map the answer test needs. They were two separate loops for a moment, which is the
  // same fold computed twice -- the audit called that a clone group, and it was right:
  // changing the head-selection rule in one and not the other would have silently
  // desynchronised the fold from the answer.
  const replies = new Set();
  const inferred = new Map();
  for (const group of byAnchor.values()) {
    if (group.length < 2) continue;
    // The earliest comment is the finding; the ones after it are candidates for
    // the reply fold. `roots` arrives in the order the API pages happened to
    // return, which is not a guarantee, so order it here rather than trust it.
    const [first, ...later] = [...group].sort((a, b) =>
      String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")),
    );
    // The *comparison* key, not the display excerpt. `firstLine` truncates at 120
    // characters and is meant for the report; using it here meant the fold compared
    // only what fits in a one-line summary, and the equality test below silently
    // became a prefix test -- the exact failure its own comment warns against.
    const head = strippedBody(first.body);
    if (!head) continue;
    for (const comment of later) {
      if (!looksLikeReply(comment, head)) continue;
      replies.add(comment.id);
      const list = inferred.get(first.id) ?? [];
      list.push(comment);
      inferred.set(first.id, list);
    }
  }
  // `inferred` is the part that used to be thrown away. Discarding it was the bug: an
  // orphan reply was correctly not counted as a *finding*, and the fold that achieved
  // that also dropped the only record that the root had been answered. `repliesByParent`
  // reads `in_reply_to_id`, which is exactly what a force push nulls, so an inferred
  // pair left the root looking unanswered while the reply that answered it was folded
  // away -- and an inferred bot pushback disappeared with it.
  return {
    roots: roots.filter((comment) => !replies.has(comment.id)),
    orphanReplies: replies.size,
    inferred,
  };
}

/**
 * Whether an unlinked comment is an answer rather than a finding.
 *
 * Two shapes: its opening repeats the comment it answers, or it opens the way
 * people open an answer. Anything else is a second finding on that line, which
 * happens 10 times on this PR when two bots report unrelated problems against one
 * line - folding those would hide a finding.
 */
function looksLikeReply(comment, head) {
  // Both tests read the same stripped text: the comparison needs HTML removed or a
  // `<details>` block would displace the opening line, and the regex needs it or a
  // leading `<!-- marker -->` would stop the `^` anchor from matching.
  // The whole stripped body, not `firstLine`: that helper truncates at 120 characters
  // for display, and two findings on one anchor that share a 120-character opening
  // were folded into one. Ten findings on this PR sit two-to-a-line, so the fold has
  // to compare everything, not the part that fits in a report.
  const opening = strippedBody(comment.body);
  // The whole first line has to match, not its first forty characters. A prefix is
  // too loose in the other direction: two unrelated findings that begin alike
  // ("**WARNING:** the clip region leaks a reference", and the same words for a leak
  // on a different layer) share an excerpt *and* a line, so folding the second one
  // made it invisible -- answer only the first and the report says zero open
  // findings while the second has no answer. Equality is the honest test of "this is
  // the same report", and it costs nothing here: on this PR's 644 comments the 11
  // folds are all exact repeats of the root's first line, and no group that shares
  // only a prefix gets merged.
  //
  if (opening.trim() === head.trim()) return true;
  // An acknowledgement word alone is not a reply. "Verified: another path leaks"
  // is an independent finding that happens to open with the same word a reply
  // might, and folding it into the thread above made that second finding vanish
  // from the open count. So the word has to come with an association: it names
  // the note it answers, or it is addressed to someone.
  //
  // "I did" and "I have" answer a finding; "I did not" and "I have not" report one,
  // which is the form a reviewer uses to say a fix is still wrong. The earlier
  // alternation listed both verbs without that distinction, so a finding opening
  // "I have found..." would have been folded as an answer.
  if (/^(?:@|you(?:'re|’re| are))\b/i.test(opening)) return true;
  // An acknowledgement that *stands alone* is a reply: "Thanks, that is fixed in
  // 1234abc." carries nothing of its own, and the only thing it can be is an
  // answer to the finding above it. One that goes on to make a claim is not:
  // "Verified: another path leaks" is a new finding that happens to open with
  // the same word, and folding it into the thread above made it vanish from the
  // open count. So a bare acknowledgement folds, one with a colon and its own
  // subject has to say which note it answers.
  const acknowledges =
    /^(?:fixed|agreed|verified|confirmed|thanks|thank you)\s*(?:[,.]|\bin\b|\bthat\b|\bthis\b|$)/i.test(
      opening,
    );
  // A finding that merely shares an opening with the one above it is not a reply,
  // however it is worded. Only an acknowledgement is a candidate at all.
  if (!acknowledges) return false;
  // It stands alone: "Thanks, that is fixed in 1234abc." carries nothing of its
  // own, so the only thing it can be is an answer to the finding above it.
  if (!/:/.test(opening.slice(0, 40))) return true;
  // It makes its own claim after the acknowledgement word -- "Verified: another
  // path leaks" -- so it has to say which note it answers. An inferred orphan has
  // no parent left to point at, so the association is the wording: a quote of the
  // opening, or a named author. Both go through the same ambiguity test the body
  // answers use, so an opening shared with a sibling still cannot close the wrong
  // note.
  const namesTheAuthor =
    /(?:^|\b)(?:codeant|kilo|coderabbit|deepsource|sonar|sourcery|cubic|buoy)\b/i.test(
      opening,
    );
  return namesTheNote(opening, { body: head }, []) || namesTheAuthor;
}

/**
 * Whether an answering comment names the note it answers.
 *
 * The issue-comment surface has no reply links, so "someone spoke after this" was the
 * only test available and it was too weak: one human comment answering note A closed
 * note B as well. A comment associates itself with a note by quoting its opening,
 * citing `#<id>`, or naming its author alongside an excerpt of it.
 *
 * Comparison is on the stripped opening, because an author quoting a finding usually
 * gets the surrounding markup back from the UI and drops the `<!-- -->` markers.
 */
function namesTheNote(answerBody, note, siblings = []) {
  const answer = strippedBody(answerBody);
  if (!answer) return false;
  // `#<id>` anywhere: the unambiguous form.
  if (new RegExp(`#${note.id}(?!\\d)`).test(answer)) return true;
  // What an answer has to quote. A digest entry's body is title, location and
  // detail run together, and no answer writes all three back; its title is the
  // name a person cites. `matchText` exists so the association compares against
  // that rather than against a concatenation nothing would ever reproduce.
  const head = strippedBody(note.matchText ?? note.body)
    .slice(0, 80)
    .trim();
  // A quote of the note's opening, long enough not to match by accident. Fourteen
  // characters is roughly two words and holds no wording that appears in a summary.
  if (head.length >= 14 && answer.includes(head)) {
    // "Not by accident" was too generous. The uniqueness test below only guarded the
    // author-plus-run path, so this shorter quote returned before it ran: an answer naming
    // one finding while quoting shared characters closed its sibling too. Both textual
    // forms go through the same ambiguity check now, which is the only way the "unique
    // association" rule means anything.
    return !sharedWithSibling(head, note, siblings);
  }
  // The author plus a distinctive run. The comment above claimed this from the start and
  // the code never did it: it matched a bare 24-character prefix against every answer,
  // with no author test at all. Twenty-four characters is not distinctive -- two findings
  // that open "The controller index is out of" and "The controller index is out of sync"
  // share it -- so answering one marked the other answered too. The author has to be
  // named *and* the run has to be long enough that a shared opening is not enough.
  // Two shapes reach this function: the mapped finding objects built here, which carry
  // `author`, and the raw API comments, whose author is `user.login`. Reading only
  // `note.author` silently returned false for every issue comment -- the check looked
  // like it worked and answered nothing, which is the same failure it was added to
  // prevent.
  const author = String(note.author ?? note.user?.login ?? "").toLowerCase();
  if (!author) return false;
  const namesAuthor = answer.toLowerCase().includes(author);
  // The run has to be unique among the notes it could be answering. Naming the author and
  // quoting forty shared characters is still ambiguous when two findings by that author
  // open the same way: the answer names one and quotes both, so both were marked answered
  // and the second went unread. `siblings` is the other findings on the surface; if any of
  // them starts with the same run, the answer has not distinguished this note and the
  // association is a guess -- which is the thing this whole function exists to refuse.
  const run = head.slice(0, 40).toLowerCase();
  if (run.length < 24) return false;
  if (sharedWithSibling(run, note, siblings)) return false;
  return namesAuthor && answer.toLowerCase().includes(run);
}

/// Whether `text` is also the opening of another finding on the same surface.
///
/// A quoted run that fits two notes has not named either of them, and treating it as an
/// answer marks the sibling handled when nobody handled it. Both textual association
/// forms call this, because a rule enforced on one of two paths is not enforced.
function sharedWithSibling(text, note, siblings) {
  const needle = String(text ?? "").toLowerCase();
  if (needle.length < 14) return false;
  return siblings.some((other) => {
    if (other === note || other.id === note.id) return false;
    const otherHead = strippedBody(other.body ?? "").toLowerCase();
    return otherHead.startsWith(needle);
  });
}

/**
 * Findings written into a review body rather than an inline thread.
 *
 * A review body is a finding unless it is a status template -- approvals and "reviews
 * completed" summaries carry no finding, and reporting those would make the list
 * unreadable in the other direction. It is answered when a later comment from `me`, on
 * any surface, names it: a review body has no reply link at all, so the association has
 * to be textual, the same way it is for issue comments.
 *
 * Separate from `coverage` because it is its own question with its own history. The
 * collection existed from the start and nothing read it, so a finding here was
 * gathered, stored, and dropped -- `openFindings` and `printReport` both ignored it and
 * the gate exited 0. Folding the answer check into `coverage` inline pushed that
 * function over the complexity threshold, which is the signal to name the concern.
 */
/**
 * An `APPROVED` review whose body carries no finding.
 *
 * `LGTM`, "Ship it", "Looks good to me" -- there is no finding here and nobody owes an
 * answer, so counting one as an unaddressed review body fails the gate over a clean
 * approval. The state alone cannot decide it: a review may approve *and* raise
 * something ("LGTM apart from the leak in `drag.rs`"), and discarding that would be the
 * false negative this whole file exists to prevent.
 *
 * The test is a closed allowlist of phrases, plus an 80-character cap. It is *not* a
 * substance check: there is no keyword scan and no clause structure to fail. It used to
 * be one -- short, no path, no severity word, no request word -- and each keyword added
 * caught one example while missing the next. "LGTM, but this can hang forever." names no
 * severity word and asks nothing, so it was discarded and a finding went unread. An
 * allowlist cannot fail that way: anything not on it is a finding and gets read. Wrong in
 * that direction only costs a reader one line.
 *
 * The cap is the only length-influenced term, and it is a guard rather than the test: an
 * approval-only phrase is short by nature, so a long body that merely opens with "LGTM"
 * is carrying something.
 */
function isBareApproval(review) {
  const state = String(review.state ?? "").toUpperCase();
  if (state !== "APPROVED") return false;
  if (String(review.body ?? "").trim().length === 0) return true;
  const opening = openingOf(review.body);
  // A closed list of approval-only phrases, and nothing else. This was open in the other
  // direction -- short, no path, no severity word, no request word -- and each keyword
  // added to it caught one example while missing the next: "LGTM, but this can hang
  // forever." names no severity word and asks for nothing, so it was discarded and a
  // finding went unread. An allowlist cannot fail that way. Anything an approver writes
  // that is not on this list is a finding and gets read, which costs one line of report
  // and is the side to err on.
  //
  // Length is still a guard: an approval-only phrase is short by nature, and a long body
  // that merely opens with "LGTM" is carrying something.
  if (opening.length > 80) return false;
  return /^(?:lgtm|lgtm\.|looks good|looks good to me|looks fine|ship it|shipit|approved|approve|nice work|great work|great|best|beautiful|excellent|perfect|awesome|no notes|no concerns|nothing to add|all good|good to go|sounds good|rubber stamp|\+1|:\+1:|:thumbsup:|:shipit:)[\s.!]*$/i.test(
    opening,
  );
}

/**
 * The findings a review body lists, when it is a digest rather than one note.
 *
 * CodeRabbit posts a review whose body is a *summary* of every finding it made, and the
 * inline comments under it are only those it attached to a line. A body carrying thirty
 * findings was counted as one, so `unaddressedReviewBodies` read "9" on a PR with two
 * hundred open items and the report looked far better than the PR was. That is the worst
 * direction for this file to be wrong in.
 *
 * Two shapes are recognised, both of which give each finding its own title so it can be
 * triaged and cited separately: the `<li><div><strong>Title</strong></div><div>file, lines
 * N</div><div>what is wrong</div>` blocks the summariser writes, and the plain numbered
 * list of links under an "Actionable comments" heading, whose entries are the inline
 * findings and are already counted from `pulls/<n>/comments`.
 *
 * Anything else -- a human's review, a bot that writes prose -- stays one finding, which
 * is the conservative reading: no review is ever counted as fewer items than it names.
 */
export function findingsInReviewBody(body) {
  const text = String(body ?? "");
  if (!text.trim()) return [];
  const titled = [
    ...text.matchAll(
      /<li><div><strong>([\s\S]*?)<\/strong><\/div>\s*<div>([\s\S]*?)<\/div>\s*<div>([\s\S]*?)<\/div>/g,
    ),
  ].map((match) => ({
    title: stripTags(match[1]).trim(),
    where: stripTags(match[2])
      .replace(/\s*·\s*/g, " · ")
      .trim(),
    detail: stripTags(match[3]).trim(),
  }));
  if (titled.length > 0) return titled;
  // CodeRabbit's collapsed overflow uses file summaries and markdown headings,
  // rather than the <li> digest above. Remove embedded agent prompts first: they
  // repeat the findings and must not create extra entries or become answer text.
  const collapsed = text.replace(
    /<!-- ai-agent-prompt:start -->[\s\S]*?<!-- ai-agent-prompt:end -->/g,
    "",
  );
  const tokens = collapsed.matchAll(
    /<summary>([^<\n]+):\s*\d+<\/summary>|`(\d+(?:-\d+)?)`:\s*\*\*[\s\S]*?\*\*\s*·[^\n]*\n\s*\*\*([^\n*]+)\*\*\s*\n([\s\S]*?)(?=<!-- cr-comment:|\n---\s*\n|<\/dd>|$)/g,
  );
  let file = "";
  const overflow = [];
  for (const token of tokens) {
    if (token[1]) {
      file = token[1].trim();
    } else if (file) {
      overflow.push({
        title: stripTags(token[3]).trim(),
        where: `${file}, lines ${token[2]}`,
        detail: stripTags(token[4]).trim(),
      });
    }
  }
  if (overflow.length > 0) return overflow;
  // The link-only list. Each entry names a finding that was *also* posted inline, so it
  // is reported for completeness and does not double-count: the caller labels these.
  const linked = [
    ...text.matchAll(
      /<li><a href="[^"]*#discussion_r\d+">([\s\S]*?)<\/a>\s*\(<a href="[^"]*blob\/[^"]*">\s*<code>([\s\S]*?)<\/code>/g,
    ),
  ].map((match) => ({
    title: stripTags(match[1]).trim(),
    where: stripTags(match[2]).trim(),
    detail: "",
    inline: true,
  }));
  return linked;
}

function stripTags(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function reviewBodyFindings({ comments, reviews, issueComments, me }) {
  const everyComment = [
    ...comments.map((comment) => ({
      login: comment.user?.login,
      at: comment.created_at,
      body: comment.body,
    })),
    ...issueComments.map((comment) => ({
      login: comment.user?.login,
      at: comment.created_at,
      body: comment.body,
    })),
  ];
  const findings = reviews
    .filter((review) => (review.body ?? "").trim().length > 0)
    .filter((review) => review.user?.login !== me)
    .filter((review) => !looksLikeStatusPost(review.body))
    // An approval with nothing in it is not a finding. Kept separate from
    // `looksLikeStatusPost` because the question is different: that one asks "is this
    // body an announcement?", this asks "is there anything here to answer at all?".
    .filter((review) => !isBareApproval(review))
    // One entry per finding the body names, not one per review. A digest carrying
    // thirty findings is thirty things to triage, and counting it as one is how this
    // report came to say "9 review bodies" about a PR with far more open than that.
    .flatMap((review) => {
      const named = findingsInReviewBody(review.body);
      if (named.length === 0)
        return [
          {
            kind: "review-body",
            id: review.id,
            author: review.user?.login ?? "unknown",
            submitted: review.submitted_at,
            excerpt: firstLine(review.body),
            body: review.body,
          },
        ];
      return named.map((finding, index) => ({
        kind: "review-body-finding",
        id: `${review.id}-${index}`,
        reviewId: review.id,
        author: review.user?.login ?? "unknown",
        submitted: review.submitted_at,
        excerpt: finding.title,
        where: finding.where,
        matchText: finding.title,
        body: `${finding.title}\n\n${finding.where}\n\n${finding.detail}`.trim(),
        // The inline-linked entries are already counted from `pulls/<n>/comments`, so
        // they are reported but do not add to the total a second time.
        inline: Boolean(finding.inline),
      }));
    });
  // Built before the answer check, so `namesTheNote` can see the whole surface and refuse
  // an association that would also fit a sibling. Ten findings here open alike, so a
  // per-note check cannot tell which one an answer meant.
  return findings.map((review) => ({
    ...review,
    responded: everyComment.some(
      (later) =>
        later.login === me &&
        String(later.at ?? "") > String(review.submitted ?? "") &&
        namesTheNote(later.body, review, findings),
    ),
  }));
}

/**
 * Findings posted as ordinary issue comments.
 *
 * The association between a note and its answer is explicit, not temporal. The test
 * used to be "a comment from `me` exists whose timestamp is later", and if notes A and
 * B both arrived before a comment answering only A, both were marked responded and
 * `unaddressedIssueComments` came back empty while B had no answer. An issue-comment
 * thread has no reply links, so `namesTheNote` is the only honest test: the answer
 * cites `#<id>`, quotes the note's opening, or names its author with a distinctive run
 * of it. Anything weaker is a guess, and a guess in this direction reports a finding as
 * handled when nobody handled it.
 */
function issueCommentFindings(issueComments, me) {
  const findings = issueComments
    .filter((comment) => comment.user?.login !== me)
    // Status posts and rate-limit notices carry no finding; a finding's opening line
    // names what it found. This keeps the list readable without dropping anything that
    // reads like a report.
    .filter((comment) => !looksLikeStatusPost(comment.body));
  // An issue comment can carry the same digest a review body does. Counting it as one
  // finding meant an answer to any one entry marked the whole comment answered, and the
  // other entries disappeared from the open count. Each named finding gets its own
  // synthetic id so it can be answered, and left open, on its own.
  return findings.flatMap((comment) => {
    // Bots can replace an issue-comment summary in place, preserving its id and
    // creation time. An answer to the old body cannot attest to the new one.
    // Conservatively reopen after any edit: GitHub does not provide the prior
    // body here to distinguish a substantive change from a formatting edit.
    const currentRevision = comment.updated_at ?? comment.created_at;
    const named = findingsInReviewBody(comment.body);
    if (named.length < 2) {
      return [
        {
          kind: "issue-comment",
          id: comment.id,
          author: comment.user?.login ?? "unknown",
          submitted: comment.created_at,
          excerpt: firstLine(comment.body),
          body: comment.body,
          responded: issueComments.some(
            (later) =>
              later.user?.login === me &&
              String(later.created_at ?? "") > String(currentRevision ?? "") &&
              namesTheNote(later.body, comment, findings),
          ),
        },
      ];
    }
    const entries = named.map((finding, index) => ({
      kind: "issue-comment-finding",
      id: `${comment.id}-${index}`,
      author: comment.user?.login ?? "unknown",
      submitted: comment.created_at,
      excerpt: finding.title,
      where: finding.where,
      matchText: finding.title,
      body: `${finding.title}\n\n${finding.where}\n\n${finding.detail}`.trim(),
    }));
    return entries.map((entry) => ({
      ...entry,
      responded: issueComments.some(
        (later) =>
          later.user?.login === me &&
          String(later.created_at ?? "") > String(currentRevision ?? "") &&
          namesTheNote(later.body, entry, entries),
      ),
    }));
  });
}

/**
 * Threads where the reviewer had the last word after an answer.
 *
 * "The other side spoke last" is not by itself a disagreement -- a bot thanking you for
 * a fix speaks last too -- so the verdicts decide, and the ambiguous middle is reported
 * as `comment` rather than guessed either way.
 */
function pushbackFindings(roots, replies, me) {
  const pushback = [];
  for (const root of roots) {
    const thread = [root, ...(replies.get(root.id) ?? [])].sort((a, b) =>
      a.created_at < b.created_at ? -1 : 1,
    );
    const last = thread[thread.length - 1];
    if (!last || last.id === root.id) continue;
    if (last.user?.login === me) continue;
    const answeredBefore = thread
      .slice(0, -1)
      .some((comment) => comment.user?.login === me);
    if (!answeredBefore) continue;
    // Everything the reviewers said *after* the human's latest answer, not just the
    // final comment. Taking only the last one meant a neutral follow-up ("Additional
    // analysis attached") hid the disagreement before it: the verdict came back
    // `comment` and the gate passed with the rejection unanswered. A later human
    // answer still closes it, because the slice starts after that answer.
    const lastAnswer = thread
      .map((comment) => comment.user?.login === me)
      .lastIndexOf(true);
    const since = thread.slice(lastAnswer + 1);
    // A disagreement wins over an agreement that came before it. Taking the first
    // non-comment verdict meant "Thanks for the fix." followed by "Still not fixed"
    // reported `agrees`, and `openFindings` scores zero -- the gate passed on a thread
    // whose last word was a rejection. The reviewer still holds the finding open, so
    // any disagree in the slice decides it; only when there is none does an agreement.
    const classified = since.map((comment) => ({
      comment,
      kind: verdictOf(comment.body),
    }));
    const selected = [...classified]
      .reverse()
      .find((entry) => entry.kind === "disagrees") ??
      classified.find((entry) => entry.kind === "agrees") ?? {
        comment: last,
        kind: "comment",
      };
    pushback.push({
      kind: selected.kind,
      id: selected.comment.id,
      answers: root.id,
      author: selected.comment.user?.login ?? "unknown",
      path: root.path ?? null,
      line: root.line ?? null,
      excerpt: firstLine(selected.comment.body),
    });
  }
  return pushback;
}

export function coverage({ comments, reviews, issueComments = [], me }) {
  const { roots, orphanReplies, inferred } = threadRoots(comments);
  // Explicit links plus the inferred ones the force push severed. Before this, the fold
  // that stopped an orphan being counted as a *finding* also dropped the only record
  // that the root had been answered: `repliesByParent` reads `in_reply_to_id`, which is
  // exactly what a force push nulls, so an inferred pair left the root reported
  // unanswered while the reply that answered it had been folded away -- and an inferred
  // bot pushback ("Thanks, but the finding remains") vanished with it, so the gate
  // reported zero open findings over a finding that had been rejected.
  //
  // Merged rather than substituted: a root can have both an explicit reply and an
  // inferred one, and every reader below wants the union.
  const replies = repliesByParent(comments);
  for (const [rootId, list] of inferred) {
    // A folded comment can itself have explicit children. Move those children
    // with it: leaving them keyed by an ID removed from `roots` loses both human
    // answers and reviewer pushback on that part of the surviving thread.
    const children = list.flatMap((comment) => replies.get(comment.id) ?? []);
    replies.set(rootId, [...(replies.get(rootId) ?? []), ...list, ...children]);
  }

  // A root finding is answered when *the reviewer of this PR* replied to it. A bot adding a
  // note to its own finding is not an answer, and neither is a bot replying to another bot.
  // Only a reply from the login running the loop closes a finding, because that login is the
  // one that owes the answer.
  const unanswered = roots
    .filter((comment) => comment.user?.login !== me)
    .filter(
      (comment) =>
        !(replies.get(comment.id) ?? []).some((r) => r.user?.login === me),
    )
    .map((comment) => ({
      kind: "unanswered",
      id: comment.id,
      author: comment.user?.login ?? "unknown",
      path: comment.path ?? null,
      line: comment.line ?? null,
      excerpt: firstLine(comment.body),
    }));

  const pushback = pushbackFindings(roots, replies, me);

  // Review bodies and plain issue comments are a surface with no thread at all, so a
  // finding can live there and never appear in the two lists above.
  const bodies = reviewBodyFindings({ comments, reviews, issueComments, me });

  // Issue comments were named in the comment above from the start but never fetched,
  // and that is the gap that made "unanswered: 0" true of the wrong population:
  // CodeRabbit posts "review comments that did not fit the review summary" as a plain
  // issue comment, and CodeAnt posts PR Risk and Nitpicks the same way. Eleven real
  // findings on this PR lived only there and the counter could not see one of them.
  //
  // `responded` needs an *association*, not merely a later comment.
  //
  // This used to be "a comment from `me` exists whose timestamp is later". If notes A
  // and B both arrive before a human comment answering only A, that test marks both
  // responded and `unaddressedIssueComments` comes back empty while B has no answer.
  // An issue-comment thread has no reply links, so the association has to be explicit:
  // the answering comment names the note it answers -- by quoting its opening, by
  // `#<id>`, or by naming its author and the excerpt. Anything weaker is a guess, and
  // a guess in this direction says a finding was handled when it was not.
  const issueNotes = issueCommentFindings(issueComments, me);

  return {
    roots: roots.length,
    // Comments whose parent the force push took with it, now folded into a root.
    orphanReplies,
    unanswered,
    pushback,
    reviewBodies: bodies,
    // The inferred root/reply pairings, exposed so a test can assert which comment the
    // fold chose as the head rather than inferring it from a status.
    replyPairs: [...inferred],
    // A digest entry that *is* an inline finding is already counted from
    // `pulls/<n>/comments`; counting it here as well left an answered inline root
    // reported open under a synthetic id, and the CLI failed on a finding that had
    // been answered. Independent body findings are still counted.
    unaddressedReviewBodies: bodies.filter(
      (body) => !body.responded && !body.inline,
    ),
    issueComments: issueNotes,
    unaddressedIssueComments: issueNotes.filter((note) => !note.responded),
  };
}

/**
 * Whether an issue comment is a status post rather than a finding.
 *
 * Inverted on purpose: a comment counts as a finding unless it matches a *known*
 * status template. The first version of this asked the opposite question -- does the
 * opening look like a finding? -- and that silently dropped real ones. It missed
 * CodeAnt's PR Risk and Nitpicks bodies, which open with a logo link in the heading;
 * it missed CodeRabbit's round-three reply, which opens with an @mention; and it
 * missed DeepSource's summary. A gate that ignores findings because their first line
 * was unforeseen is worse than one that over-reports, because nobody re-reads the
 * comments it claims to have covered.
 *
 * So the templates below are the status posts these bots post on every PR. Anything
 * else that a bot wrote is reported, and a human reads it.
 */
function openingOf(body) {
  const text = String(body ?? "");
  const opening = text
    .replace(/<!--[\s\S]*?-->/g, "")
    // Only the *analysis* sections, by their summary line. Stripping every `<details>`
    // block removed real findings: bots collapse their finding text into one, so a
    // comment whose whole body was `<details><summary>Finding</summary>The clip
    // leaks.</details>` reduced to an empty string and was classified as a status
    // post -- discarded, and the CLI exited 0 with the finding unread.
    //
    // Two passes, because the container can nest. Both patterns are non-greedy and
    // anchored on a summary this repository's bots actually emit; anything else is
    // left in place, which can only make a comment look *less* like a status post.
    .replace(
      /<details>\s*<summary>\s*(?:[^<]*(?:analysis chain|learnings used|prompt to fix|based on learnings)[^<]*)\s*<\/summary>[\s\S]*?<\/details>/gi,
      "",
    )
    .replace(
      /<details>\s*<summary>\s*(?:[^<]*(?:analysis chain|learnings used|prompt to fix|based on learnings)[^<]*)\s*<\/summary>[\s\S]*?<\/details>/gi,
      "",
    )
    .replace(/^\s*>+/gm, "")
    .replace(/^\s*#{1,6}\s*/gm, "")
    .replace(/^\s*(?:-{3,}|={3,})\s*$/gm, "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/\[[!]?[A-Z ]+\]/g, "")
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Announcements that can precede a finding. Stripping the *prefix* rather than
  // discarding the body is the whole point: "Review completed. The parser still drops
  // the tail." is a finding with an announcement in front of it, and the earlier
  // whole-body template threw the finding away with the announcement and let the gate
  // pass. Applied only at the start, so a finding that merely mentions a review
  // completing is untouched.
  const stripped = opening.replace(STATUS_PREFIXES, "").trim();
  return stripped;
}

// Only the review-completion announcement. "Action performed" and "Summary by
// CodeRabbit" stay whole-body templates: their tails are status text too ("reviewed 12
// files"), so stripping the prefix would turn the tail into a finding.
const STATUS_PREFIXES =
  /^(?:Reviews? (?:completed|finished|passed)\b[.:!\s]*|#{0,6}\s*Actionable comments(?: posted \(\d+\))?(?![\w(])[.:!\s]*|#{0,6}\s*Review comments that did not fit the review summary(?: for `?[0-9a-f]{7,}`?)? \(part \d+\/\d+\)\s*)/i;

function looksLikeStatusPost(body) {
  const opening = openingOf(body);
  if (!opening) return true;
  const templates = [
    // CodeRabbit: budget notices, "action performed" replies, review-completed summaries.
    /^\[!WARNING\]?\s*Review limit reached/i,
    /^Review rate limited/i,
    /^Sorry @/i,
    /^Action (not )?(performed|completed)\b/i,
    // A *prefix*, not a whole-body match. These open with a line that says nothing and
    // then carry findings: "Review completed. The parser still drops the tail." used to
    // be discarded whole, and the gate passed with the finding unread. `STATUS_PREFIXES`
    // strips just the announcement and re-tests what is left, so a body that is only the
    // announcement still classifies as status and one with a finding under it does not.
    // `Action performed` and `Summary by CodeRabbit` are still whole-body templates.
    // An edit that re-listed them here left two identical patterns in the array, which
    // changes nothing about the result and everything about the next reader's confidence
    // that each entry is there for a reason. Restored to one each.
    /^Summar(?:y|ies) (?:by|of) CodeRabbit/i,
    // CodeAnt: quality gates, coverage, review-status and "thanks for using" footers.
    /^CodeAnt (Quality Gate|Coverage|Review Status|Quality)\b/i,
    /^Thanks for using CodeAnt/i,
    /^Quality Gate (passed|failed)/i,
    // CodeRabbit's "Review limit reached" banner, once the blockquote markers above are
    // gone, and CodeAnt's "---" separator before its footer.
    // CodeRabbit edits this banner in place, so the same comment has read "Review limit
    // reached" and "Reviews paused" at different times. A snapshot of the body goes
    // stale and the template stops matching, which is how this one survived the first
    // pass: the archived copy said one thing, the live comment another.
    /^Reviews? (paused|limit reached)/i,
    /^---$/,
    // A bot restating the human's request with its answer. `7469024573` and `7469705753`
    // are this shape: the body is the prompt, and the findings are in the linked review.
    // Not a status template, so it has to be named or it reports the asker's own words
    // back as an unaddressed finding.
    /^Question: @/i,
    /^DeepSource Code Review\b/i,
    // Others that post a verdict table and no findings.
    /^\[?!\[?Quality Gate Passed/i,
    /^SonarQube\b/i,
    /^DeepSource\b.*\bno (new )?issues/i,
    /^Code Review Summary\s*Status:\s*No Issues Found/i,
    // Review bodies that are wrappers around findings the bot posted elsewhere, rather
    // than findings themselves. Counting these as open made the new review-body surface
    // report ten notices as unread: "All reported issues were addressed", the "did not
    // fit the review summary" overflow headers that point at an inline thread, and the
    // bare section headings that precede a list. A heading with no finding under it is
    // a container, and a container is not a finding.
    /^All reported issues were addressed\b/i,
    // These are headings, and a heading is only a container when nothing follows it.
    // A body of `## Review comments that did not fit the review summary` with findings
    // listed underneath is a finding carrier and must stay -- the `(part 1/1)` overflow
    // notices that point at an inline thread are bare, and that is the difference the
    // pattern has to encode. `$` after the phrase is what makes it bare.
    /^Review comments that did not fit the review summary(?: for `?[0-9a-f]{7,}`?)? \(part \d+\/\d+\)$/i,
    /^Actionable comments$/i,
    /^CodeAnt (?:Nitpicks|PR Risk)$/i,
  ];
  if (templates.some((pattern) => pattern.test(opening))) return true;
  // `LGTM` is not a finding, and an `APPROVED` review has nothing for anyone to answer.
  // The gate used to skip only reviews whose *body* matched a status template, so a bare
  // "LGTM" approval was collected, printed as unread, and made the CLI fail -- a false
  // positive over an approval is as corrosive as a false negative over a finding,
  // because both teach the reader to ignore the count.
  //
  // The approval case is `isBareApproval`'s, not this function's: it is the one that can
  // see `review.state`. This predicate only answers for the body, and a body is a status
  // post on its content alone.
  return false;
}

/**
 * Whether a reply agrees, disagrees or says something inconclusive.
 *
 * "The other side spoke last" is not a disagreement: a bot thanking you for a fix also
 * speaks last, and so does a bot appending its analysis. Counting those as pushback makes
 * the report useless in the other direction, which is how an agent learns to ignore it.
 * The phrases are the ones these reviewers actually use, and the ambiguous middle is
 * reported as `comment` rather than guessed either way.
 */
export function verdictOf(body) {
  // Keep substantive collapsed text, but exclude the known analysis sections
  // just as the status classifier does. Stripping every details block silently
  // turned a collapsed rejection into an inconclusive comment.
  const text = openingOf(body).toLowerCase();
  // "I am leaving thread resolution to you or a maintainer" is not disagreement. It is
  // the reviewer's own policy for who presses the button, and the repository asks for it:
  // the finder resolves, the author does not. Counting it as pushback inflated the number
  // with eight reports that were, in their own words, satisfied.
  //
  // It used to be a named `deference` pattern that gated every phrase in `disagree`, and
  // that blanket exception is what let a stated defect through -- see the `ambiguousOnly`
  // comment below. The hand-off now disarms one phrase instead of all of them, so there is
  // no value to name here; the rule lives at the call site that applies it.
  const agree =
    /thanks for (the )?(fix|fixing)|thank you for (the )?fix|thanks for restoring|confirmed as addressed|verified .*addressed|marked this thread resolved|the find has been addressed|\bresolved\./;
  // A hand-off only disarms the ambiguous "I did not make the fix", which reads as
  // deference ("so I will leave resolution to a maintainer") on its own. An explicit
  // "the finding remains" is disagreement whether or not the writer also handed off
  // resolution, so it is tested apart from `disagree`: folding it in let "The finding
  // remains. I will leave thread resolution to a maintainer." pass as a comment.
  // The hedge is not a rejection. A bare `still return` used to match this reply, so "It
  // still returns zero. Let me know if you want more detail." counted as an assertion that
  // something was still wrong and the offer of help was never consulted. Precisely where
  // that pattern lived changed: at `216cfa29` it was already in `disagree` and not here,
  // so the mismatch surfaced on the line below rather than at the deflection exception.
  // The correction is recorded because I described it the other way round in the thread,
  // and a comment about a bug's history that has the history wrong is its own trap.
  // A statement of a defect is a *result*: "still returns zero", "still drops the tail",
  // "still panics". Verb forms that describe what the code does, not what it might.
  const explicitDisagreement =
    /still not (fixed|addressed)|needs (one )?correction|one correction|does not verify|finding remains|finding therefore remains|still needs|not resolved|reopen|still (?:returns|returned|drops|dropped|panics|panicked|fails|failed|leaks|leaked|throws|threw)\b/i;
  // "I'm not marking it as addressed" is a disagreement when the bot means it and a
  // stall when the bot is asking which finding it is. Six of the seven disagreements on
  // this PR were the stall: a repair reply to a review request that had no question in
  // it, which answered "`4820272464` identifies this review comment. Would you like me
  // to explain the finding, recheck the code, or ...". Those are not findings on the
  // code and the author owes them nothing, so counting them made the gate noisy enough
  // to ignore -- which is the failure mode this report exists to avoid.
  const deflecting =
    /(would you like me to|what would you like me to do|identifies? (this|the) review comment|is (this|the) review comment(\u2019s|'s)? id|let me know (which|if you))/i;
  const disagree =
    /not marking (this|the finding|it)? ?as addressed|still not (fixed|addressed)|needs (one )?correction|one correction|still appears to|still return|does not verify|please make|i\u2019m not marking|i am not marking|finding remains|finding therefore remains|still needs|not resolved|reopen|i did not make the fix/;
  // Order matters: a reply can thank the author for one thing and report a correction
  // in the same breath ("Thanks. The report is present, but the finding remains"). The
  // disagreement wins, because an unresolved finding is the actionable half.
  // A repair reply is checked first: it is a question about which finding is meant, and
  // it closes nothing. Reporting it as disagreement claimed the finding was open when the
  // bot had simply not been told which one to look at.
  // A substantive rejection wins over an offer of help; the weaker hedge does not.
  //
  // The two shapes this has to keep apart are nearly identical on the page:
  //
  //   "Still not fixed. Let me know if you want more detail."        -> disagrees
  //   "What would you like me to do with comment `4`? I'm not
  //    marking the finding as addressed based on the code I read."   -> comment
  //
  // The first states a defect and then offers help; treating the offer as deflection
  // returned "comment" and the finding counted as closed. The second is the stall
  // formula -- it asks which finding is meant and hedges on the button -- and counting
  // it as pushback claimed findings the author was never told how to close.
  //
  // `explicitDisagreement` is the line between them: it holds the phrases that assert
  // something is still wrong ("still not fixed", "finding remains", "not resolved"),
  // while the stall's hedge ("not marking ... as addressed") lives only in `disagree`.
  // So the deflection exception is skipped for the substantive form and kept for the
  // hedge, which is what both fixtures require.
  if (!explicitDisagreement.test(text) && deflecting.test(text))
    return "comment";
  if (explicitDisagreement.test(text)) return "disagrees";
  // The hand-off only disarms the one phrase that is genuinely ambiguous, not every
  // rejection `disagree` knows. As a blanket exception it swallowed real findings: "The
  // function still appears to return zero; please make this correction. I will leave
  // thread resolution to a maintainer." states a defect, asks for a fix, and then defers
  // the *resolution* -- a deferral of the button, not of the finding. The old rule
  // returned `comment` and the gate passed over it.
  //
  // `I did not make the fix` is the phrase that needs the exception: on its own it reads
  // as "I did not write a fix", which is deference, and only a hand-off makes that
  // reading plausible. Everything else in `disagree` asserts something is wrong and is
  // actionable whether or not the writer also defers the button.
  const ambiguousOnly = /i did not make the fix/;
  const stated = text.replace(ambiguousOnly, "");
  if (disagree.test(stated)) return "disagrees";
  if (agree.test(text)) return "agrees";
  return "comment";
}

/**
 * The body with markup removed, for comparing one comment against another.
 *
 * Separate from `firstLine` because that one truncates for display and the comparison
 * must not: folding is decided on the full text.
 */
function strippedBody(body) {
  return String(body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<details>[\s\S]*?<\/details>/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function firstLine(body) {
  // Deliberately the *same* normalization the status filter uses, so the excerpt a
  // reader sees in the report is exactly the text the template was matched against.
  // They used to be separate chains, and `firstLine` was missing the bold strip: the
  // body `**Review comments that did not fit the review summary for \`35381f28\` (part
  // 1/1)**` was excluded by the filter, whose pattern expects the phrase with the
  // asterisks gone -- and then shown in the report with them back, under a heading that
  // claimed it had not been followed up. A one-line invariant is cheaper than two
  // chains that have to be kept in step: whatever the excerpt says is what was matched.
  return openingOf(body).slice(0, 120);
}

function parseArgs(argv) {
  const options = { json: false, maxOpen: 0, pr: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") options.json = true;
    else if (arg === "--max-open") {
      const value = Number(argv[(index += 1)]);
      if (!Number.isInteger(value) || value < 0)
        fail(2, "--max-open wants a whole number");
      options.maxOpen = value;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    } else if (/^\d+$/.test(arg)) options.pr = arg;
    else fail(2, `unexpected argument ${arg}\n${USAGE}`);
  }
  if (!options.pr) fail(2, `a pull request number is required\n${USAGE}`);
  return options;
}

/**
 * How many findings the run leaves open, and whether that should fail it.
 *
 * A disagreement is open even though it was answered, because the answer was
 * rejected; everything the human answered without pushback is closed. This is the
 * only part of the script that decides an exit code, so it is a named function with
 * its own tests rather than an expression inside `main` - the counter runs against a
 * PR that currently has nothing open, and a mutation that made it return zero
 * everywhere would have gone unnoticed by the live run.
 */
export function openFindings(report) {
  const disagreed = report.pushback.filter((item) => item.kind === "disagrees");
  // The issue-comment surface counts too. It was omitted, so a PR whose only findings
  // were posted as issue comments scored zero open and the gate passed on nothing.
  const notes = report.unaddressedIssueComments?.length ?? 0;
  // And so do review bodies. `coverage` collected them from the start and nothing ever
  // read the collection: a finding written into a review body rather than an inline
  // thread was gathered, stored, and then left out of both the count and the printed
  // report, so the gate exited 0 with it unread. This is the same omission as the
  // issue-comment one above, one surface further out.
  const bodyFindings = report.unaddressedReviewBodies?.length ?? 0;
  return report.unanswered.length + disagreed.length + notes + bodyFindings;
}

export function shouldFail(report, maxOpen) {
  return openFindings(report) > maxOpen;
}

/** One `UNANSWERED` or pushback line per finding. */
export function formatFinding(item) {
  const label = {
    unanswered: "UNANSWERED",
    disagrees: "PUSHBACK  ",
    agrees: "AGREED    ",
    comment: "INCONCLUSIVE",
    "issue-comment": "NOT FOLLOWED UP",
    "issue-comment-finding": "NOT FOLLOWED UP",
    "review-body": "NOT FOLLOWED UP",
    "review-body-finding": "NOT FOLLOWED UP",
  }[item.kind];
  const location = item.where ?? `${item.path ?? "?"}:${item.line ?? "?"}`;
  return `\n  ${label} #${item.id} ${item.author} ${location}\n    ${item.excerpt}\n`;
}

function printFinding(item) {
  process.stdout.write(formatFinding(item));
}

function printReport(repo, pr, me, comments, reviews, report) {
  const count = (kind) =>
    report.pushback.filter((item) => item.kind === kind).length;
  process.stdout.write(`review-coverage: ${repo} #${pr} as ${me}\n`);
  process.stdout.write(
    `  ${comments.length} inline comments, ${reviews.length} reviews\n`,
  );
  process.stdout.write(
    `  ${report.unanswered.length} unanswered, ${count("disagrees")} answered back, ` +
      `${count("agrees")} agreed, ${count("comment")} inconclusive\n`,
  );
  process.stdout.write(
    `  ${report.issueComments.length} issue-comment findings, ` +
      `${report.unaddressedIssueComments.length} with no follow-up\n`,
  );
  process.stdout.write(
    `  ${report.reviewBodies.length} review-body findings, ` +
      `${report.unaddressedReviewBodies.length} with no follow-up\n`,
  );
  for (const item of report.unanswered) printFinding(item);
  for (const item of report.pushback) printFinding(item);
  for (const item of report.unaddressedIssueComments) printFinding(item);
  for (const item of report.unaddressedReviewBodies) printFinding(item);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  // Both reads can fail the way `ghJson` documents: no authentication, no network, or
  // a directory that is not a repository. Left uncaught they surfaced as a stack trace
  // and exit 1, which this tool reserves for "findings are open" -- the one signal a
  // reader must be able to trust. Exit 2 is the documented unreadable case.
  const readGh = (args) => {
    try {
      const out = execFileSync("gh", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return out.trim();
    } catch (error) {
      console.error(
        `review-coverage: could not read ${args.join(" ")}: ${error.message}`,
      );
      process.exit(2);
    }
  };
  const repo = readGh([
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "-q",
    ".nameWithOwner",
  ]);
  const me = readGh(["api", "user", "-q", ".login"]);
  const comments = ghCollection(`repos/${repo}/pulls/${options.pr}/comments`);
  const reviews = ghCollection(`repos/${repo}/pulls/${options.pr}/reviews`);
  // The surface that was missing. Inline threads are `pulls/<n>/comments`; findings
  // posted as ordinary issue comments are `issues/<n>/comments`, and on this PR eleven
  // of them exist that the counter could not see.
  const issueComments = ghCollection(
    `repos/${repo}/issues/${options.pr}/comments`,
  );
  const report = coverage({ comments, reviews, issueComments, me });

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ pr: Number(options.pr), repo, me, ...report }, null, 2)}\n`,
    );
  } else {
    printReport(repo, options.pr, me, comments, reviews, report);
  }
  process.exit(shouldFail(report, options.maxOpen) ? 1 : 0);
}

// `file://${path}` is not the module URL on Windows, and not on POSIX for any path
// a URL percent-encodes. The CLI then never ran: it exited 0 without fetching
// anything, so `--max-open N` passed on a PR with every finding still open.
//
// Comparing the two URLs as strings is still not enough, because they are resolved
// differently: `import.meta.url` is the real path, while `process.argv[1]` keeps the path
// as typed. Through a symlinked directory or a symlinked file the two disagree --
// `file:///tmp/link/m.mjs` against `file:///tmp/real/m.mjs` -- and the guard silently
// turns the CLI back into a no-op with the same exit-0 consequence as the Windows bug it
// replaced. Both sides go through `realpathSync` so a symlinked checkout or a symlinked
// tool directory behaves like the real one.
//
// `process.argv[1]` is absent when this module is imported from `node -e` or from a
// parent process that set no script argument, and `realpathSync(undefined)` throws
// ENOENT before the comparison can be false. Resolving is therefore guarded: no
// argument means "not the entry point", not a crash on import.
const entryPoint = () => {
  if (!process.argv[1]) return false;
  try {
    return (
      pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
    );
  } catch {
    // A path that does not resolve is not this module either.
    return false;
  }
};
if (entryPoint()) main();
