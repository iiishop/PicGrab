#!/usr/bin/env bash
# Run from the repository root. Exercise the workflow's actual gate without a token.
set -euo pipefail
workflow=.github/workflows/android-release.yml
if grep -q pull_request_target "$workflow" || ! grep -q '^  push:' "$workflow"; then
  echo 'Expected a main push trigger without pull_request_target' >&2
  exit 1
fi
grep -q 'branches: \[main\]' "$workflow"
grep -Fq "github.event.created == false && github.event.deleted == false && github.event.forced == false && github.event.after == github.sha" "$workflow"
grep -q "if: needs.gate.outputs.pr != ''" "$workflow"
grep -Fq 'ref: ${{ github.sha }}' "$workflow"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GITHUB_OUTPUT="$tmp/output" GITHUB_REPOSITORY=example/app
export GITHUB_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
# Extract the gate step up to the next job.
sed -n '/^      - id: lookup$/,/^  release:$/p' "$workflow" | sed -n '/^        run: |$/,$ s/^          //p' > "$tmp/gate.sh"
pr='{"number":42,"state":"closed","merged_at":"2026-01-01T00:00:00Z",
     "base":{"repo":{"full_name":"example/app"},"ref":"main"},
     "merge_commit_sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'

gh() {
  [[ "$*" == "api repos/$GITHUB_REPOSITORY/commits/$GITHUB_SHA/pulls --paginate --slurp" ]] || return 2
  if [[ $scenario == error ]]; then return 1; fi
  if [[ $scenario == delayed && ! -e $tmp/seen ]]; then
    touch "$tmp/seen"
    echo '[[]]'
  else
    echo "$response"
  fi
}
sleep() { :; }
export -f gh sleep
export scenario response tmp
check() {
  scenario=$1
  response=$2
  echo "Testing $scenario"
  : > "$GITHUB_OUTPUT"
  if bash -eo pipefail "$tmp/gate.sh"; then
    [[ $3 != fail && $(cat "$GITHUB_OUTPUT") == "$3" ]]
  else
    [[ $3 == fail && ! -s $GITHUB_OUTPUT ]]
  fi
}
check merge "[[$pr]]" pr=42
check squash "[[],[$(jq '.head.sha="other"' <<< "$pr")]]" pr=42
check delayed "[[$pr]]" pr=42
check direct '[[]]' ''
check open "[[${pr/closed/open}]]" ''
check unmerged "[[${pr/\"2026-01-01T00:00:00Z\"/null}]]" ''
check other-repo "[[${pr/example/another}]]" ''
check other-base "[[${pr/main/dev}]]" ''
check wrong-sha "[[${pr/aaaa/bbbb}]]" ''
check error '' fail
check malformed 'invalid' fail
