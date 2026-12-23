#!/usr/bin/env bash
# Opens a GitHub issue assigned to the repository owner when the smoke check
# fails, or adds a comment if one is already open. The repo is public, so the
# issue says only that the check failed and links to the run.
#
# Settings (environment variables):
#   GH_TOKEN, GITHUB_REPOSITORY, GITHUB_REPOSITORY_OWNER, GITHUB_SHA  set by GitHub
#   RUN_URL   the run that failed
#   TITLE     the issue's title (optional)
set -euo pipefail

title="${TITLE:-Production smoke check failed}"
body="The smoke check failed after commit ${GITHUB_SHA:0:8} was deployed.

Open the run to see which check failed: ${RUN_URL}

Close this issue once the check passes again."

open=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --limit 100 --json number,title |
  jq -r --arg title "$title" '[.[] | select(.title == $title)][0].number // empty')

if [ -n "$open" ]; then
  gh issue comment "$open" --repo "$GITHUB_REPOSITORY" --body "$body"
else
  gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" --assignee "$GITHUB_REPOSITORY_OWNER" --body "$body"
fi
