#!/usr/bin/env bash
# Applies the repository rulesets that protect main, the 0.1.6 integration
# branch, and release tags. Run with a token that can administer the repository.
set -euo pipefail
repo="${1:-maus-inc/mausVoice}"
root="$(cd "$(dirname "$0")/../.." && pwd)"

for name in branch-protection tag-protection tag-creation; do
  file="$root/scripts/ci/rulesets/$name.json"
  ruleset_name="$(jq -r '.name' "$file")"
  id="$(gh api "repos/$repo/rulesets" \
    --jq ".[] | select(.name == \"$ruleset_name\") | .id" | head -n1)"
  if [ -n "$id" ]; then
    gh api -X PUT "repos/$repo/rulesets/$id" --input "$file" >/dev/null
    echo "updated $ruleset_name (id $id)"
  else
    gh api -X POST "repos/$repo/rulesets" --input "$file" >/dev/null
    echo "created $ruleset_name"
  fi
done

gh api "repos/$repo/rulesets" --jq '.[] | "\(.id) \(.name) \(.enforcement)"'
