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

const USAGE = `Usage: node scripts/ci/review-coverage.mjs [--json] [--max-open <n>] <pr>`;

function fail(code, message) {
  process.stderr.write(`review-coverage: ${message}\n`);
  process.exit(code);
}

/** Run `gh api --paginate` and decode every page, because the output is concatenated JSON. */
function apiPages(path) {
  let out;
  try {
    out = execFileSync("gh", ["api", "--paginate", path], {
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
      `gh api ${path} failed: ${stderr.trim().split("\n")[0] || error.message}`,
    );
  }
  const decoder = new JSONDecoder();
  const items = [];
  let index = 0;
  while (index < out.length) {
    while (index < out.length && /\s/.test(out[index])) index += 1;
    if (index >= out.length) break;
    const [value, next] = decoder.decode(out, index);
    items.push(...(Array.isArray(value) ? value : [value]));
    index = next;
  }
  return items;
}

class JSONDecoder {
  decode(text, start) {
    // JSON.parse needs a complete value; find where this one ends by trying progressively.
    // Pages are large, so scan structurally instead of guessing with slice-and-parse.
    const end = scanValueEnd(text, start);
    return [JSON.parse(text.slice(start, end)), end];
  }
}

function scanValueEnd(text, start) {
  const first = text[start];
  if (first === '"') {
    let index = start + 1;
    while (index < text.length) {
      if (text[index] === "\\") index += 2;
      else if (text[index] === '"') return index + 1;
      else index += 1;
    }
    return text.length;
  }
  if (first !== "[" && first !== "{") {
    let index = start;
    while (index < text.length && !/[\s,\]}]/.test(text[index])) index += 1;
    return index;
  }
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index += 1;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "[" || char === "{") depth += 1;
    else if (char === "]" || char === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return text.length;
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

/** The newest reply to a comment, or null. */
function newestReply(replies) {
  if (!replies.length) return null;
  return replies.reduce((newest, reply) =>
    reply.created_at > newest.created_at ? reply : newest,
  );
}

/**
 * Build the report.
 *
 * `me` is the login whose replies count as an answer. Root comments authored by that login
 * are not findings, because the author asking a question is not a review.
 */
export function coverage({ comments, reviews, me }) {
  const replies = repliesByParent(comments);
  const roots = comments.filter((comment) => !comment.in_reply_to_id);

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
    pushback.push({
      kind: verdictOf(last.body),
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

  return { unanswered, pushback, reviewBodies: bodies };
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
  const disagree =
    /not marking (this|the finding|it) as addressed|still not (fixed|addressed)|needs (one )?correction|one correction|still appears to|still return|does not verify|please make|i\u2019m not marking|i am not marking|finding remains|finding therefore remains|still needs|not resolved|reopen|i did not make the fix/;
  // Order matters: a reply can thank the author for one thing and report a correction
  // in the same breath ("Thanks. The report is present, but the finding remains"). The
  // disagreement wins, because an unresolved finding is the actionable half.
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

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repo = execFileSync(
    "gh",
    ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
    {
      encoding: "utf8",
    },
  ).trim();
  const me = execFileSync("gh", ["api", "user", "-q", ".login"], {
    encoding: "utf8",
  }).trim();
  const comments = apiPages(`repos/${repo}/pulls/${options.pr}/comments`);
  const reviews = apiPages(`repos/${repo}/pulls/${options.pr}/reviews`);
  const report = coverage({ comments, reviews, me });
  const disagreed = report.pushback.filter((item) => item.kind === "disagrees");
  const open = report.unanswered.length + disagreed.length;

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ pr: Number(options.pr), repo, me, ...report }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(`review-coverage: ${repo} #${options.pr} as ${me}\n`);
    process.stdout.write(
      `  ${comments.length} inline comments, ${reviews.length} reviews\n`,
    );
    const agreed = report.pushback.filter(
      (item) => item.kind === "agrees",
    ).length;
    const neutral = report.pushback.filter(
      (item) => item.kind === "comment",
    ).length;
    process.stdout.write(
      `  ${report.unanswered.length} unanswered, ${disagreed.length} answered back, ` +
        `${agreed} agreed, ${neutral} inconclusive\n`,
    );
    for (const item of report.unanswered) {
      process.stdout.write(
        `\n  UNANSWERED  ${item.author} ${item.path ?? "?"}:${item.line ?? "?"}\n    ${item.excerpt}\n`,
      );
    }
    for (const item of report.pushback) {
      const label =
        item.kind === "disagrees"
          ? "PUSHBACK   "
          : item.kind === "agrees"
            ? "AGREED     "
            : "INCONCLUSIVE";
      process.stdout.write(
        `\n  ${label}  ${item.author} ${item.path ?? "?"}:${item.line ?? "?"}\n    ${item.excerpt}\n`,
      );
    }
  }
  process.exit(open > options.maxOpen ? 1 : 0);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
