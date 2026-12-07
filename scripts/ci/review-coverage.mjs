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
  const replies = new Set();
  for (const group of byAnchor.values()) {
    if (group.length < 2) continue;
    // The earliest comment is the finding; the ones after it are candidates for
    // the reply fold. `roots` arrives in the order the API pages happened to
    // return, which is not a guarantee, so order it here rather than trust it.
    const [first, ...later] = [...group].sort((a, b) =>
      String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")),
    );
    const head = firstLine(first.body);
    if (!head) continue;
    for (const comment of later) {
      if (looksLikeReply(comment, head)) replies.add(comment.id);
    }
  }
  return {
    roots: roots.filter((comment) => !replies.has(comment.id)),
    orphanReplies: replies.size,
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
  const opening = firstLine(comment.body);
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
  // "I did" and "I have" answer a finding; "I did not" and "I have not" report one,
  // which is the form a reviewer uses to say a fix is still wrong. The earlier
  // alternation listed both verbs without that distinction, so a finding opening
  // "I have found..." would have been folded as an answer.
  return /^(?:@|you(?:'re|’re| are)|thanks|thank you|fixed|agreed|verified|confirmed)\b/i.test(
    opening,
  );
}

export function coverage({ comments, reviews, me }) {
  const replies = repliesByParent(comments);
  const { roots, orphanReplies } = threadRoots(comments);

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

  // A thread the other side spoke in last, after an answer, is pushback. The thread can be
  // resolved; its last word is still the disagreement.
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
    pushback.push({
      kind:
        since
          .map((comment) => verdictOf(comment.body))
          .find((kind) => kind !== "comment") ?? "comment",
      id: last.id,
      answers: root.id,
      author: last.user?.login ?? "unknown",
      path: root.path ?? null,
      line: root.line ?? null,
      excerpt: firstLine(last.body),
    });
  }

  // Review bodies and plain issue comments are a surface with no thread at all, so a finding
  // can live there and never appear in the two lists above.
  const bodies = reviews
    .filter((review) => (review.body ?? "").trim().length > 0)
    .filter((review) => review.user?.login !== me)
    .map((review) => ({
      kind: "review-body",
      id: review.id,
      author: review.user?.login ?? "unknown",
      submitted: review.submitted_at,
      excerpt: firstLine(review.body),
    }));

  return {
    roots: roots.length,
    // Comments whose parent the force push took with it, now folded into a root.
    orphanReplies,
    unanswered,
    pushback,
    reviewBodies: bodies,
  };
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
  const text = String(body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<details>[\s\S]*?<\/details>/g, "")
    .toLowerCase();
  // "I am leaving thread resolution to you or a maintainer" is not disagreement. It is
  // the reviewer's own policy for who presses the button, and the repository asks for
  // it: the finder resolves, the author does not. Counting it as pushback inflated the
  // number with eight reports that were, in their own words, satisfied.
  const deference =
    /leaving (the )?(thread )?resolution|leave (the )?(thread )?resolution|leaving that to (you|a maintainer)|resolve (it|this) (at )?your (discretion|convenience)/;
  const agree =
    /thanks for (the )?(fix|fixing)|thank you for (the )?fix|thanks for restoring|confirmed as addressed|verified .*addressed|marked this thread resolved|the find has been addressed|\bresolved\./;
  // "I did not make the fix" is ambiguous on its own: it opens "so I will leave
  // resolution to a maintainer", which is deference, and "so the finding remains",
  // which is not. Only the second is a disagreement, so the deference test is applied
  // first and the ambiguous phrase only counts once that has failed.
  const handedOff = deference.test(text);
  // A hand-off only disarms the ambiguous "I did not make the fix", which reads as
  // deference ("so I will leave resolution to a maintainer") on its own. An explicit
  // "the finding remains" is disagreement whether or not the writer also handed off
  // resolution, so it is tested apart from `disagree`: folding it in let "The finding
  // remains. I will leave thread resolution to a maintainer." pass as a comment.
  const explicitDisagreement =
    /still not (fixed|addressed)|needs (one )?correction|one correction|does not verify|finding remains|finding therefore remains|still needs|not resolved|reopen/i;
  const disagree =
    /not marking (this|the finding|it)? ?as addressed|still not (fixed|addressed)|needs (one )?correction|one correction|still appears to|still return|does not verify|please make|i\u2019m not marking|i am not marking|finding remains|finding therefore remains|still needs|not resolved|reopen|i did not make the fix/;
  // Order matters: a reply can thank the author for one thing and report a correction
  // in the same breath ("Thanks. The report is present, but the finding remains"). The
  // disagreement wins, because an unresolved finding is the actionable half.
  if (explicitDisagreement.test(text)) return "disagrees";
  if (!handedOff && disagree.test(text)) return "disagrees";
  if (agree.test(text)) return "agrees";
  return "comment";
}

function firstLine(body) {
  const text = String(body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    // `<details>` holds the reasoning, the prompt scaffolding and the vendor's own
    // analysis chain. Stripped first, or the excerpt of a real finding reads
    // "Analysis chain", which names nothing.
    .replace(/<details>[\s\S]*?<\/details>/g, "")
    .replace(/<[^>]+>/g, "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return (text ?? "").slice(0, 120);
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
  return report.unanswered.length + disagreed.length;
}

export function shouldFail(report, maxOpen) {
  return openFindings(report) > maxOpen;
}

/** One `UNANSWERED` or pushback line per finding. */
function printFinding(item) {
  const label = {
    unanswered: "UNANSWERED",
    disagrees: "PUSHBACK  ",
    agrees: "AGREED    ",
    comment: "INCONCLUSIVE",
  }[item.kind];
  const place = `${item.author} ${item.path ?? "?"}:${item.line ?? "?"}`;
  process.stdout.write(`\n  ${label} ${place}\n    ${item.excerpt}\n`);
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
  for (const item of report.unanswered) printFinding(item);
  for (const item of report.pushback) printFinding(item);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repo = execFileSync(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
    { encoding: "utf8" },
  ).trim();
  const me = execFileSync("gh", ["api", "user", "-q", ".login"], {
    encoding: "utf8",
  }).trim();
  const comments = ghCollection(`repos/${repo}/pulls/${options.pr}/comments`);
  const reviews = ghCollection(`repos/${repo}/pulls/${options.pr}/reviews`);
  const report = coverage({ comments, reviews, me });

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
if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
