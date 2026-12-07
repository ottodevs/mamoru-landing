#!/usr/bin/env bash
# Upload a pull request branch as a preview alias of the SEPARATE previews Worker `mamoru-lol-previews`
# (wrangler env `previews`; otto/mamoru-astro#66). Coordinator only.
#
#   scripts/preview-alias.sh <alias> <branch-or-ref> [--dry-run]
#
# The Worker code and wrangler config are always the ones on origin/main of THIS checkout: the branch contributes only
# its built static assets. Why: branch code runs with whatever its Worker holds and, in a build, with whatever its
# environment holds. So:
#   (a) the branch is checked out into a temp worktree and built with an EMPTY environment (env -i: no CLOUDFLARE_*,
#       no tokens, HOME is a temp dir), dependencies installed with --ignore-scripts;
#   (b) the upload runs from this checkout, which must be clean and at origin/main, with
#       `wrangler versions upload --env previews --assets <tmp>/dist`: the branch's wrangler.toml and src/ are never read.
# The temp worktree is removed by path afterwards (by path, never a blanket prune).
# This protects the credentials and the Worker, not the machine: a build is still arbitrary code running as you.
# Do it where nothing else of value is readable, or in a sandbox.
#
# The alias is 1-40 chars of [a-z0-9-] and starts with a letter (Cloudflare's rule); staging, main, prod, previews
# and www are reserved. Seen at https://mamoru.lol/ops/preview/@<alias>/ behind the Google gate.
set -euo pipefail

usage() { echo "usage: $0 <alias> <branch-or-ref> [--dry-run]" >&2; exit 2; }

alias_name="${1:-}"
ref="${2:-}"
dry=0
[ "${3:-}" = "--dry-run" ] && dry=1
[ -n "$alias_name" ] && [ -n "$ref" ] || usage
if ! [[ "$alias_name" =~ ^[a-z][a-z0-9-]{0,39}$ ]]; then
  echo "bad alias (^[a-z][a-z0-9-]{0,39}\$)" >&2
  exit 2
fi
case "$alias_name" in staging|main|prod|previews|www) echo "reserved alias" >&2; exit 2 ;; esac

repo="$(cd "$(dirname "$0")/.." && pwd)"
if [ -n "$(git -C "$repo" status --porcelain)" ]; then
  echo "refusing: $repo has uncommitted changes (the upload must be exactly origin/main)" >&2
  exit 3
fi
git -C "$repo" fetch -q origin main
if [ "$(git -C "$repo" rev-parse HEAD)" != "$(git -C "$repo" rev-parse origin/main)" ]; then
  echo "refusing: $repo is not at origin/main" >&2
  exit 3
fi
branch_sha="$(git -C "$repo" rev-parse --verify --short=12 "$ref^{commit}")" || { echo "unknown ref: $ref" >&2; exit 2; }

if [ "$dry" = 1 ]; then
  echo "dry run: would build $ref ($branch_sha) with an empty environment and upload its dist as alias $alias_name from origin/main"
  exit 0
fi

tmp="$(mktemp -d)"
wt="$tmp/branch"
cleanup() {
  git -C "$repo" worktree unlock "$wt" 2>/dev/null || true
  git -C "$repo" worktree remove --force "$wt" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

git -C "$repo" worktree add --detach --lock --reason "preview-alias $alias_name" "$wt" "$ref"
mkdir "$tmp/home"
# The branch build runs in a bubblewrap jail: the whole filesystem read-only except this temp dir, an empty
# environment, a private /tmp, /home and /root hidden. It cannot touch the main checkout, its node_modules or wrangler,
# nor read any credential under a home dir or /run/secrets.
command -v bwrap >/dev/null || { echo "refusing: bwrap (bubblewrap) is required to jail the branch build" >&2; exit 4; }
# Home dirs and runtime secrets are hidden, not just read-only: the jail has network, so anything readable could leave.
hide_run=""
for d in /run/secrets /run/secrets.d /run/agenix /run/credentials; do [ -d "$d" ] && [ ! -L "$d" ] && hide_run="$hide_run --tmpfs $d"; done
jail() {
  env -i HOME="$tmp/home" PATH="$PATH" bwrap --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --tmpfs /root $hide_run --bind "$tmp" "$tmp" \
    --unshare-all --share-net --die-with-parent --new-session --chdir "$wt" "$@"
}
jail bun install --frozen-lockfile --ignore-scripts
jail bun run build
# Belt and braces: the trusted checkout must be byte-identical to origin/main before it uploads anything.
if [ -n "$(git -C "$repo" status --porcelain --ignored=no)" ] || [ "$(git -C "$repo" rev-parse HEAD)" != "$(git -C "$repo" rev-parse origin/main)" ]; then
  echo "refusing: $repo changed during the branch build" >&2
  exit 5
fi
[ -d "$wt/dist" ] || { echo "the branch build produced no dist/" >&2; exit 1; }

cd "$repo"
bunx wrangler versions upload --env previews \
  --assets "$wt/dist" \
  --preview-alias "$alias_name" \
  --var "GIT_SHA:$branch_sha" \
  --var "DEPLOYED_AT:$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --message "preview $alias_name $branch_sha"
