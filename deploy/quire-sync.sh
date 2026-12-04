#!/usr/bin/env bash
# Keeps the Pi's copy of the notes (a partial clone of github.com/ravi-ranjan-singh/knowledge-base) in step with
# GitHub. Run every 10 minutes by quire-sync.timer, as ravi_singh.
#
# Light by design: when nothing changed it is a single `git ls-remote` round trip (no fetch, no disk writes beyond
# touching the state file). When something did, it fetches just the new commits and fast-forwards the checkout.
# Afterwards it records each note's last commit time in state/mtimes.json, because a checkout gives every file
# the same mtime and Quire's "Recently updated" and note dates need the real ones.
set -euo pipefail

ROOT=/home/ravi_singh/stacks/quire
REPO=$ROOT/vault
STATE=$ROOT/state
BRANCH=main
cd "$REPO"

remote=$(timeout 60 git ls-remote origin "refs/heads/$BRANCH" | cut -f1)
[ -n "$remote" ] || { echo "ls-remote returned nothing for $BRANCH" >&2; exit 1; }
current=$(git rev-parse HEAD)

if [ "$remote" != "$current" ]; then
  timeout 300 git fetch --quiet origin "$BRANCH"
  git reset --quiet --hard FETCH_HEAD
  echo "updated ${current:0:7} -> ${remote:0:7}: $(git log -1 --format=%s)"
fi

if [ "$remote" != "$current" ] || [ ! -s "$STATE/mtimes.json" ]; then
  # Newest commit time per note. --no-renames keeps git from needing file contents (blobs are fetched lazily here).
  git -c core.quotePath=false log --no-renames --name-only --format='@@%ct' -- '*.md' \
    | python3 -c '
import json, sys
t, out = None, {}
for line in sys.stdin:
    line = line.rstrip("\n")
    if line.startswith("@@"): t = int(line[2:])
    elif line and line not in out: out[line] = t
json.dump(out, sys.stdout)' > "$STATE/mtimes.json.tmp"
  mv "$STATE/mtimes.json.tmp" "$STATE/mtimes.json"
fi

# The file's mtime doubles as "last successful sync" for the UI.
touch "$STATE/mtimes.json"
