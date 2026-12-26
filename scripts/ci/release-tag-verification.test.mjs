import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { after, describe, it } from "node:test";

// The publish job must not create or reuse a tag that names a different commit
// than the one the installers were built from. A long multi-platform build can
// finish after the branch advanced, so the case that matters is: tag exists at
// the dispatch commit's parent, the workflow is about to publish the child.
//
// `gh` is stubbed because the test cannot call GitHub, but the script under test
// is the real one the workflow runs. The stub answers the two API paths the
// script uses and can simulate a missing ref, an annotated tag, and an auth
// failure, which must fail closed rather than read as "tag absent".

const script = new URL("./verify-release-tag.sh", import.meta.url).pathname;
const TAG = "desktop-v1.2.3";
const DISPATCH = "b".repeat(40);
const EARLIER = "a".repeat(40);

const dir = mkdtempSync(join(tmpdir(), "release-tag-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const gh = join(dir, "gh");
writeFileSync(
  gh,
  `#!/usr/bin/env bash
set -euo pipefail
path="$2"
case "$path" in
  */git/ref/tags/*)
    case "\${REF_MODE:-ok}" in
      absent) echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
      forbidden) echo "gh: Forbidden (HTTP 403)" >&2; exit 1 ;;
    esac
    printf '%s %s\\n' "$REF_SHA" "$REF_TYPE"
    ;;
  */git/tags/*)
    if [ -n "\${TAG_SEQ_DIR:-}" ]; then
      count_file="$TAG_SEQ_DIR/count"
      n=0
      [ -f "$count_file" ] && n=$(cat "$count_file")
      n=$((n + 1))
      printf '%s' "$n" > "$count_file"
      cat "$TAG_SEQ_DIR/$n"
    else
      printf '%s %s\\n' "$TAG_TARGET" "\${TAG_TYPE:-commit}"
    fi
    ;;
  *)
    echo "unexpected path: $path" >&2
    exit 2
    ;;
esac
`,
);
chmodSync(gh, 0o755);

const run = (env) =>
  spawnSync("bash", [script, TAG, DISPATCH, "maus-inc/mausVoice"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env },
  });

const seq = (pairs) => {
  const sequence = mkdtempSync(join(dir, "seq-"));
  pairs.forEach((pair, index) =>
    writeFileSync(join(sequence, String(index + 1)), `${pair}\n`),
  );
  return sequence;
};

describe("release tag verification", () => {
  it("allows a tag that does not exist yet, because the release action creates it", () => {
    const result = run({ REF_MODE: "absent" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /does not exist yet/);
  });

  it("allows a lightweight tag on the dispatch commit", () => {
    const result = run({
      REF_MODE: "ok",
      REF_SHA: DISPATCH,
      REF_TYPE: "commit",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /points at/);
  });

  it("rejects a tag left on the commit before the branch advanced", () => {
    const result = run({
      REF_MODE: "ok",
      REF_SHA: EARLIER,
      REF_TYPE: "commit",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already points at/);
    assert.match(result.stderr, /Refusing to publish/);
  });

  it("dereferences an annotated tag before comparing commits", () => {
    const result = run({
      REF_MODE: "ok",
      REF_SHA: "c".repeat(40),
      REF_TYPE: "tag",
      TAG_SEQ_DIR: seq([`${"c".repeat(40)} tag`, `${DISPATCH} commit`]),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /points at/);
  });

  it("dereferences a two-level annotated tag chain", () => {
    const result = run({
      REF_MODE: "ok",
      REF_SHA: "c".repeat(40),
      REF_TYPE: "tag",
      TAG_SEQ_DIR: seq([
        `${"c".repeat(40)} tag`,
        `${"d".repeat(40)} tag`,
        `${DISPATCH} commit`,
      ]),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /points at/);
  });

  it("rejects an annotated tag chain that ends in a tree", () => {
    const result = run({
      REF_MODE: "ok",
      REF_SHA: "c".repeat(40),
      REF_TYPE: "tag",
      TAG_SEQ_DIR: seq([`${"c".repeat(40)} tag`, `${"d".repeat(40)} tree`]),
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not a commit/);
  });

  it("rejects an annotated tag whose target commit differs", () => {
    const result = run({
      REF_MODE: "ok",
      REF_SHA: "c".repeat(40),
      REF_TYPE: "tag",
      TAG_SEQ_DIR: seq([`${"c".repeat(40)} tag`, `${EARLIER} commit`]),
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already points at/);
  });

  it("fails closed when the tag cannot be read for a reason other than 404", () => {
    const result = run({ REF_MODE: "forbidden" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot read tag/);
    assert.doesNotMatch(result.stdout, /does not exist yet/);
  });
});
