#!/usr/bin/env bash
# Upload a pull request branch as a disposable preview alias of the staging Worker
# (otto/mamoru-astro#66). Does not touch the `staging` branch or the live staging
# deployment: `wrangler versions upload` creates a version, it never deploys one.
# Look at it behind the Google gate at https://mamoru.lol/ops/preview/@<alias>/
#
#   scripts/preview-alias.sh <alias> [<sha>]
#
# Run from a checkout of the branch, after `bun install`. Needs a Cloudflare login
# (CLOUDFLARE_API_TOKEN or `wrangler login`) allowed to upload versions.
# The alias is 1-40 chars of [a-z0-9-] and starts with a letter (Cloudflare's rule).
set -euo pipefail

alias_name="${1:-}"
sha="${2:-$(git rev-parse --short=12 HEAD)}"
if ! [[ "$alias_name" =~ ^[a-z][a-z0-9-]{0,39}$ ]]; then
  echo "usage: $0 <alias> [<sha>]  (alias: ^[a-z][a-z0-9-]{0,39}\$)" >&2
  exit 2
fi
if ! [[ "$sha" =~ ^[A-Za-z0-9._-]{1,40}$ ]]; then
  echo "bad sha" >&2
  exit 2
fi

bun run build
bunx wrangler versions upload --env staging \
  --preview-alias "$alias_name" \
  --var "GIT_SHA:$sha" \
  --var "DEPLOYED_AT:$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --message "preview $alias_name $sha"
