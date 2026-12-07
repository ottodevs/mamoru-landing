#!/usr/bin/env bash
# Upload a pull request branch as a preview alias of the SEPARATE previews Worker `mamoru-lol-previews`
# (wrangler env `previews`; otto/mamoru-astro#66). Coordinator only.
#
#   scripts/preview-alias.sh <alias> <branch-or-ref> [--dry-run|--build-only]
#
# The Worker code and wrangler config are always the ones on origin/main of THIS checkout: the branch contributes only
# its built static assets. Why: branch code runs with whatever its Worker holds and, in a build, with whatever its
# environment holds. So:
#   (a) the branch is checked out into a temp worktree and built inside a capped bubblewrap jail (see below): empty
#       environment, no home dirs, no /run, no host /tmp; install has network but no scripts, the build has no network;
#       branches carrying package-manager config are refused;
#   (b) the upload runs from this checkout, which must be clean and at origin/main, with
#       `wrangler versions upload --env previews --assets <copy of dist>`: the branch's wrangler.toml and src/ are never
#       read, and dist must be real files inside the worktree.
# The temp worktree is removed by path afterwards (by path, never a blanket prune). --build-only stops before upload.
#
# The alias is 1-40 chars of [a-z0-9-] and starts with a letter (Cloudflare's rule); staging, main, prod, previews
# and www are reserved. Seen at https://mamoru.lol/ops/preview/@<alias>/ behind the Google gate.
set -euo pipefail

usage() { echo "usage: $0 <alias> <branch-or-ref> [--dry-run|--build-only]" >&2; exit 2; }

alias_name="${1:-}"
ref="${2:-}"
dry=0
[ "${3:-}" = "--dry-run" ] && dry=1
build_only=0
[ "${3:-}" = "--build-only" ] && build_only=1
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
  if [ -n "${out:-}" ] && [ "$build_only" = 0 ]; then rm -rf "$out"; fi
}
trap cleanup EXIT

git -C "$repo" worktree add --detach --lock --reason "preview-alias $alias_name" "$wt" "$ref"
mkdir "$tmp/home"
# Install runs with network, so it sees NOTHING of the branch but its manifest and lockfile (allowlist, not a denylist of
# config files): they are copied as plain files into a clean dir, installed there, and node_modules is moved into the
# worktree for the offline build. No bunfig.toml, .npmrc, .env or any other branch file is visible while online.
inst="$tmp/install"
mkdir "$inst"
for f in package.json bun.lock; do
  if [ -L "$wt/$f" ] || [ ! -f "$wt/$f" ]; then echo "refusing: $f must be a regular file in the branch" >&2; exit 7; fi
  cp "$wt/$f" "$inst/$f"
done
# The branch build runs in a bubblewrap jail built from an ALLOWLIST, not a mask: only the Nix store, /etc, /bin, /usr,
# the system profile and the temp dir exist inside. No /home, /root, /run (no secrets, no Docker or agent sockets),
# /var or /tmp of the host. Empty environment. `bun install` gets network but runs no package scripts
# (--ignore-scripts), so no branch code runs while the network is up; `bun run build` (branch code) has NO network.
command -v bwrap >/dev/null || { echo "refusing: bwrap (bubblewrap) is required to jail the branch build" >&2; exit 4; }
bwrap_bin="$(command -v bwrap)"
sdrun_bin="$(command -v systemd-run)" || { echo "refusing: systemd-run is required to cap the build" >&2; exit 4; }
timeout_bin="$(command -v timeout)"
bun_bin="$(readlink -f "$(command -v bun)")"
case "$bun_bin" in /nix/store/*) ;; *) echo "refusing: bun must come from /nix/store to be visible in the jail ($bun_bin)" >&2; exit 4 ;; esac
sys_profile="$(readlink -f /run/current-system 2>/dev/null || true)"
jail_path="$(dirname "$bun_bin"):/run/current-system/sw/bin:/bin:/usr/bin"
jail() {
  local net="$1" dir="$2"; shift 2
  local args=(--ro-bind /nix/store /nix/store --ro-bind /etc /etc --ro-bind /bin /bin --ro-bind /usr /usr
    --dev /dev --proc /proc --tmpfs /tmp --bind "$dir" "$dir" --bind "$tmp/home" "$tmp/home"
    --unshare-all --die-with-parent --new-session --chdir "$dir")
  [ -n "$sys_profile" ] && args+=(--dir /run --symlink "$sys_profile" /run/current-system)
  [ "$net" = net ] && args+=(--share-net)
  # Only the worktree and the temp HOME are writable, and both are mount points the build cannot swap for a symlink.
  # Memory, task and time caps keep a runaway or hostile build away from everything else on the host.
  env -i HOME="$tmp/home" PATH="$jail_path" XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-}" DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-}" \
    "$sdrun_bin" --user --scope --quiet -p MemoryMax=4G -p TasksMax=1024 -p CPUQuota=200% -- \
    "$timeout_bin" 15m "$bwrap_bin" "${args[@]}" "$@"
}
jail net "$inst" bun install --frozen-lockfile --ignore-scripts
if [ -e "$wt/node_modules" ] || [ -L "$wt/node_modules" ]; then echo "refusing: the branch ships node_modules" >&2; exit 7; fi
mv "$inst/node_modules" "$wt/node_modules"
jail nonet "$wt" bun run build
# Belt and braces: the trusted checkout must be byte-identical to origin/main before it uploads anything.
if [ -n "$(git -C "$repo" status --porcelain --ignored=no)" ] || [ "$(git -C "$repo" rev-parse HEAD)" != "$(git -C "$repo" rev-parse origin/main)" ]; then
  echo "refusing: $repo changed during the branch build" >&2
  exit 5
fi
# Wrangler reads assets outside the jail: dist must be a real directory inside the worktree, with no links or
# specials, and it is copied to a directory the build never saw before upload.
if [ -L "$wt" ] || [ -L "$wt/dist" ] || [ ! -d "$wt/dist" ] || [ "$(readlink -f "$wt/dist")" != "$(readlink -f "$wt")/dist" ]; then
  echo "refusing: the branch build produced no real dist/ inside its worktree" >&2
  exit 6
fi
if [ -n "$(find "$wt/dist" ! -type f ! -type d -print -quit)" ]; then
  echo "refusing: dist/ contains symlinks or special files" >&2
  exit 6
fi
out="$(mktemp -d)"
cp -R --no-dereference "$wt/dist/." "$out/"
if [ "$build_only" = 1 ]; then echo "build only: assets in $out (not uploaded)"; exit 0; fi

cd "$repo"
bunx wrangler versions upload --env previews \
  --assets "$out" \
  --preview-alias "$alias_name" \
  --var "GIT_SHA:$branch_sha" \
  --var "DEPLOYED_AT:$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --message "preview $alias_name $branch_sha"
