#!/usr/bin/env bash
# Refuse to publish under a tag that already names a different commit.
#
# A release builds installers from the dispatch SHA and then creates (or reuses)
# a tag. If the tag already exists on another commit, publishing would serve
# bytes built from one commit under a tag that names another, and the updater
# would treat that tag as the source of truth. The only safe pre-existing state
# is a tag that already points at the dispatch commit.
#
# Usage: verify-release-tag.sh <tag> <expected-sha> <owner/repo>
set -euo pipefail

tag="${1:?usage: verify-release-tag.sh <tag> <expected-sha> <owner/repo>}"
expected="${2:?usage: verify-release-tag.sh <tag> <expected-sha> <owner/repo>}"
repo="${3:?usage: verify-release-tag.sh <tag> <expected-sha> <owner/repo>}"

err="$(mktemp)"
trap 'rm -f "$err"' EXIT

# Only a 404 means "the release action will create the tag", and that action is
# given target_commitish = the dispatch SHA. An auth or rate-limit failure must
# fail closed rather than be read as "tag absent".
if ! ref="$(gh api "repos/$repo/git/ref/tags/$tag" --jq '.object.sha + " " + .object.type' 2>"$err")"; then
  if grep -qE 'HTTP 404|Not Found' "$err"; then
    echo "tag $tag does not exist yet; the release action will create it at $expected"
    exit 0
  fi
  echo "::error::Cannot read tag $tag: $(cat "$err")" >&2
  exit 1
fi

sha="${ref% *}"
type="${ref#* }"
# A tag can point at another tag object, so dereference until the object is a
# commit. Git allows arbitrary depth; release validation does not bound it.
while [ "$type" = "tag" ]; do
  if ! target="$(gh api "repos/$repo/git/tags/$sha" --jq '.object.sha + " " + .object.type' 2>"$err")"; then
    echo "::error::Cannot dereference tag object $sha: $(cat "$err")" >&2
    exit 1
  fi
  sha="${target% *}"
  type="${target#* }"
done

# A tag chain that ends in a tree or blob is not a commit, and comparing its
# object id to the dispatch commit would be meaningless. Fail closed instead.
if [ "$type" != "commit" ]; then
  echo "::error::Tag $tag resolves to a $type object, not a commit." >&2
  exit 1
fi

if [ "$sha" != "$expected" ]; then
  echo "::error::Tag $tag already points at $sha, not the dispatch commit $expected. Refusing to publish installers under a tag that names different source." >&2
  exit 1
fi

echo "tag $tag points at $expected"
